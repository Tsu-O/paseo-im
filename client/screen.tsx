import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, ScrollView, Text, View } from "react-native";
import {
  choicesRpc,
  connectRpc,
  disconnectRpc,
  listRpc,
  pairingPollRpc,
  pairingStartRpc,
  reviewRpc,
  revokeRpc,
  saveRpc,
  testRpc,
  type Choices,
  type ConnectionView,
} from "../shared/contracts.ts";
import { CHANNEL_LIST, type ChannelSpec } from "../shared/channels.ts";
import { imSettings } from "../shared/settings.ts";
import type { Connection, Policy, Target } from "../shared/config.ts";
import { RouteEditor, PolicyEditor, statusText } from "./route-editor.tsx";

const pollMs = 5_000;

interface ListResult {
  channels: { channel: string; connections: ConnectionView[] }[];
}

function useConnectionList(client: Pick<PluginClientContext, "rpc">, refreshToken: number): ListResult | null {
  const [result, setResult] = useState<ListResult | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const next = await client.rpc(listRpc, {});
        if (alive) setResult(next);
      } catch {
        // 轮询失败保留上次结果；错误在状態列显示。
      }
    };
    void load();
    const timer = setInterval(() => void load(), pollMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [client, refreshToken]);
  return result;
}

function statusColor(theme: PluginScreenProps["theme"], tone: "ok" | "warn" | "idle"): string {
  if (tone === "ok") return theme.colors.statusSuccess;
  if (tone === "warn") return theme.colors.statusDanger;
  return theme.colors.foregroundMuted;
}

function ConnectionsRow({
  theme,
  view,
  active,
  onPress,
}: {
  theme: PluginScreenProps["theme"];
  view: ConnectionView;
  active: boolean;
  onPress: () => void;
}) {
  const status = statusText(view);
  return (
    <Pressable
      onPress={onPress}
      style={{
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 8,
        backgroundColor: active ? theme.colors.surface1 : "transparent",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: statusColor(theme, status.tone) }} />
        <Text style={{ color: theme.colors.foreground, flex: 1 }} numberOfLines={1}>
          {view.config.name}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{status.label}</Text>
      </View>
    </Pressable>
  );
}

