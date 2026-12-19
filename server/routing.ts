import type { PaseoApi } from "./paseo-types.ts";
import type { Connection, Target } from "../shared/config.ts";
import { UserFacingError } from "../shared/errors.ts";
import type { PaseoImTargetEntry } from "./bots-contract.ts";
import { BOT_LABEL, buildBotThreadAgentSpec, type InvokePluginRpc } from "./bots-bridge.ts";
import { refreshLinkedAgent } from "./agents.ts";
import type { StateStore } from "./state-store.ts";

export const CONNECTION_LABEL = "im/connection";
export const CONVERSATION_LABEL = "im/conversation";

export interface PrepareResult {
  agentId: string;
  context: string;
}

/** bots-contract/v1 target 注册表快照（无契约 = 空数组）。 */
export type ContractTargets = readonly PaseoImTargetEntry[];

/** 複数 bot 対応の contract エントリ選択 (fork 拡張、issue #682)。
 * エントリの match 条件 (connectionId / channel) はすべて AND で判定し、
 * match のないエントリはワイルドカードとして扱う。配列順の先勝ち。
 * どれも適合しなければ null (従来の targets[0] 無条件選択の一般化)。 */
export function selectContractEntry(
  config: Connection,
  contractTargets?: ContractTargets,
): PaseoImTargetEntry | null {
  for (const entry of contractTargets ?? []) {
    const match = entry.match;
    if (!match) return entry;
    if (match.connectionId && match.connectionId !== config.id) continue;
    if (match.channel && match.channel !== config.channel) continue;
    return entry;
  }
  return null;
}

/** 统一去向解析：显式会话绑定 > 接続デフォルト宛先 > 契约注册表回退。
 * 契约条目等效 {kind:'agent', agentId} target（不新增 target kind）；sharedHistory
 * 取 true：bots+ 主聊天按约定允许多个 IM 会话汇入同一 agent，不开共享会命中
 * 「已绑定其他 IM 会话」防护。返回 null 表示无任何去向（契约回退也不可用）。 */
export function resolveTarget(
  config: Connection,
  conversationKey: string,
  contractTargets?: ContractTargets,
): Target | null {
  const binding = (config.bindings as Record<string, Target | null>)[conversationKey];
  if (binding) return binding;
  if (config.target) return config.target;
  const entry = selectContractEntry(config, contractTargets);
  if (!entry) return null;
  return { kind: "agent", agentId: entry.agentId, sharedHistory: true };
}

/** Resolve the message destination and make sure a live agent exists for it. */
export class Router {
  private readonly daemon: () => Promise<PaseoApi>;
  private readonly log: (level: "info" | "warn" | "error", message: string) => void;
  private readonly contractTargets?: () => ContractTargets;
  private readonly invokePluginRpc?: () => Promise<InvokePluginRpc>;
  private readonly home?: () => string;

  constructor(
    daemon: () => Promise<PaseoApi>,
    log?: (level: "info" | "warn" | "error", message: string) => void,
    contractTargets?: () => ContractTargets,
    invokePluginRpc?: () => Promise<InvokePluginRpc>,
    home?: () => string,
  ) {
    this.daemon = daemon;
    this.log = log ?? (() => {});
    this.contractTargets = contractTargets;
    this.invokePluginRpc = invokePluginRpc;
    this.home = home;
  }

  private api(): Promise<PaseoApi> {
    return this.daemon();
  }

  targetFor(config: Connection, conversationKey: string): Target | null {
    const targets = this.contractTargets?.() ?? [];
    const target = resolveTarget(config, conversationKey, targets);
    const explicit =
      (config.bindings as Record<string, Target | null>)[conversationKey] ?? config.target;
    if (target && !explicit) {
      this.log("info", `[bots-contract] 会話 ${conversationKey} に明示的な宛先がないため、contract に従って agent ${target.kind === "agent" ? target.agentId : "不明"} にルーティングしました。`);
    }
    return target;
  }

