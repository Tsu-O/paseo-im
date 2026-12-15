import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { Target, Policy, Connection } from "../shared/config.ts";
import type { Choices } from "../shared/contracts.ts";
import { SettingsCard, SettingsRow, SettingsSelect, SettingsSwitch, SettingsInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

interface RouteEditorProps {
  theme: PluginSurfaceProps["theme"];
  choices: Choices | null;
  target: Target | null;
  onChange: (target: Target | null) => void;
}

function AgentTargetEditor({
  theme,
  choices,
  target,
  onChange,
}: { target: Extract<Target, { kind: "agent" }> } & Omit<RouteEditorProps, "target"> & { target: Target }) {
  const agentTarget = target.kind === "agent" ? target : null;
  return (
    <View style={{ gap: 8 }}>
      <SettingsSelect
        label="Paseo チャット"
        value={agentTarget?.agentId ?? ""}
        options={(choices?.agents ?? []).map((agent) => ({ value: agent.id, label: agent.title }))}
        onValueChange={(agentId) =>
          onChange({ kind: "agent", agentId, sharedHistory: agentTarget?.sharedHistory ?? false })
        }
      />
      <SettingsSwitch
        label="複数会話でこのチャット履歴を共有"
        hint="デフォルトでは 1 つの IM 会話が 1 つのチャットを占有します。有効にすると複数の IM 会話が同じ履歴に書き込みます。"
        value={agentTarget?.sharedHistory ?? false}
        onValueChange={(sharedHistory) => {
          if (agentTarget?.agentId) onChange({ kind: "agent", agentId: agentTarget.agentId, sharedHistory });
        }}
      />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        リストにないチャットは、先に Paseo で開いてから選択してください。
      </Text>
    </View>
  );
}

function WorkspaceTargetEditor({
  theme,
  choices,
  target,
  onChange,
}: { target: Extract<Target, { kind: "workspace" }> } & Omit<RouteEditorProps, "target"> & { target: Target }) {
  const workspaceTarget = target.kind === "workspace" ? target : null;
  const profile = workspaceTarget?.profile;
  // モデル ID 本身可含斜杠（如 "omp/opencode-zen/big-pickle"）：provider 取首段，其余全部是 model
  const providerValue = profile?.provider ?? "";
  const firstSlash = providerValue.indexOf("/");
  const providerId = firstSlash >= 0 ? providerValue.slice(0, firstSlash) : providerValue;
  const modelId = firstSlash >= 0 ? providerValue.slice(firstSlash + 1) : "";
  const provider = choices?.providers.find((entry) => entry.id === providerId) ?? null;
  const model = provider?.models.find((entry) => entry.id === modelId) ?? null;

  return (
    <View style={{ gap: 8 }}>
      <SettingsSelect
        label="ワークスペース"
        value={workspaceTarget?.workspaceId ?? ""}
        options={(choices?.workspaces ?? []).map((workspace) => ({ value: workspace.id, label: workspace.name }))}
        onValueChange={(workspaceId) =>
          onChange({
            kind: "workspace",
            workspaceId,
            profile: profile ?? { provider: "", modeId: undefined, thinkingOptionId: undefined, systemPrompt: "" },
          })
        }
      />
      <OptionPicker
        theme={theme}
        label="プロバイダー"
        value={providerId ?? ""}
        options={(choices?.providers ?? []).map((entry) => ({ value: entry.id, label: entry.label }))}
        onChange={(nextProviderId) => {
          if (!workspaceTarget) return;
          const nextProvider = choices?.providers.find((entry) => entry.id === nextProviderId) ?? null;
          onChange({
            kind: "workspace",
            workspaceId: workspaceTarget.workspaceId,
            profile: {
              provider: `${nextProviderId}/${nextProvider?.models[0]?.id ?? ""}`,
              modeId: undefined,
              thinkingOptionId: undefined,
              systemPrompt: profile?.systemPrompt ?? "",
            },
          });
        }}
      />
      {provider ? (
        <OptionPicker
          theme={theme}
          label="モデル"
          value={modelId ?? ""}
          options={provider.models.map((entry) => ({ value: entry.id, label: entry.label }))}
          onChange={(nextModelId) => {
            if (!workspaceTarget) return;
            onChange({
              kind: "workspace",
              workspaceId: workspaceTarget.workspaceId,
              profile: {
                provider: `${providerId}/${nextModelId}`,
                modeId: profile?.modeId,
                thinkingOptionId: profile?.thinkingOptionId,
                systemPrompt: profile?.systemPrompt ?? "",
              },
            });
          }}
        />
      ) : null}
      {model && model.modes.length ? (
        <SettingsSelect
          label="モード"
          value={profile?.modeId ?? ""}
          options={[{ value: "", label: "デフォルト" }, ...model.modes.map((mode) => ({ value: mode.id, label: mode.label }))]}
          onValueChange={(modeId) => {
            if (!workspaceTarget) return;
            onChange({
              kind: "workspace",
              workspaceId: workspaceTarget.workspaceId,
              profile: {
                provider: providerValue,
                modeId: modeId || undefined,
                thinkingOptionId: profile?.thinkingOptionId,
                systemPrompt: profile?.systemPrompt ?? "",
              },
            });
          }}
        />
      ) : null}
      {model && model.thinking.length ? (
        <SettingsSelect
          label="思考レベル"
          value={profile?.thinkingOptionId ?? ""}
          options={[{ value: "", label: "デフォルト" }, ...model.thinking.map((option) => ({ value: option.id, label: option.label }))]}
          onValueChange={(thinkingOptionId) => {
            if (!workspaceTarget) return;
            onChange({
              kind: "workspace",
              workspaceId: workspaceTarget.workspaceId,
              profile: {
                provider: providerValue,
                modeId: profile?.modeId,
                thinkingOptionId: thinkingOptionId || undefined,
                systemPrompt: profile?.systemPrompt ?? "",
              },
            });
          }}
        />
      ) : null}
      <SettingsInput
          label="システムプロンプト"
          hint="任意。新規作成される会話にのみ適用"
          initialValue={profile?.systemPrompt ?? ""}
          placeholder="任意"
          onChangeText={(systemPrompt) => {
            if (!workspaceTarget) return;
            onChange({
              kind: "workspace",
              workspaceId: workspaceTarget.workspaceId,
              profile: {
                provider: providerValue,
                modeId: profile?.modeId,
                thinkingOptionId: profile?.thinkingOptionId,
                systemPrompt,
              },
            });
          }}
        />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        各 IM 会話はこのワークスペース内に独立したチャットと履歴を作成します。
      </Text>
    </View>
  );
}

/** Destination editor: bind an existing chat or create per-conversation agents
 * in a workspace, for the default route or one conversation override. */
export function RouteEditor({ theme, choices, target, onChange }: RouteEditorProps) {
  const kind = target?.kind ?? "none";
  return (
    <View style={{ gap: 8 }}>
      <SettingsSelect
        label="宛先タイプ"
        value={kind}
        options={[
          { value: "none", label: "未設定（応答しない）" },
          { value: "agent", label: "既存の Paseo チャット" },
          { value: "workspace", label: "ワークスペース（会話ごとに新規チャット）" },
        ]}
        onValueChange={(value) => {
          if (value === "agent") {
            const first = choices?.agents[0]?.id;
            if (first) onChange({ kind: "agent", agentId: first, sharedHistory: false });
          } else if (value === "workspace") {
            const first = choices?.workspaces[0]?.id;
            const provider = choices?.providers[0];
            if (first && provider) {
              onChange({
                kind: "workspace",
                workspaceId: first,
                profile: { provider: `${provider.id}/${provider.models[0]?.id ?? ""}`, modeId: undefined, thinkingOptionId: undefined, systemPrompt: "" },
              });
            }
          } else {
            onChange(null);
          }
        }}
      />
      {target?.kind === "agent" ? (
        <AgentTargetEditor theme={theme} choices={choices} target={target} onChange={onChange} />
      ) : null}
      {target?.kind === "workspace" ? (
        <WorkspaceTargetEditor theme={theme} choices={choices} target={target} onChange={onChange} />
      ) : null}
    </View>
  );
}

export function PolicyEditor({
  policy,
  onChange,
}: {
  policy: Policy;
  onChange: (policy: Policy) => void;
}) {
  return (
    <SettingsCard>
      <SettingsSelect
        label="DM 権限"
        value={policy.directMessages}
        options={[
          { value: "operators", label: "許可リストユーザーのみ" },
          { value: "everyone", label: "全員" },
        ]}
        onValueChange={(value) => onChange({ ...policy, directMessages: value as Policy["directMessages"] })}
      />
      <SettingsSelect
        label="グループトリガー"
        value={policy.invocation}
        options={[
          { value: "mentions", label: "@メンションまたは返信時" },
          { value: "all", label: "すべてのメッセージ" },
        ]}
        onValueChange={(value) => onChange({ ...policy, invocation: value as Policy["invocation"] })}
      />
      <SettingsSelect
        label="グループのリクエスト権限"
        hint="「グループ管理者」はチャンネル側の管理者照会対応が必要です（QQ/DingTalk/WeCom アプリ/iMessage は非対応。許可リストユーザーとして扱われます）"
        value={policy.groupUsers}
        options={[
          { value: "operators", label: "許可リストユーザーのみ" },
          { value: "admins", label: "グループ管理者" },
          { value: "everyone", label: "すべてのグループメンバー" },
        ]}
        onValueChange={(value) => onChange({ ...policy, groupUsers: value as Policy["groupUsers"] })}
      />
      <SettingsSelect
        label="グループ接続方式"
        value={policy.groupAdmission}
        options={[
          { value: "approval", label: "接続に承認が必要" },
          { value: "operators", label: "許可リストユーザーは接続可能（承認は必要）" },
          { value: "everyone", label: "自動接続" },
        ]}
        onValueChange={(value) => onChange({ ...policy, groupAdmission: value as Policy["groupAdmission"] })}
      />
      <SettingsInput
        label="ユーザーリスト"
        hint="カンマ区切りのユーザー ID。DM/グループで「許可リストユーザー」を選んだ場合に有効"
        initialValue={policy.operators.join(", ")}
        placeholder="例: 10086, ou_abc123, @user:example.org"
        onChangeText={(text) =>
          onChange({
            ...policy,
            operators: text
              .split(/[,，\n]/)
              .map((entry) => entry.trim())
              .filter(Boolean)
              .slice(0, 100),
          })
        }
      />
    </SettingsCard>
  );
}

export function statusText(connection: {
  config: Connection;
  running: boolean;
  lastError: string | null;
  ready: boolean;
  pendingGroups: unknown[];
}): { label: string; tone: "ok" | "warn" | "idle" } {
  if (!connection.config.enabled) return { label: "一時停止", tone: "idle" };
  if (connection.lastError) return { label: "要注意", tone: "warn" };
  if (connection.pendingGroups.length > 0) return { label: "承認待ちグループあり", tone: "warn" };
  if (!connection.config.target && Object.keys(connection.config.bindings).length === 0) {
    return { label: "宛先の選択待ち", tone: "warn" };
  }
  if (!connection.running) return { label: "接続中…", tone: "idle" };
  return { label: "準備完了", tone: "ok" };
}

/** 长列表选择器：宿主自适应菜单选项超高时无法滚动，这里用屏内 ScrollView
 * 自绘（web 滚轮 / 移动触屏均可滚动），仅用于选项较多的下拉。 */
export function OptionPicker({
  theme,
  label,
  value,
  options,
  onChange,
}: {
  theme: { colors: { foreground: string; foregroundMuted: string; accent: string; accentForeground: string; surface1: string; border: string } };
  label: string;
  value: string;
  options: readonly { label: string; value: string }[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => setOpen((prev) => !prev)}
        style={{ paddingVertical: 10 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={{ color: theme.colors.foreground, flex: 1 }}>{label}</Text>
          <Text
            style={{
              color: current ? theme.colors.foreground : theme.colors.foregroundMuted,
              marginRight: 6,
              maxWidth: 200,
            }}
            numberOfLines={1}
          >
            {current?.label ?? "未選択"}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted }}>{open ? "▾" : "›"}</Text>
        </View>
      </Pressable>
      {open ? (
        <View
          style={{
            maxHeight: 260,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 8,
            overflow: "hidden",
            backgroundColor: theme.colors.surface1,
          }}
        >
          <ScrollView style={{ maxHeight: 258 }} nestedScrollEnabled>
            {options.map((option) => (
              <Pressable
                key={option.value}
                accessibilityRole="button"
                onPress={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                style={{
                  paddingVertical: 9,
                  paddingHorizontal: 12,
                  backgroundColor: option.value === value ? theme.colors.accent : "transparent",
                }}
              >
                <Text
                  style={{
                    color: option.value === value ? theme.colors.accentForeground : theme.colors.foreground,
                  }}
                  numberOfLines={1}
                >
                  {option.label}
                </Text>
              </Pressable>
            ))}
            {options.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, padding: 10 }}>項目はまだありません</Text>
            ) : null}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}
