/** oliexe/paseo-bots 連携ブリッジ (issue #680): スレッド (IM 会話) ごとに
 * bot 人格・memory・tools を載せた独立 chat を生成する。
 *
 * 公式統合面 (oliexe 側が外部連携用に公開している RPC):
 *   - bots.system-prompt: memory+skills 込みの system prompt を合成
 *   - bots.mount:         bot tools / connected apps の MCP 設定を発行
 * bot 定義は $PASEO_HOME/plugin-settings/paseo-bots/bots.json (plugin settings)。
 *
 * v1 の既知のギャップ:
 *   - library skills (bot.mcpServerIds 由来の MCP) は未対応 — 空であることを検査し、
 *     非空なら警告ログを出して無視する
 *   - toolPolicy.preapproved は quiet tools + alwaysAllow のみ再現する
 */
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const BOT_LABEL = "paseo-bots.bot";
const TOOLS_MCP_NAME = "bots";
const APPS_MCP_NAME = "composio";
/** oliexe shared/bot-tools.ts QUIET_TOOLS と逐字対応 (確認提案系の静かな tools)。 */
const QUIET_TOOLS = [
  "list_bots",
  "check_chat",
  "search_chats",
  "get_setup",
  "propose_skill",
  "propose_routine",
  "propose_changes",
  "connect_app",
  "show_card",
  "list_routines",
] as const;

export interface BotSettings {
  id: string;
  name: string;
  provider: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  memory?: boolean;
  mcpServerIds?: string[];
  alwaysAllow?: string[];
  contactBots?: string;
  cwd?: string | null;
  [key: string]: unknown;
}

export type InvokePluginRpc = (pluginId: string, method: string, input: unknown) => Promise<unknown>;

interface McpServerConfig {
  type: string;
  [key: string]: unknown;
}

export interface BotThreadAgentSpec {
  agentId: string;
  bot: BotSettings;
  config: {
    provider: string;
    modeId?: string;
    thinkingOptionId?: string;
    systemPrompt: string;
    mcpServers?: Record<string, McpServerConfig>;
    toolPolicy?: { preapproved: { kind: "mcp"; server: string; tool: string }[] };
  };
}

function botsSettingsPath(home: string = process.env.PASEO_HOME || join(homedir(), ".paseo")): string {
  return join(home, "plugin-settings", "paseo-bots", "bots.json");
}

/** plugin settings から bot 定義を読む。ファイル/エントリが無ければ null。 */
export async function loadBotSettings(botId: string, home?: string): Promise<BotSettings | null> {
  let parsed: { values?: { bots?: BotSettings[] } };
  try {
    parsed = JSON.parse(await readFile(botsSettingsPath(home), "utf8")) as typeof parsed;
  } catch {
    return null;
  }
  const bots = parsed?.values?.bots;
  if (!Array.isArray(bots)) return null;
  return bots.find((bot) => bot && bot.id === botId) ?? null;
}

function defaultModel(
  snapshot: { entries?: { provider: string; models?: { id: string; isDefault?: boolean; isSelectable?: boolean }[] }[] } | null,
  provider: string,
): string | null {
  const entry = snapshot?.entries?.find((candidate) => candidate.provider === provider);
  const models = entry?.models ?? [];
  const preferred = models.find((model) => model.isDefault && model.isSelectable !== false) ?? models.find((model) => model.isSelectable !== false);
  return preferred?.id ?? null;
}

/** exact MCP grants を受け付ける provider (oliexe supportsToolGrants と逐字対応)。
 * 非対応 provider に渡すと daemon が chat 作成ごと拒否する。 */
function supportsToolGrants(provider: string): boolean {
  return /^(claude|codex|opencode)(\b|$)/.test(provider);
}

/** "server/tool" エントリ → exact grant。不正形式は捨てる (oliexe toolGrants 相当)。 */
function toolGrants(entries: readonly string[]): { kind: "mcp"; server: string; tool: string }[] {
  return entries.flatMap((entry) => {
    const match = /^([^/\s]+)\/([^/\s]+)$/.exec(entry.trim());
    return match ? [{ kind: "mcp" as const, server: match[1]!, tool: match[2]! }] : [];
  });
}

/**
 * 会話用の bot agent 仕様を組み立てる。agentId は呼び出し側で保存し、
 * 作成は workspace.agents.create で行う (冪等キー管理は routing 側)。
 * RPC 失敗 (paseo-bots 未導入/旧版) は例外で上位に伝える。
 */
