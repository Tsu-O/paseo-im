import { access, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PaseoApi } from "./paseo-types.ts";

/** Local daemon discovery and credential handshake, mirroring the CLI. The
 * bridge needs a long-lived API; plugins receive one only inside RPCs/hooks.
 *
 * Paseo compiles this plugin from source on the daemon host and injects only
 * `@getpaseo/plugin`. It therefore loads the daemon's own `@getpaseo/client`
 * at runtime (never a bundled copy, so the handshake always matches the
 * running daemon) and derives `appVersion` from that copy's manifest. When no
 * copy can be resolved the connection fails loudly instead of speaking a
 * stale protocol. */

export interface DaemonConnection {
  api: PaseoApi;
  serverId: string | null;
  /** Cross-plugin RPC (e.g. paseo-bots bots.mount). Only on the raw host client,
   * not on the PaseoApi facade, hence surfaced separately. */
  invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown>;
  close(): Promise<void>;
}

interface HostClientModule {
  createHostClient(
    connection: string,
    config: {
      clientId: string;
      clientType: string;
      appVersion: string;
      localCredential?: () => string | undefined | Promise<string | undefined>;
      connectTimeoutMs?: number;
      reconnect?: { enabled: boolean; baseDelayMs?: number; maxDelayMs?: number };
      logger?: { debug?(): void; info?(): void; warn?(): void; error?(): void };
    },
  ): {
    connect(): Promise<void>;
    close(): Promise<void>;
    invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown>;
  };
}

interface HostApiModule {
  createPaseoApi(client: unknown): PaseoApi;
}

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

/** Files of the running Paseo to resolve the client from: this process (run by
 * @getpaseo/server), then `paseo` on PATH. */
export async function installAnchors(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): Promise<string[]> {
  const anchors: string[] = [];
  if (argv[1]) anchors.push(argv[1]);
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, "paseo");
    try {
      await access(candidate);
      anchors.push(await realpath(candidate));
      break;
    } catch {
      // Not here.
    }
  }
  return anchors;
}

/** The daemon's `@getpaseo/client` node and root entries, plus its version. */
export async function resolveHostClient(
  anchors: readonly string[],
): Promise<{ nodeEntry: string; rootEntry: string; version: string | null }> {
  for (const anchor of anchors) {
    const require = createRequire(anchor);
    let nodeEntry: string;
    let rootEntry: string;
    try {
      nodeEntry = require.resolve("@getpaseo/client/node");
      rootEntry = require.resolve("@getpaseo/client");
    } catch {
      continue;
    }
    return { nodeEntry, rootEntry, version: await packageVersion(nodeEntry, "@getpaseo/client") };
  }
  throw new Error("Paseo 同梱の @getpaseo/client が見つかりません（プラグインは Paseo daemon 内で動かすか、PATH 上に paseo が必要です）");
}

async function packageVersion(file: string, name: string): Promise<string | null> {
  let directory = dirname(file);
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8")) as {
        name?: string;
        version?: string;
      };
      if (manifest.name === name) return manifest.version ?? null;
    } catch {
      // Keep walking up.
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return null;
}

export async function connectLocalDaemon(home: string): Promise<DaemonConnection> {
  const lock: { pid?: number; listen?: string; serverId?: string } = JSON.parse(
    await readFile(join(home, "paseo.pid"), "utf8"),
  );
  if (!Number.isSafeInteger(lock.pid) || typeof lock.listen !== "string") {
    throw new Error("ローカル Paseo daemon のリッスン情報を待っています");
  }
  const { nodeEntry, rootEntry, version } = await resolveHostClient(await installAnchors());
  // Runtime paths: the bundler leaves them alone and Node loads the daemon's
  // own copy with its own dependencies.
  const host = (await import(pathToFileURL(nodeEntry).href)) as HostClientModule;
  const apiModule = (await import(pathToFileURL(rootEntry).href)) as HostApiModule;
  const client = host.createHostClient(lock.listen, {
    clientId: "paseo-im",
    clientType: "cli",
    appVersion: version ?? "0.0.0",
    connectTimeoutMs: 8000,
    localCredential: async () => {
      // Re-read before every reconnect: a restarted daemon invalidates the old
      // credential, and a different instance must not be joined.
      const current: { pid?: number; listen?: string } = JSON.parse(
        await readFile(join(home, "paseo.pid"), "utf8"),
      );
      if (current.pid !== lock.pid || current.listen !== lock.listen) {
        throw new Error("ローカル daemon インスタンスが入れ替わりました");
      }
      try {
        const token = (await readFile(join(home, "local-credential"), "utf8")).trim();
        return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
      } catch {
        return undefined;
      }
    },
    reconnect: { enabled: true, baseDelayMs: 1000, maxDelayMs: 15_000 },
    logger: silentLogger,
  });
  try {
    await client.connect();
  } catch {
    await client.close().catch(() => {});
    throw new Error("ローカルの Paseo daemon に接続できません");
  }
  return {
    api: apiModule.createPaseoApi(client),
    serverId: lock.serverId ?? null,
    invokePluginRpc: (pluginId, method, input) => client.invokePluginRpc(pluginId, method, input),
    close: async () => {
      await client.close();
    },
  };
}