  async prepare(
    config: Connection,
    state: StateStore,
    conversationKey: string,
    title: string,
  ): Promise<PrepareResult> {
    const api = await this.api();
    const target = this.targetFor(config, conversationKey);
    if (!target) {
      throw new UserFacingError("メッセージの宛先が未設定です：Paseo → IM でこの会話のチャットまたはワークスペースを選択してください。");
    }

    const known = state.get().conversations[conversationKey]?.agentId ?? null;
    let recreateSuffix = "";
    if (known) {
      const snapshot = await refreshLinkedAgent((await this.api()).agents.ref(known));
      if (snapshot && !snapshot.agent.archivedAt && snapshot.agent.status !== "closed") {
        return { agentId: known, context: "" };
      }
      // 已归档/关闭：按归档时间轮换幂等键，否则幂等创建会退回同一个死 agent
      const archivedAt = snapshot?.agent.archivedAt;
      recreateSuffix = archivedAt ? `-r${new Date(archivedAt).getTime()}` : "-r1";
      await state.mutate((draft) => {
        delete draft.conversations[conversationKey];
      });
    }

    const explicitTarget = (config.bindings as Record<string, Target | null>)[conversationKey] ?? config.target;
    const contractEntry = explicitTarget ? null : selectContractEntry(config, this.contractTargets?.() ?? []);
    if (contractEntry?.botThread) {
      return this.prepareBotThread(config, state, conversationKey, title, contractEntry, recreateSuffix);
    }

    if (target.kind === "agent") {
      if (!target.sharedHistory) {
        const reused = Object.entries(state.get().conversations).find(
          ([key, entry]) => entry.agentId === target.agentId && key !== conversationKey,
        );
        if (reused) {
          throw new UserFacingError(
            "この Paseo チャットは既に別の IM 会話に紐付いています。履歴を共有する場合はルーティング設定で明示的に有効化するか、別のチャットを選んでください。",
          );
        }
      }
      const snapshot = await refreshLinkedAgent(api.agents.ref(target.agentId));
      if (!snapshot || snapshot.agent.archivedAt || snapshot.agent.status === "closed") {
        throw new UserFacingError("選択した Paseo チャットは現在利用できません（アーカイブ済みの可能性があります）。");
      }
      await state.mutate((draft) => {
        draft.conversations[conversationKey] = {
          title: title || null,
          agentId: target.agentId,
          workspaceId: snapshot.agent.workspaceId ?? null,
          updatedAt: Date.now(),
        };
      });
      return { agentId: target.agentId, context: "" };
    }

    const workspace = api.workspaces.ref(target.workspaceId);
    const source = await workspace.refresh();
    if (!source || source.archivingAt) {
      throw new UserFacingError("選択したワークスペースは利用できません（アーカイブ済みの可能性があります）。");
    }
    const profile = target.profile;
    const buildPayload = (idempotencyKey: string) => ({
      idempotencyKey,
      config: {
        provider: profile.provider,
        ...(profile.modeId ? { modeId: profile.modeId } : {}),
        ...(profile.thinkingOptionId ? { thinkingOptionId: profile.thinkingOptionId } : {}),
        systemPrompt: profile.systemPrompt,
      },
      labels: { [CONNECTION_LABEL]: config.id, [CONVERSATION_LABEL]: conversationKey },
      title: `${config.name} · ${title || conversationKey}`,
    });

    const isAlive = (
      snap: { agent: { archivedAt?: string | null; status?: string | null } } | null | undefined,
    ) => Boolean(snap && !snap.agent.archivedAt && snap.agent.status !== "closed");

    // 首选幂等键创建；若 daemon 幂等返回了已归档/关闭实例，换随机键重建一次
    let agent = await workspace.agents.create(buildPayload(`im-agent-${config.id}-${conversationKey}${recreateSuffix}`));
    let created = await agent.refresh().catch(() => null);
    if (!isAlive(created)) {
      this.log("warn", `冪等作成が利用不能なインスタンスを返しました（${agent.id.slice(0, 8)}，status=${created?.agent?.status ?? "null"}）。ランダムキーで再作成します`);
      const retry = await workspace.agents.create(buildPayload(`im-agent-${config.id}-${conversationKey}-g${Date.now().toString(36)}`));
      created = await retry.refresh().catch(() => null);
      if (!isAlive(created)) {
        throw new UserFacingError("このワークスペースに新しい IM 会話チャットを作成できません（アーカイブ済みインスタンスが繰り返し返されます）。ワークスペースを確認して再試行してください。");
      }
      agent = retry;
    }
    const aliveId = agent.id;
    this.log("info", `会話 agent 準備完了：${aliveId.slice(0, 8)} (conv=${conversationKey.slice(0, 40)})`);
    await state.mutate((draft) => {
      draft.conversations[conversationKey] = {
        title: title || null,
        agentId: aliveId,
        workspaceId: created?.agent.workspaceId ?? null,
        updatedAt: Date.now(),
      };
    });
    return { agentId: aliveId, context: "" };
  }

  /** rate-limit fallback: 会話の botThread agent を別モデルで作り直す (issue #682)。
   * 旧 agent はそのまま残し (履歴参照用)、conversation のマッピングを新 agent に
   * 差し替える。botThread contract でない会話は null (fallback 不可)。 */
  async recreateBotThreadWithModel(
    config: Connection,
    state: StateStore,
    conversationKey: string,
    title: string,
    modelOverride: string,
  ): Promise<PrepareResult | null> {
    const explicitTarget = (config.bindings as Record<string, Target | null>)[conversationKey] ?? config.target;
    const contractEntry = explicitTarget ? null : selectContractEntry(config, this.contractTargets?.() ?? []);
    if (!contractEntry?.botThread) return null;
    return this.prepareBotThread(
      config,
      state,
      conversationKey,
      title,
      contractEntry,
      `-m${Date.now().toString(36)}`,
      modelOverride,
    );
  }