export async function buildBotThreadAgentSpec(
  deps: {
    invokePluginRpc: InvokePluginRpc;
    providersSnapshot: () => Promise<{ entries?: { provider: string; models?: { id: string; isDefault?: boolean; isSelectable?: boolean }[] }[] } | null>;
    log?: (level: "info" | "warn" | "error", message: string) => void;
    home?: string;
  },
  botId: string,
  firstMessage?: string,
  /** rate-limit fallback 等で bot 設定の model を上書きする (issue #682)。 */
  modelOverride?: string,
): Promise<BotThreadAgentSpec> {
  const log = deps.log ?? (() => {});
  const bot = await loadBotSettings(botId, deps.home);
  if (!bot) {
    throw new Error(`paseo-bots の bot ${botId} が見つかりません (plugin-settings/paseo-bots/bots.json)`);
  }
  if (Array.isArray(bot.mcpServerIds) && bot.mcpServerIds.length > 0) {
    log("warn", `bot ${botId} の library skills MCP は v1 未対応のため無視します (${bot.mcpServerIds.length} 件)`);
  }

  const agentId = randomUUID();
  const promptResult = (await deps.invokePluginRpc("paseo-bots", "bots.system-prompt", {
    bot,
    local: true,
    ...(firstMessage ? { message: firstMessage } : {}),
  })) as { systemPrompt?: string };
  if (typeof promptResult?.systemPrompt !== "string" || !promptResult.systemPrompt) {
    throw new Error("bots.system-prompt RPC が systemPrompt を返しませんでした (paseo-bots の版を確認してください)");
  }

  /* ACP 系 provider (devin 等) は config.systemPrompt を無視する (paseo 0.18.x:
   * acp-agent.js が同フィールドを読まず session/new にも載らない)。一方 devin は
   * cwd の AGENTS.md を native に読む。bot home は agent の cwd なので、合成済み
   * prompt を AGENTS.md に書いて人格/memory/skills を届ける (hermes profile 型)。
   * systemPrompt config も併せて渡すので非 ACP provider では二重注入になるが、
   * 内容は同一で害はない。書込み失敗は人格欠落で静かに劣化するため warn を出す。 */
  try {
    const homeInfo = (await deps.invokePluginRpc("paseo-bots", "bots.ensure-home", { botId })) as { path?: string };
    if (typeof homeInfo?.path === "string" && homeInfo.path) {
      await writeFile(join(homeInfo.path, "AGENTS.md"), promptResult.systemPrompt, "utf8");
    } else {
      log("warn", `bots.ensure-home が path を返しませんでした。AGENTS.md 経由の人格注入をスキップします (bot=${botId})`);
    }
  } catch (error) {
    log("warn", `bot home への AGENTS.md 書込みに失敗しました。ACP provider では人格が載りません (bot=${botId}): ${(error as Error).message}`);
  }

  const mount = (await deps.invokePluginRpc("paseo-bots", "bots.mount", { botId, agentId })) as {
    tools?: McpServerConfig;
    apps?: McpServerConfig | null;
  };
  const mcpServers: Record<string, McpServerConfig> = {};
  if (mount?.tools) mcpServers[TOOLS_MCP_NAME] = mount.tools;
  if (mount?.apps) mcpServers[APPS_MCP_NAME] = mount.apps;

  const model = modelOverride ?? bot.model ?? defaultModel(await deps.providersSnapshot().catch(() => null), bot.provider);
  if (!model) {
    throw new Error(`bot ${botId} の provider ${bot.provider} に利用可能なモデルがありません`);
  }

  const quiet = mount?.tools
    ? [...QUIET_TOOLS, ...(bot.contactBots === "allow" ? (["ask_bot"] as const) : [])].map((tool) => `${TOOLS_MCP_NAME}/${tool}`)
    : [];
  // devin 等 exact grant 非対応 provider では toolPolicy ごと省略する
  // (daemon が agent 作成を拒否する: "cannot preapprove exact MCP tools")
  const preapproved = supportsToolGrants(bot.provider)
    ? toolGrants([...quiet, ...(bot.alwaysAllow ?? [])]).filter((grant) => grant.server in mcpServers)
    : [];

  return {
    agentId,
    bot,
    config: {
      provider: `${bot.provider}/${model}`,
      ...(bot.modeId ? { modeId: bot.modeId } : {}),
      ...(bot.thinkingOptionId ? { thinkingOptionId: bot.thinkingOptionId } : {}),
      systemPrompt: promptResult.systemPrompt,
      ...(Object.keys(mcpServers).length > 0 ? { mcpServers } : {}),
      ...(preapproved.length > 0 ? { toolPolicy: { preapproved } } : {}),
    },
  };
}