// labelAccessory renders on the web host only and is absent from the mobile host + SDK types,
// so the reveal toggle lives in a plain Pressable strip under the input (renders everywhere).
function SecureField({
  theme,
  label,
  hint,
  placeholder,
  onTextChange,
}: {
  theme: PluginScreenProps["theme"];
  label: string;
  hint?: string;
  placeholder?: string;
  onTextChange: (text: string) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  return (
    <View>
      <SettingsInput
        label={label}
        hint={hint}
        placeholder={placeholder}
        secureTextEntry={!revealed}
        onChangeText={onTextChange}
      />
      <Pressable
        onPress={() => setRevealed((value) => !value)}
        accessibilityRole="button"
        accessibilityLabel={revealed ? `${label}を隠す` : `${label}を表示`}
        hitSlop={6}
        style={{
          flexDirection: "row",
          alignSelf: "flex-end",
          alignItems: "center",
          gap: 4,
          paddingVertical: 6,
          paddingHorizontal: 8,
        }}
      >
        <Icon name={revealed ? "eye-off" : "eye"} size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{revealed ? "非表示" : "平文を表示"}</Text>
      </Pressable>
    </View>
  );
}

function ConnectForm({
  theme,
  spec,
  client,
  onDone,
}: {
  theme: PluginScreenProps["theme"];
  spec: ChannelSpec;
  client: Pick<PluginClientContext, "rpc">;
  onDone: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // QR ペアリング渠道（WeChat/WhatsApp/企微任意）：服务端 pairingStart 不带 connectionId
  // 时会自动创建接続并在ペアリング成功后激活，避免「凭据只能由ペアリング产生」的鸡生蛋死锁。
  const [pairAttempt, setPairAttempt] = useState<string | null>(null);
  const [pairQr, setPairQr] = useState<string | null>(null);
  const [pairStatus, setPairStatus] = useState<string | null>(null);
  const manual = spec.fields.length > 0;

  const statusLabel = (status: string, detail?: string | null) =>
    detail ? `${status}: ${detail}` : status === "pending" ? "スキャン待ち…" : status === "scanned" ? "スキャン済み。手机で確認してください" : status;

  const startPairing = async () => {
    setError(null);
    setPairQr(null);
    setPairStatus("準備中…");
    try {
      const result = await client.rpc(pairingStartRpc, { channel: spec.id });
      setPairAttempt(result.attemptId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  useEffect(() => {
    if (!pairAttempt) return;
    let alive = true;
    const poll = async () => {
      try {
        const result = await client.rpc(pairingPollRpc, { attemptId: pairAttempt });
        if (!alive) return;
        setPairQr(result.qrDataUrl ?? null);
        setPairStatus(statusLabel(result.status, result.detail));
        if (result.status === "ok") {
          setPairAttempt(null);
          if (result.connectionId) onDone(result.connectionId);
        } else if (result.status === "expired" || result.status === "failed") {
          setPairAttempt(null);
        }
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
        setPairAttempt(null);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [pairAttempt, client, onDone]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await client.rpc(connectRpc, { channel: spec.id, name: name || `${spec.title} 接続`, fields });
      onDone(result.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title={`${spec.title} に接続`}>
      <SettingsCard>
        {manual ? <SettingsInput label="接続名" placeholder={`例: 私の${spec.title}`} onChangeText={setName} /> : null}
        {spec.fields.map((field) =>
          field.secure ? (
            <SecureField
              key={field.key}
              theme={theme}
              label={field.label}
              hint={field.help}
              placeholder={field.placeholder}
              onTextChange={(value) => setFields((current) => ({ ...current, [field.key]: value }))}
            />
          ) : (
            <SettingsInput
              key={field.key}
              label={field.label}
              hint={field.help}
              placeholder={field.placeholder}
              onChangeText={(value) => setFields((current) => ({ ...current, [field.key]: value }))}
            />
          )
        )}
        {manual ? (
          <SettingsAction label="接続" actionLabel={busy ? "接続中…" : "接続"} disabled={busy} onPress={() => void submit()} />
        ) : null}
        {spec.pairing ? (
          pairAttempt ? (
            <>
              {pairQr ? (
                <Image source={{ uri: pairQr }} style={{ width: 220, height: 220, alignSelf: "center", margin: 12 }} />
              ) : null}
              <SettingsRow label="ペアリング状態" hint="QR の期限切れや失敗時は「再スキャン」を押してください">
                <Text style={{ color: theme.colors.foreground }}>{pairStatus ?? "…"}</Text>
              </SettingsRow>
              <SettingsAction
                label="再スキャン"
                actionLabel="再スキャン"
                onPress={() => {
                  setPairAttempt(null);
                  void startPairing();
                }}
              />
            </>
          ) : (
            <SettingsAction label="QR ペアリング" actionLabel="QR ペアリングを開始" onPress={() => void startPairing()} />
          )
        ) : null}
      </SettingsCard>
      {error ? <Text style={{ color: theme.colors.statusDanger, marginTop: 8 }}>{error}</Text> : null}
    </SettingsSection>
  );
}

function PairingPanel({
  theme,
  spec,
  client,
  connectionId,
  onRefresh,
}: {
  theme: PluginScreenProps["theme"];
  spec: ChannelSpec;
  client: Pick<PluginClientContext, "rpc">;
  connectionId: string;
  onRefresh: () => void;
}) {
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setError(null);
    setStatus("スキャン待ち…");
    try {
      const result = await client.rpc(pairingStartRpc, { channel: spec.id, connectionId });
      setAttemptId(result.attemptId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  useEffect(() => {
    if (!attemptId) return;
    let alive = true;
    const poll = async () => {
      try {
        const result = await client.rpc(pairingPollRpc, { attemptId });
        if (!alive) return;
        setQr(result.qrDataUrl ?? null);
        setStatus(result.detail ? `${result.status}: ${result.detail}` : result.status);
        if (result.status === "ok" || result.status === "expired" || result.status === "failed") {
          setAttemptId(null);
          if (result.status === "ok") onRefresh();
        }
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
        setAttemptId(null);
      }
    };
    const timer = setInterval(() => void poll(), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [attemptId, client, onRefresh]);

  return (
    <SettingsSection title="QR ペアリング">
      <SettingsCard>
        <SettingsRow label="状態" hint={spec.hint}>
          <Text style={{ color: theme.colors.foreground }}>{status ?? "未開始"}</Text>
        </SettingsRow>
        {qr ? <Image source={{ uri: qr }} style={{ width: 220, height: 220, alignSelf: "center", margin: 12 }} /> : null}
        <SettingsAction label="ペアリング" actionLabel={attemptId ? "再スキャン" : "ペアリング開始"} onPress={() => void start()} />
      </SettingsCard>
      {error ? <Text style={{ color: theme.colors.statusDanger, marginTop: 8 }}>{error}</Text> : null}
    </SettingsSection>
  );
}

function ConnectionDetail({
  theme,
  client,
  view,
  choices,
  onRefresh,
  onBack,
  compact,
}: {
  theme: PluginScreenProps["theme"];
  client: Pick<PluginClientContext, "rpc">;
  view: ConnectionView;
  choices: Choices | null;
  onRefresh: () => void;
  onBack: () => void;
  compact: boolean;
}) {
  const config = view.config;
  const [name, setName] = useState(config.name);
  const [enabled, setEnabled] = useState(config.enabled);
  const [target, setTarget] = useState<Target | null>(config.target);
  const [bindings, setBindings] = useState<Record<string, Target>>(config.bindings as Record<string, Target>);
  const [policy, setPolicy] = useState<Policy>(config.policy);
  const [scope, setScope] = useState("default");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const spec = CHANNEL_LIST.find((entry) => entry.id === config.channel)!;
  const status = statusText(view);

  const save = async () => {
    setError(null);
    setNotice(null);
    try {
      await client.rpc(saveRpc, { id: config.id, revision: config.revision, name, enabled, target, bindings, policy });
      setNotice("保存済み");
      onRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const disconnect = async () => {
    try {
      await client.rpc(disconnectRpc, { id: config.id });
      onRefresh();
      onBack();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const test = async () => {
    setError(null);
    try {
      const result = await client.rpc(testRpc, { id: config.id });
      setNotice(result.ok ? "接続テスト成功" : `接続テストに失敗しました：${result.detail ?? "原因不明"}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const currentTarget = scope === "default" ? target : bindings[scope] ?? null;
  const scopeOptions = [
    { value: "default", label: "デフォルト宛先" },
    ...view.conversations.map((conversation) => ({ value: conversation.key, label: conversation.title ?? conversation.key })),
  ];

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
      <Pressable onPress={onBack}>
        <Text style={{ color: theme.colors.accent, marginBottom: 8 }}>‹ 返回 {spec.title}</Text>
      </Pressable>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: statusColor(theme, status.tone) }} />
        <Text style={{ color: theme.colors.foreground, fontSize: 18, fontWeight: 600 }}>{config.name}</Text>
        <Text style={{ color: theme.colors.foregroundMuted }}>{status.label}</Text>
      </View>
      {view.lastError ? <Text style={{ color: theme.colors.statusDanger }}>{view.lastError}</Text> : null}

      <SettingsSection title="接続">
        <SettingsCard>
          <SettingsInput label="名前" initialValue={config.name} onChangeText={setName} />
          <SettingsSwitch label="メッセージ受信" value={enabled} onValueChange={setEnabled} />
          <SettingsAction label="テスト" actionLabel="接続テスト" onPress={() => void test()} />
          <SettingsAction label="保存" actionLabel="設定を保存" onPress={() => void save()} />
          <SettingsAction label="削除" actionLabel="接続を削除" onPress={() => void disconnect()} />
        </SettingsCard>
      </SettingsSection>

      {spec.pairing ? (
        <PairingPanel theme={theme} spec={spec} client={client} connectionId={config.id} onRefresh={onRefresh} />
      ) : null}

      <SettingsSection title="メッセージ宛先">
        <SettingsCard>
          <SettingsSelect
            label="設定範囲"
            value={scope}
            options={scopeOptions}
            onValueChange={(value) => setScope(value)}
          />
          <RouteEditor
            theme={theme}
            choices={choices}
            target={currentTarget}
            onChange={(next) => {
              if (scope === "default") setTarget(next);
              else if (next) setBindings((current) => ({ ...current, [scope]: next }));
              else
                setBindings((current) => {
                  const { [scope]: _removed, ...rest } = current;
                  return rest;
                });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="アクセスポリシー">
        <PolicyEditor policy={policy} onChange={setPolicy} />
      </SettingsSection>

      {view.pendingGroups.length ? (
        <SettingsSection title="承認待ちグループ">
          <SettingsCard>
            {view.pendingGroups.map((group) => (
              <SettingsRow key={group.id} label={group.title ?? group.id}>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <SettingsAction
                    label="通過"
                    actionLabel="通過"
                    onPress={() => {
                      void client.rpc(reviewRpc, { id: config.id, chatId: group.id, approve: true }).then(onRefresh);
                    }}
                  />
                  <SettingsAction
                    label="拒否"
                    actionLabel="拒否"
                    onPress={() => {
                      void client.rpc(reviewRpc, { id: config.id, chatId: group.id, approve: false }).then(onRefresh);
                    }}
                  />
                </View>
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsSection>
      ) : null}

      {view.groups.length ? (
        <SettingsSection title="接続済みグループ">
          <SettingsCard>
            {view.groups.map((group) => (
              <SettingsRow key={group.id} label={group.title ?? group.id}>
                <SettingsAction
                  label="除外"
                  actionLabel="除外"
                  onPress={() => {
                    void client.rpc(revokeRpc, { id: config.id, chatId: group.id }).then(onRefresh);
                  }}
                />
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsSection>
      ) : null}

      {view.conversations.length ? (
        <SettingsSection title="関連付け済み会話">
          <SettingsCard>
            {view.conversations.map((conversation) => (
              <SettingsRow
                key={conversation.key}
                label={conversation.title ?? conversation.key}
                hint={conversation.agentId ?? undefined}
              >
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{conversation.key}</Text>
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsSection>
      ) : null}

      {notice ? <Text style={{ color: theme.colors.statusSuccess }}>{notice}</Text> : null}
      {error ? <Text style={{ color: theme.colors.statusDanger }}>{error}</Text> : null}
    </ScrollView>
  );
}

function GlobalSettingsSection({ theme }: { theme: PluginScreenProps["theme"] }) {
  const settings = useSettings(imSettings);
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="一般設定">
        <SettingsCard>
          <Text style={{ color: theme.colors.foregroundMuted }}>
            {settings.status === "loading" ? "設定を読み込み中…" : "設定を利用できません"}
          </Text>
        </SettingsCard>
      </SettingsSection>
    );
  }
  const { values, save, revision, saving } = settings;
  const numberField = (key: keyof typeof values, label: string, hint?: string) => (
    <SettingsInput
      key={key}
      label={label}
      hint={hint}
      initialValue={String(values[key])}
      onChangeText={(text) => {
        const parsed = Number(text);
        if (Number.isFinite(parsed)) void save({ ...values, [key]: parsed }, revision);
      }}
    />
  );
  return (
    <SettingsSection title="一般設定">
      <SettingsCard>
        {numberField("imageMaxDownloadMb", "画像オリジナルの上限 (MB)")}
        {numberField("imageMaxSingleMb", "モデル入力の1枚あたり上限 (MB)")}
        {numberField("imageMaxTotalMb", "モデル入力の合計上限 (MB)")}
        {numberField("imageMaxCount", "1メッセージあたりの画像数上限")}
        {numberField("attachmentTtlHours", "添付ファイルの保持（時間、-1 で無期限）")}
        {numberField("deferTimeoutMinutes", "結果再送の待ち時間（分）")}
        {numberField(
          "rateLimitWaitThresholdMinutes",
          "rate limit 待機の閾値（分）",
          "reset がこれ以内なら待機して無料モデルで再試行、超えたら fallback モデルを使う",
        )}
        <SettingsInput
          label="rate limit fallback モデル"
          hint="カンマ区切り（例: swe-2-1-low-priority）。2 分超の rate limit で順に試す"
          initialValue={values.rateLimitFallbackModels.join(", ")}
          onChangeText={(text) => {
            const models = text
              .split(",")
              .map((model) => model.trim())
              .filter((model) => model.length > 0);
            void save({ ...values, rateLimitFallbackModels: models }, revision);
          }}
        />
        <SettingsSwitch
          label="reset 待ち後に無料モデルで再試行"
          hint="fallback が無い/使えないとき、reset 時間だけ待って無料モデルで再送する"
          value={values.rateLimitRetryAfterReset}
          onValueChange={(value) => void save({ ...values, rateLimitRetryAfterReset: value }, revision)}
        />
        {numberField("rateLimitMaxResetAttempts", "reset 待ち再試行の最大回数")}
        <SettingsSelect
          label="ビジー時の動作"
          hint="タスク実行中に新着メッセージが届いた場合の動作"
          value={values.busyMode}
          options={[
            { value: "queue", label: "キュー" },
            { value: "steer", label: "割り込み" },
          ]}
          onValueChange={(value) => void save({ ...values, busyMode: value as "queue" | "steer" }, revision)}
        />
        {saving ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>保存中…</Text> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

export function ImScreen({ theme, layout, client }: PluginScreenProps & { client: PluginClientContext }) {
  const [refreshToken, setRefreshToken] = useState(0);
  const result = useConnectionList(client, refreshToken);
  const [selection, setSelection] = useState<{ channel: string; connectionId: string } | null>(null);
  const [openChannel, setOpenChannel] = useState<string | null>(null);
  const [choices, setChoices] = useState<Choices | null>(null);

  useEffect(() => {
    void client
      .rpc(choicesRpc, {})
      .then(setChoices)
      .catch(() => {});
  }, [client]);

  const refresh = () => setRefreshToken((token) => token + 1);
  const compact = layout.compact;

  const selected = useMemo(() => {
    if (!selection || !result) return null;
    const channel = result.channels.find((entry) => entry.channel === selection.channel);
    return channel?.connections.find((view) => view.config.id === selection.connectionId) ?? null;
  }, [selection, result]);

  if (selected) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <ConnectionDetail
          theme={theme}
          client={client}
          view={selected}
          choices={choices}
          onRefresh={refresh}
          onBack={() => setSelection(null)}
          compact={compact}
        />
      </View>
    );
  }

  if (openChannel) {
    const spec = CHANNEL_LIST.find((entry) => entry.id === openChannel)!;
    const connections = result?.channels.find((entry) => entry.channel === openChannel)?.connections ?? [];
    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
        <Pressable onPress={() => setOpenChannel(null)}>
          <Text style={{ color: theme.colors.accent }}>‹ 返回渠道列表</Text>
        </Pressable>
        <Text style={{ color: theme.colors.foreground, fontSize: 18 }}>{spec.title}</Text>
        <Text style={{ color: theme.colors.foregroundMuted }}>{spec.hint}</Text>
        {connections.length ? (
          <SettingsCard>
            {connections.map((view) => (
              <ConnectionsRow
                key={view.config.id}
                theme={theme}
                view={view}
                active={false}
                onPress={() => setSelection({ channel: openChannel, connectionId: view.config.id })}
              />
            ))}
          </SettingsCard>
        ) : null}
        <ConnectForm
          theme={theme}
          spec={spec}
          client={client}
          onDone={(id) => {
            refresh();
            setSelection({ channel: openChannel, connectionId: id });
          }}
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 20 }}>IM bot</Text>
      <Text style={{ color: theme.colors.foregroundMuted }}>
        把Feishu、WeChat、DingTalk、WeCom、QQ、Slack、Telegram、Discord、WhatsApp、iMessage、Matrix 接続 Paseo agent。
      </Text>
      <SettingsCard>
        {CHANNEL_LIST.map((spec) => {
          const connections = result?.channels.find((entry) => entry.channel === spec.id)?.connections ?? [];
          const activeCount = connections.filter((view) => view.running).length;
          return (
            <Pressable
              key={spec.id}
              onPress={() => setOpenChannel(spec.id)}
              style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 }}
            >
              <Text style={{ color: theme.colors.foreground, flex: 1 }}>{spec.title}</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                {connections.length ? `${activeCount}/${connections.length} オンライン` : "未接続"}
              </Text>
            </Pressable>
          );
        })}
      </SettingsCard>
      <GlobalSettingsSection theme={theme} />
    </ScrollView>
  );
}
