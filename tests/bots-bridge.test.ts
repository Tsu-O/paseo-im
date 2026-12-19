/** bots-bridge (issue #680): スレッドごと bot agent 生成の単体/結合テスト。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { buildBotThreadAgentSpec, loadBotSettings, BOT_LABEL, type InvokePluginRpc } from "../server/bots-bridge.ts";
import { Router, selectContractEntry, CONNECTION_LABEL, CONVERSATION_LABEL } from "../server/routing.ts";
import { paseoImTargetsV1, CONTRACT_VERSION, type PaseoImTargetEntry } from "../server/bots-contract.ts";
import { StateStore } from "../server/state-store.ts";
import { emptyPolicy, connectionSchema, type Connection } from "../shared/config.ts";

let botHomeDir: string | undefined;
const CONNECTION_ID = "00000000-0000-4000-8000-000000000099";
const BOT_ID = "bot-test-1";
const WORKSPACE_ID = "ws-bot-1";

// ------------------------------------------------------------- fixtures

function botDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: BOT_ID,
    name: "テストbot",
    provider: "devin",
    model: "swe-2-1-medium",
    modeId: "bypass",
    thinkingOptionId: "medium",
    memory: true,
    mcpServerIds: [],
    alwaysAllow: [],
    contactBots: "ask",
    cwd: null,
    ...overrides,
  };
}

async function tempHome(bots: Record<string, unknown>[]): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "paseo-im-bots-bridge-"));
  const dir = join(home, "plugin-settings", "paseo-bots");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "bots.json"), JSON.stringify({ version: 1, values: { bots } }), "utf8");
  return home;
}

function rpcStub(calls: { method: string; input: unknown }[]): InvokePluginRpc {
  return async (pluginId, method, input) => {
    assert.equal(pluginId, "paseo-bots");
    calls.push({ method, input });
    if (method === "bots.system-prompt") {
      return { systemPrompt: "人格プロンプト memory込み", sections: [] };
    }
    if (method === "bots.mount") {
      return {
        tools: { type: "http", url: "http://localhost/tools" },
        apps: { type: "http", url: "http://localhost/apps" },
      };
    }
    if (method === "bots.ensure-home") {
      botHomeDir ??= await mkdtemp(join(tmpdir(), "paseo-im-bots-bridge-bothome-"));
      return { root: botHomeDir, path: botHomeDir };
    }
    throw new Error(`unexpected rpc ${method}`);
  };
}

// ------------------------------------------------------------- schema

test("contract schema：botThread あり/なし両方を受理 (後方互換)", () => {
  const plain = paseoImTargetsV1.parse({
    version: CONTRACT_VERSION,
    targets: [{ id: "x", agentId: "a", sensitiveCheck: false }],
  });
  assert.equal(plain.targets[0]?.botThread, undefined);

  const threaded = paseoImTargetsV1.parse({
    version: CONTRACT_VERSION,
    targets: [
      {
        id: "x",
        agentId: "a",
        sensitiveCheck: false,
        botThread: { botId: BOT_ID, workspaceId: WORKSPACE_ID },
      },
    ],
  });
  assert.deepEqual(threaded.targets[0]?.botThread, { botId: BOT_ID, workspaceId: WORKSPACE_ID });
});

// ------------------------------------------------------------- loadBotSettings

test("loadBotSettings：bot 定義を plugin settings から読む", async () => {
  const home = await tempHome([botDoc()]);
  try {
    const bot = await loadBotSettings(BOT_ID, home);
    assert.equal(bot?.name, "テストbot");
    assert.equal(await loadBotSettings("bot-missing", home), null);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("loadBotSettings：ファイル欠損は null (fail-closed)", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-im-bots-bridge-"));
  try {
    assert.equal(await loadBotSettings(BOT_ID, home), null);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------- buildBotThreadAgentSpec

test("buildBotThreadAgentSpec：RPC 合成と config 組立 (provider/mcpServers/preapproved)", async () => {
  const home = await tempHome([botDoc({ alwaysAllow: ["composio/search"] })]);
  try {
    const calls: { method: string; input: unknown }[] = [];
    const spec = await buildBotThreadAgentSpec(
      {
        invokePluginRpc: rpcStub(calls),
        providersSnapshot: async () => ({ entries: [] }),
        home,
      },
      BOT_ID,
    );
    // system-prompt は bot 定義をそのまま渡す
    const promptCall = calls.find((call) => call.method === "bots.system-prompt");
    assert.ok(promptCall);
    assert.equal((promptCall.input as { bot: { id: string } }).bot.id, BOT_ID);
    assert.equal((promptCall.input as { local: boolean }).local, true);
    // mount は同一 agentId で呼ばれる
    const mountCall = calls.find((call) => call.method === "bots.mount");
    assert.equal((mountCall?.input as { agentId: string }).agentId, spec.agentId);

    assert.equal(spec.config.provider, "devin/swe-2-1-medium");
    assert.equal(spec.config.modeId, "bypass");
    assert.equal(spec.config.thinkingOptionId, "medium");
    assert.equal(spec.config.systemPrompt, "人格プロンプト memory込み");
    assert.ok(spec.config.mcpServers?.bots);
    assert.ok(spec.config.mcpServers?.composio);
    // devin は exact grant 非対応: toolPolicy は省略される
    // (daemon が agent 作成を拒否するため — oliexe supportsToolGrants 相当)
    assert.equal(spec.config.toolPolicy, undefined);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("buildBotThreadAgentSpec：AGENTS.md を bot home に書く (ACP systemPrompt drop 対策)", async () => {
  const home = await tempHome([botDoc()]);
  try {
    const calls: { method: string; input: unknown }[] = [];
    await buildBotThreadAgentSpec(
      {
        invokePluginRpc: rpcStub(calls),
        providersSnapshot: async () => ({ entries: [] }),
        home,
      },
      BOT_ID,
    );
    // ensure-home RPC が呼ばれ、合成 prompt が AGENTS.md に書かれる
    const ensureCall = calls.find((call) => call.method === "bots.ensure-home");
    assert.ok(ensureCall);
    assert.equal((ensureCall.input as { botId: string }).botId, BOT_ID);
    assert.ok(botHomeDir);
    const written = await readFile(join(botHomeDir!, "AGENTS.md"), "utf8");
    assert.equal(written, "人格プロンプト memory込み");
    await rm(botHomeDir!, { recursive: true, force: true });
    botHomeDir = undefined;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("buildBotThreadAgentSpec：claude では quiet tools + alwaysAllow が grant 化される", async () => {
  const home = await tempHome([botDoc({ provider: "claude", model: "sonnet", alwaysAllow: ["composio/search"] })]);
  try {
    const calls: { method: string; input: unknown }[] = [];
    const spec = await buildBotThreadAgentSpec(
      {
        invokePluginRpc: rpcStub(calls),
        providersSnapshot: async () => ({ entries: [] }),
        home,
      },
      BOT_ID,
    );
    const preapproved = spec.config.toolPolicy?.preapproved ?? [];
    assert.ok(preapproved.some((grant) => grant.server === "bots" && grant.tool === "list_bots"));
    assert.ok(preapproved.some((grant) => grant.server === "composio" && grant.tool === "search"));
    // contactBots=ask なので ask_bot は含まれない
    assert.ok(!preapproved.some((grant) => grant.tool === "ask_bot"));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("buildBotThreadAgentSpec：bot 欠損/ライブラリ skill 警告/モデル fallback", async () => {
  const home = await tempHome([botDoc({ model: null, mcpServerIds: ["lib-1"] })]);
  try {
    const logs: string[] = [];
    const calls: { method: string; input: unknown }[] = [];
    const spec = await buildBotThreadAgentSpec(
      {
        invokePluginRpc: rpcStub(calls),
        providersSnapshot: async () => ({
          entries: [{ provider: "devin", models: [{ id: "swe-fallback", isDefault: true, isSelectable: true }] }],
        }),
        log: (level, message) => logs.push(`${level}: ${message}`),
        home,
      },
      BOT_ID,
    );
    assert.equal(spec.config.provider, "devin/swe-fallback");
    assert.ok(logs.some((line) => line.startsWith("warn:") && line.includes("library skills")));

    await assert.rejects(
      buildBotThreadAgentSpec({ invokePluginRpc: rpcStub([]), providersSnapshot: async () => null, home }, "bot-missing"),
      /見つかりません/,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------- Router 結合

function connection(): Connection {
  return connectionSchema.parse({
    id: CONNECTION_ID,
    channel: "discord",
    name: "bot-thread テスト",
    enabled: true,
    target: null,
    policy: emptyPolicy(),
    bindings: {},
    revision: 0,
    username: "paseo_bot",
    botUserId: "1",
  }) as Connection;
}

interface CreatedAgent {
  idempotencyKey: string;
  agentId?: string;
  config: { provider: string; systemPrompt?: string; mcpServers?: Record<string, unknown> };
  labels: Record<string, string>;
  title?: string;
}

async function routerHarness(options: { contractTargets: PaseoImTargetEntry[]; home: string }) {
  const root = await mkdtemp(join(tmpdir(), "paseo-im-bot-thread-router-"));
  const state = new StateStore(CONNECTION_ID, root);
  await state.load();
  const created: CreatedAgent[] = [];
  const logs: string[] = [];
  let counter = 0;
  const api = {
    workspaces: {
      ref: (workspaceId: string) => {
        assert.equal(workspaceId, WORKSPACE_ID);
        return {
          async refresh() {
            return { archivingAt: null };
          },
          agents: {
            async create(payload: CreatedAgent) {
              counter += 1;
              created.push(payload);
              const id = payload.agentId ?? `agent-created-${counter}`;
              return {
                id,
                async refresh() {
                  return { agent: { id, status: "idle", archivedAt: null, workspaceId: WORKSPACE_ID } };
                },
              };
            },
          },
        };
      },
    },
    agents: {
      ref: (id: string) => ({
        async refresh() {
          return { agent: { id, status: "idle", archivedAt: null, workspaceId: WORKSPACE_ID } };
        },
      }),
    },
    providers: {
      async snapshot() {
        return { entries: [] };
      },
    },
  } as unknown as PaseoApi;
  const rpcCalls: { method: string; input: unknown }[] = [];
  const router = new Router(
    () => Promise.resolve(api),
    (level, message) => logs.push(`${level}: ${message}`),
    () => options.contractTargets,
    async () => rpcStub(rpcCalls),
  );
  return { state, created, logs, router, rpcCalls, root };
}

const botThreadEntry = (): PaseoImTargetEntry[] => [
  {
    id: "bots-plus:bot_1",
    agentId: "agent-static-unused",
    sensitiveCheck: false,
    patterns: [],
    botThread: { botId: BOT_ID, workspaceId: WORKSPACE_ID },
  },
];

test("Router：botThread contract で会話ごとの bot agent を生成し再利用する", async () => {
  const home = await tempHome([botDoc()]);
  const originalHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const h = await routerHarness({ contractTargets: botThreadEntry(), home });
    try {
      const first = await h.router.prepare(connection(), h.state, "group:c1:t1", "スレッド1");
      assert.equal(h.created.length, 1);
      // BOT_LABEL + IM 識別 labels
      assert.equal(h.created[0]!.labels[BOT_LABEL], BOT_ID);
      assert.equal(h.created[0]!.labels[CONNECTION_LABEL], CONNECTION_ID);
      assert.equal(h.created[0]!.labels[CONVERSATION_LABEL], "group:c1:t1");
      assert.equal(h.created[0]!.config.systemPrompt, "人格プロンプト memory込み");
      assert.ok(h.created[0]!.title?.includes("テストbot"));
      assert.ok(h.rpcCalls.some((call) => call.method === "bots.system-prompt"));
      assert.ok(h.rpcCalls.some((call) => call.method === "bots.mount"));
      // 固定 agentId にはルーティングしない
      assert.notEqual(first.agentId, "agent-static-unused");

      // 再 prepare は state から再利用 (新規作成なし)
      const second = await h.router.prepare(connection(), h.state, "group:c1:t1", "スレッド1");
      assert.equal(second.agentId, first.agentId);
      assert.equal(h.created.length, 1);

      // 別会話は別 agent
      const third = await h.router.prepare(connection(), h.state, "group:c1:t2", "スレッド2");
      assert.notEqual(third.agentId, first.agentId);
      assert.equal(h.created.length, 2);
    } finally {
      await rm(h.root, { recursive: true, force: true });
    }
  } finally {
    if (originalHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("Router：顕式 binding は botThread contract より優先される", async () => {
  const home = await tempHome([botDoc()]);
  const originalHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const h = await routerHarness({ contractTargets: botThreadEntry(), home });
    try {
      const config = connection();
      config.bindings = { "dm:1": { kind: "agent", agentId: "agent-bound", sharedHistory: false } };
      const result = await h.router.prepare(config, h.state, "dm:1", "dm");
      assert.equal(result.agentId, "agent-bound");
      assert.equal(h.created.length, 0);
      assert.equal(h.rpcCalls.length, 0);
    } finally {
      await rm(h.root, { recursive: true, force: true });
    }
  } finally {
    if (originalHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("Router：botThread + RPC 不通はユーザー向けエラー", async () => {
  const home = await tempHome([botDoc()]);
  const originalHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const root = await mkdtemp(join(tmpdir(), "paseo-im-bot-thread-router-"));
    try {
      const state = new StateStore(CONNECTION_ID, root);
      await state.load();
      const api = {
        workspaces: {
          ref: () => ({
            async refresh() {
              return { archivingAt: null };
            },
            agents: { async create() {} },
          }),
        },
        providers: { async snapshot() { return { entries: [] }; } },
      } as unknown as PaseoApi;
      const router = new Router(
        () => Promise.resolve(api),
        undefined,
        () => botThreadEntry(),
        async () => async () => {
          throw new Error("plugin not installed");
        },
      );
      await assert.rejects(router.prepare(connection(), state, "group:c1:t9", "t"), /構成に失敗/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  } finally {
    if (originalHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalHome;
    await rm(home, { recursive: true, force: true });
  }
});

test("selectContractEntry：match.connectionId で振り分け、ワイルドカードは fallback (issue #682)", () => {
  const conn = connection();
  const entries = [
    {
      id: "e-other",
      agentId: "agent-a",
      sensitiveCheck: false,
      patterns: [],
      botThread: { botId: "bot-other", workspaceId: "wks-x" },
      match: { connectionId: "conn-other" },
    },
    {
      id: "e-this",
      agentId: "agent-b",
      sensitiveCheck: false,
      patterns: [],
      botThread: { botId: BOT_ID, workspaceId: WORKSPACE_ID },
      match: { connectionId: CONNECTION_ID },
    },
  ] as PaseoImTargetEntry[];
  // 先勝ちではなく connection 一致を選ぶ
  assert.equal(selectContractEntry(conn, entries)?.id, "e-this");
  // ワイルドカード (match なし) はどの connection にも適合
  const wildcard = [
    entries[0]!,
    { id: "e-wild", agentId: "agent-c", sensitiveCheck: false, patterns: [] },
  ] as PaseoImTargetEntry[];
  assert.equal(selectContractEntry(conn, wildcard)?.id, "e-wild");
  // match.channel の不一致はスキップ
  const channelMismatch = [
    {
      id: "e-chan",
      agentId: "agent-d",
      sensitiveCheck: false,
      patterns: [],
      match: { channel: "slack" },
    },
  ] as PaseoImTargetEntry[];
  assert.equal(selectContractEntry(conn, channelMismatch), null);
  // どれも適合しなければ null (誤配送しない)
  assert.equal(selectContractEntry(conn, [entries[0]!]), null);
});

test("contract schema：match フィールドを受理し、未知キーは拒否する", async () => {
  const { paseoImTargetsV1, CONTRACT_VERSION } = await import("../server/bots-contract.ts");
  const withMatch = paseoImTargetsV1.parse({
    version: CONTRACT_VERSION,
    targets: [
      {
        id: "x",
        agentId: "a",
        sensitiveCheck: true,
        patterns: [],
        botThread: { botId: "b", workspaceId: "w" },
        match: { connectionId: "c", channel: "discord" },
      },
    ],
  });
  assert.deepEqual(withMatch.targets[0]?.match, { connectionId: "c", channel: "discord" });
  assert.throws(() =>
    paseoImTargetsV1.parse({
      version: CONTRACT_VERSION,
      targets: [{ id: "x", agentId: "a", sensitiveCheck: true, patterns: [], match: { bogus: "1" } }],
    }),
  );
});

test("Router：connection 不一致の botThread エントリにはルーティングしない", async () => {
  const home = await tempHome([botDoc()]);
  const originalHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const foreign = [
      {
        id: "e-foreign",
        agentId: "agent-static-unused",
        sensitiveCheck: false,
        patterns: [],
        botThread: { botId: BOT_ID, workspaceId: WORKSPACE_ID },
        match: { connectionId: "conn-elsewhere" },
      },
    ] as PaseoImTargetEntry[];
    const h = await routerHarness({ contractTargets: foreign, home });
    await assert.rejects(
      () => h.router.prepare(connection(), h.state, "group:c1:t9", "スレッド9"),
      /宛先が未設定/,
    );
    assert.equal(h.created.length, 0);
  } finally {
    if (originalHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalHome;
  }
});

test("Router.recreateBotThreadWithModel：別モデルで botThread agent を作り直し mapping を差し替える (issue #682)", async () => {
  const home = await tempHome([botDoc()]);
  const originalHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const h = await routerHarness({ contractTargets: botThreadEntry(), home });
    const first = await h.router.prepare(connection(), h.state, "group:c1:t1", "スレッド1");
    assert.equal(h.created.length, 1);
    assert.equal(h.created[0]!.config.provider, "devin/swe-2-1-medium");

    const recreated = await h.router.recreateBotThreadWithModel(
      connection(),
      h.state,
      "group:c1:t1",
      "スレッド1",
      "swe-2-1-low-priority",
    );
    assert.ok(recreated);
    assert.notEqual(recreated!.agentId, first.agentId);
    assert.equal(h.created.length, 2);
    assert.equal(h.created[1]!.config.provider, "devin/swe-2-1-low-priority");
    assert.equal(h.state.get().conversations["group:c1:t1"]?.agentId, recreated!.agentId);

    // botThread contract のない会話は null (fallback 不可)
    const h2 = await routerHarness({ contractTargets: [], home });
    assert.equal(
      await h2.router.recreateBotThreadWithModel(connection(), h2.state, "group:c1:t2", "スレッド2", "x"),
      null,
    );
  } finally {
    if (originalHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalHome;
  }
});