  /** 会話ごとに bot 人格付き agent を生成する経路 (issue #680, hermes 型)。
   * workspace は contract が指す bot の workspace、人格/memory/tools は
   * paseo-bots の RPC (system-prompt/mount) から組み立てる。 */
  private async prepareBotThread(
    config: Connection,
    state: StateStore,
    conversationKey: string,
    title: string,
    entry: PaseoImTargetEntry,
    recreateSuffix: string,
    modelOverride?: string,
  ): Promise<PrepareResult> {
    const botThread = entry.botThread!;
    if (!this.invokePluginRpc) {
      throw new UserFacingError("bot スレッドモードには plugin RPC 経路が必要です (daemon 接続を確認してください)。");
    }
    const api = await this.api();
    const workspace = api.workspaces.ref(botThread.workspaceId);
    const source = await workspace.refresh();
    if (!source || source.archivingAt) {
      throw new UserFacingError("bot のワークスペースは利用できません（アーカイブ済みの可能性があります）。");
    }

    let spec;
    try {
      spec = await buildBotThreadAgentSpec(
        {
          invokePluginRpc: await this.invokePluginRpc(),
          providersSnapshot: () => api.providers.snapshot().catch(() => null),
          log: this.log,
          ...(this.home ? { home: this.home() } : {}),
        },
        botThread.botId,
        undefined,
        modelOverride,
      );
    } catch (error) {
      throw new UserFacingError(`bot スレッド agent の構成に失敗しました: ${(error as Error).message}`);
    }

    const buildPayload = (idempotencyKey: string) => ({
      idempotencyKey,
      agentId: spec.agentId,
      config: spec.config as never,
      labels: {
        [BOT_LABEL]: botThread.botId,
        [CONNECTION_LABEL]: config.id,
        [CONVERSATION_LABEL]: conversationKey,
      },
      title: `${spec.bot.name} · ${title || conversationKey}`,
    });

    const isAlive = (
      snap: { agent: { archivedAt?: string | null; status?: string | null } } | null | undefined,
    ) => Boolean(snap && !snap.agent.archivedAt && snap.agent.status !== "closed");

    let agent = await workspace.agents.create(buildPayload(`im-bot-${config.id}-${conversationKey}${recreateSuffix}`));
    let created = await agent.refresh().catch(() => null);
    if (!isAlive(created)) {
      this.log("warn", `bot スレッド冪等作成が利用不能なインスタンスを返しました。ランダムキーで再作成します`);
      const retry = await workspace.agents.create(buildPayload(`im-bot-${config.id}-${conversationKey}-g${Date.now().toString(36)}`));
      created = await retry.refresh().catch(() => null);
      if (!isAlive(created)) {
        throw new UserFacingError("bot のワークスペースに新しい会話チャットを作成できません。ワークスペースを確認して再試行してください。");
      }
      agent = retry;
    }
    const aliveId = agent.id;
    this.log("info", `bot スレッド agent 準備完了：${aliveId.slice(0, 8)} (bot=${botThread.botId}, conv=${conversationKey.slice(0, 40)})`);
    await state.mutate((draft) => {
      draft.conversations[conversationKey] = {
        title: title || null,
        agentId: aliveId,
        workspaceId: created?.agent.workspaceId ?? null,
        updatedAt: Date.now(),
      };
    });
    return { agentId: aliveId, context: "" };
  }
}

/** 改接続去向时迁移「跟随旧 agent」的会话绑定：agent→agent 整体改绑新 agent，
 * agent→workspace 解除绑定（会话回归デフォルト宛先重新派发）。不迁移手动绑到其他
 * agent 的会话——那些是用户显式的细粒度路由。 */
export function migrateConversationTargets(
  conversations: Record<string, { agentId: string | null }>,
  fromAgentId: string,
  next: Target | null,
): void {
  const nextAgentId = next?.kind === "agent" ? next.agentId : null;
  for (const conversation of Object.values(conversations)) {
    if (conversation.agentId !== fromAgentId) continue;
    conversation.agentId = nextAgentId;
  }
}

export function migrateBindingTargets(
  bindings: Record<string, Target>,
  fromAgentId: string,
  next: Target | null,
): Record<string, Target> {
  const nextAgentId = next?.kind === "agent" ? next.agentId : null;
  const migrated: Record<string, Target> = {};
  for (const [key, binding] of Object.entries(bindings)) {
    if (binding?.kind === "agent" && binding.agentId === fromAgentId) {
      // 改到 workspace 时解除旧 agent 绑定，让该会话回归デフォルト宛先。
      if (nextAgentId === null) continue;
      migrated[key] = { ...binding, agentId: nextAgentId };
      continue;
    }
    migrated[key] = binding;
  }
  return migrated;
}
