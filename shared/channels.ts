/** Per-channel UI field specs and display metadata, shared by client forms and
 * server-side credential splitting/validation. */
import { CHANNEL_IDS, type ChannelId } from "./model.ts";

export interface FieldSpec {
  key: string;
  label: string;
  secure?: boolean;
  required?: boolean;
  placeholder?: string;
  help?: string;
}

export interface ChannelSpec {
  id: ChannelId;
  title: string;
  icon: string;
  hint: string;
  fields: FieldSpec[];
  pairing: boolean;
}

export const SECRET_KEYS: Record<ChannelId, string[]> = {
  telegram: ["botToken"],
  slack: ["botToken", "appToken"],
  discord: ["token"],
  feishu: ["appSecret"],
  dingtalk: ["clientSecret"],
  qq: ["appSecret"],
  wecom: ["secret"],
  "wecom-app": ["secret", "token", "encodingAESKey"],
  whatsapp: [],
  weixin: ["token"],
  imessage: [],
  matrix: ["accessToken", "password"],
};

function spec(
  id: ChannelId,
  title: string,
  icon: string,
  hint: string,
  fields: FieldSpec[],
  pairing = false,
): ChannelSpec {
  return { id, title, icon, hint, fields, pairing };
}

export const CHANNEL_SPECS: Record<ChannelId, ChannelSpec> = {
  telegram: spec(
    "telegram",
    "Telegram",
    "Send",
    "@BotFather で生成した Bot Token で接続します。DM では直接応答し、グループではメンションまたは返信時に応答します。",
    [
      {
        key: "botToken",
        label: "Bot Token",
        secure: true,
        required: true,
        placeholder: "123456:ABC-DEF...",
      },
    ],
  ),
  slack: spec(
    "slack",
    "Slack",
    "Slack",
    "プリセット App Manifest でアプリを作成し Socket Mode を有効化してから、Bot Token と App Token を入力してください。",
    [
      {
        key: "botToken",
        label: "Bot Token (xoxb-)",
        secure: true,
        required: true,
        placeholder: "xoxb-...",
      },
      {
        key: "appToken",
        label: "App Token (xapp-)",
        secure: true,
        required: true,
        placeholder: "xapp-...",
      },
    ],
  ),
  discord: spec(
    "discord",
    "Discord",
    "Gamepad2",
    "Developer Portal で生成した Bot Token を使用します。Message Content Intent の有効化が必要です。",
    [
      {
        key: "token",
        label: "Bot Token",
        secure: true,
        required: true,
      },
    ],
  ),
  feishu: spec(
    "feishu",
    "Feishu",
    "Bird",
    "Feishu オープンプラットフォームアプリの App ID と App Secret を入力してください。im:message 読み取りと im:resource アップロード権限が必要です。",
    [
      { key: "appId", label: "App ID", required: true },
      {
        key: "appSecret",
        label: "App Secret",
        secure: true,
        required: true,
      },
      {
        key: "domain",
        label: "ドメイン",
        placeholder: "feishu または lark。デフォルトは feishu",
      },
    ],
  ),
  dingtalk: spec(
    "dingtalk",
    "DingTalk",
    "Bolt",
    "DingTalk オープンプラットフォームの企業内部アプリの Client ID と Client Secret を入力し、bot 機能を有効化してください。",
    [
      { key: "clientId", label: "Client ID", required: true },
      {
        key: "clientSecret",
        label: "Client Secret",
        secure: true,
        required: true,
      },
    ],
  ),
  qq: spec(
    "qq",
    "QQ",
    "MessageSquare",
    "QQ オープンプラットフォーム bot の AppID と AppSecret を入力してください。WebSocket 長期接続を使用します。",
    [
      { key: "appId", label: "AppID", required: true },
      { key: "appSecret", label: "AppSecret", secure: true, required: true },
    ],
  ),
  wecom: spec(
    "wecom",
    "WeCom",
    "Briefcase",
    "WeCom スマート bot の Bot ID と Secret を入力するか、QR ペアリングで自動取得してください。",
    [
      { key: "botId", label: "Bot ID", required: true },
      { key: "secret", label: "Secret", secure: true, required: true },
    ],
    true,
  ),
  "wecom-app": spec(
    "wecom-app",
    "WeCom アプリ",
    "Building2",
    "WeCom 自建アプリの認証情報を入力してください。コールバックには公開到達可能な callbackBaseUrl が必要です。",
    [
      { key: "corpId", label: "企業 ID", required: true },
      { key: "agentId", label: "AgentId", required: true },
      { key: "secret", label: "アプリ Secret", secure: true, required: true },
      { key: "token", label: "コールバック Token", secure: true, required: true },
      {
        key: "encodingAESKey",
        label: "EncodingAESKey",
        secure: true,
        required: true,
      },
      { key: "callbackBaseUrl", label: "コールバックベース URL（公開 URL）" },
      { key: "apiBaseUrl", label: "API プロキシアドレス" },
    ],
  ),
  whatsapp: spec(
    "whatsapp",
    "WhatsApp",
    "Phone",
    "手机の WhatsApp で QR を読み取りデバイスを連携します。デフォルトでは自分との会話のみ応答します。",
    [],
    true,
  ),
  weixin: spec(
    "weixin",
    "WeChat",
    "MessageCircle",
    "WeChat の QR で bot にログインしてペアリングします。DM のみ対応。プロトコルは非公開インターフェースで、安定性リスクがあります。",
    [],
    true,
  ),
  imessage: spec(
    "imessage",
    "iMessage",
    "Smartphone",
    "macOS のみ：本機の Messages.app へのログインと、フルディスクアクセス・自動化権限の付与が必要です。Linux では利用できません。",
    [],
  ),
  matrix: spec(
    "matrix",
    "Matrix",
    "Network",
    "homeserver とアクセストークン、またはユーザー ID とパスワードのどちらかを入力してください。E2EE は未対応です。",
    [
      { key: "homeserver", label: "Homeserver", required: true, placeholder: "https://matrix.example.org" },
      { key: "userId", label: "ユーザー ID", required: true, placeholder: "@bot:example.org" },
      { key: "accessToken", label: "Access Token", secure: true, placeholder: "syt_..." },
      { key: "password", label: "パスワード", secure: true },
    ],
  ),
};

export const CHANNEL_LIST: ChannelSpec[] = CHANNEL_IDS.map(
  (id) => CHANNEL_SPECS[id],
);
