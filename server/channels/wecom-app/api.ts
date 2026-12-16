/** Outbound WeCom self-built application API: token cache, message/send,
 * media/upload and media/get.
 * Protocol facts ported from xmanrui/dsh-im (MIT). */
import {
  cleanString,
  isRecord,
  normalizeApiBaseUrl,
  splitUtf8ByBytes,
  WecomAppApiError,
} from "./protocol.ts";

export interface ApiTarget {
  /** User id for direct messages, mutually exclusive with chatId. */
  userId?: string;
  /** Group chat id for group conversations, mutually exclusive with userId. */
  chatId?: string;
  signal?: AbortSignal;
}

export interface TokenCacheOptions {
  /** Fetch the raw token document from /cgi-bin/gettoken. */
  fetchToken: (signal?: AbortSignal) => Promise<{ access_token?: unknown; expires_in?: unknown }>;
}

/** Cached access_token, refreshed 300s before expiry; concurrent callers share
 * a single in-flight request. */
export class WecomAppTokenCache {
  readonly #fetchToken: TokenCacheOptions["fetchToken"];
  #value: string | null = null;
  #expiresAt = 0;
  #pending: Promise<string> | null = null;

  constructor({ fetchToken }: TokenCacheOptions) {
    this.#fetchToken = fetchToken;
  }

  invalidate(): void {
    this.#value = null;
    this.#expiresAt = 0;
  }

  async getToken(signal?: AbortSignal): Promise<string> {
    if (this.#value && Date.now() < this.#expiresAt) return this.#value;
    if (!this.#pending) {
      this.#pending = this.#fetchToken(signal)
        .then((payload) => {
          const token = cleanString(payload.access_token);
          if (!token) throw new WecomAppApiError("token-missing", "WeCom が access_token を返しませんでした。CorpID とアプリ Secret を確認してください");
          const lifetime = Number(payload.expires_in);
          const margin = Number.isFinite(lifetime) && lifetime > 300 ? lifetime - 300 : 3_600;
          this.#value = token;
          this.#expiresAt = Date.now() + margin * 1_000;
          return token;
        })
        .finally(() => {
          this.#pending = null;
        });
    }
    return this.#pending;
  }
}

export interface WecomAppApiOptions {
  corpId: string;
  corpSecret: string;
  agentId: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface ApiResult {
  status: number;
  payload: Record<string, unknown>;
}

/** Outbound API client. All failures surface as WecomAppApiError with Chinese,
 * user-actionable messages. */
export class WecomAppApi {
  readonly corpId: string;
  readonly corpSecret: string;
  readonly agentId: string;
  readonly apiBaseUrl: string;
  readonly #fetchImpl: typeof fetch;
  readonly #timeoutMs: number;
  readonly #tokens: WecomAppTokenCache;

  constructor({ corpId, corpSecret, agentId, apiBaseUrl, fetchImpl, timeoutMs = 15_000 }: WecomAppApiOptions) {
    if (!cleanString(corpId) || !cleanString(agentId)) {
      throw new TypeError("WecomAppApi requires corpId and agentId");
    }
    // corpSecret may legitimately be absent at construction time (the adapter
    // validates credentials in start() with a user-facing error); requests
    // fail with a Chinese WecomAppApiError instead of a raw TypeError.
    this.corpId = cleanString(corpId)!;
    this.corpSecret = corpSecret ?? "";
    this.agentId = cleanString(agentId)!;
    this.apiBaseUrl = normalizeApiBaseUrl(apiBaseUrl);
    this.#fetchImpl = fetchImpl ?? fetch;
    this.#timeoutMs = timeoutMs;
    this.#tokens = new WecomAppTokenCache({ fetchToken: (signal) => this.#getTokenDocument(signal) });
  }

  invalidateToken(): void {
    this.#tokens.invalidate();
  }

  async #fetchJson(
    url: URL,
    { method = "GET", body, headers, signal, timeoutMs }: {
      method?: string;
      body?: string | FormData;
      headers?: Record<string, string>;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {},
  ): Promise<ApiResult> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, timeoutMs ?? this.#timeoutMs);
    if (signal) {
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    }
    try {
      const response = await this.#fetchImpl(url, { method, body, headers, signal: controller.signal });
      const text = await response.text();
      let payload: Record<string, unknown> = {};
      if (text) {
        try {
          const parsed: unknown = JSON.parse(text);
          if (isRecord(parsed)) payload = parsed;
        } catch {
          // 200 + HTML/截断响应同样无法当作成功：errcode 缺失会让消息静默丢失，
          // 必须按 bad-response 抛错（5xx/429 保持可重试语义）。
          throw new WecomAppApiError(
            "bad-response",
            `WeCom API が解析できない内容を返しました（HTTP ${response.status}）`,
            { transient: response.status >= 500 || response.status === 429 },
          );
        }
      }
      if (!response.ok && !payload.errcode) {
        throw new WecomAppApiError(
          "bad-status",
          `WeCom API リクエストに失敗しました（HTTP ${response.status}）`,
          { transient: response.status >= 500 || response.status === 429 },
        );
      }
      return { status: response.status, payload };
    } catch (error) {
      if (error instanceof WecomAppApiError) throw error;
      if (signal?.aborted || controller.signal.aborted) {
        throw new WecomAppApiError("api-aborted", "WeCom API リクエストはキャンセルされました", { transient: true });
      }
      throw new WecomAppApiError(
        "network-failed",
        `WeCom API ネットワークリクエストに失敗しました：${error instanceof Error ? error.message : String(error)}`,
        { transient: true },
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  #apiError(errcode: number, errmsg: unknown): WecomAppApiError {
    const code = String(errcode);
    const message = `WeCom API の呼び出しに失敗しました（${code}：${cleanString(errmsg) ?? "unknown"}）`;
    const providerCode = code;
    if (errcode === 60020) {
      return new WecomAppApiError("trusted-ip", `${message}。WeCom 管理画面でこのサーバーのグローバル IP を「企業の信頼 IP」に追加してください`, { providerCode });
    }
    if (errcode === 81013) {
      return new WecomAppApiError("invalid-user", `${message}。userid または chatid が存在しません。アプリの可視範囲と会話を確認してください`, { providerCode });
    }
    if (errcode === 40056) {
      return new WecomAppApiError("invalid-agent", `${message}。agentid が不正です。自建アプリの AgentId を確認してください`, { providerCode });
    }
    if (errcode === 40001 || errcode === 41001 || errcode === 42001 || errcode === 40014) {
      return new WecomAppApiError("bad-credential", `${message}。CorpID とアプリ Secret が正しいか確認してください`, { providerCode });
    }
    return new WecomAppApiError("api-failed", message, { providerCode, transient: errcode === -1 });
  }

  async #getTokenDocument(signal?: AbortSignal): Promise<{ access_token?: unknown; expires_in?: unknown }> {
    const url = new URL(`${this.apiBaseUrl}/cgi-bin/gettoken`);
    url.searchParams.set("corpid", this.corpId);
    url.searchParams.set("corpsecret", this.corpSecret);
    const { payload } = await this.#fetchJson(url, { signal });
    const errcode = Number(payload.errcode ?? 0);
    if (errcode !== 0) throw this.#apiError(errcode, payload.errmsg);
    return payload;
  }

  /** Generic JSON GET/POST against the cgi-bin API with token injection and a
   * single retry when the cached token has expired server-side. */
  async request(pathname: string, { query, signal, retryOnToken = true }: {
    query?: Record<string, string>;
    signal?: AbortSignal;
    retryOnToken?: boolean;
  } = {}): Promise<Record<string, unknown>> {
    const token = await this.#tokens.getToken(signal);
    const url = new URL(`${this.apiBaseUrl}${pathname}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    url.searchParams.set("access_token", token);
    const { payload } = await this.#fetchJson(url, { signal });
    const errcode = Number(payload.errcode ?? 0);
    if (errcode !== 0) {
      if (retryOnToken && (errcode === 40014 || errcode === 42001)) {
        this.#tokens.invalidate();
        return this.request(pathname, { query, signal, retryOnToken: false });
      }
      throw this.#apiError(errcode, payload.errmsg);
    }
    return payload;
  }

  async #send({ payload, signal, retryOnToken = true }: { payload: Record<string, unknown>; signal?: AbortSignal; retryOnToken?: boolean }): Promise<Record<string, unknown>> {
    const token = await this.#tokens.getToken(signal);
    const url = new URL(`${this.apiBaseUrl}/cgi-bin/message/send`);
    url.searchParams.set("access_token", token);
    const { payload: result } = await this.#fetchJson(url, {
      method: "POST",
      body: JSON.stringify({ ...payload, agentid: Number(this.agentId) }),
      headers: { "content-type": "application/json" },
      signal,
    });
    const errcode = Number(result.errcode ?? 0);
    if (retryOnToken && (errcode === 40014 || errcode === 42001)) {
      // Server-side token expiry: refresh once and resend.
      this.#tokens.invalidate();
      return this.#send({ payload, signal, retryOnToken: false });
    }
    if (errcode !== 0) throw this.#apiError(errcode, result.errmsg);
    const invalid = result.invaliduser;
    if (Array.isArray(invalid) && invalid.length > 0) {
      throw new WecomAppApiError(
        "invalid-user",
        `メッセージが届きませんでした：${invalid.map(String).join(", ")}。受信者がまだアプリの可視範囲内にいるか確認してください`,
        { providerCode: "81013" },
      );
    }
    return result;
  }

  /** Sends a text message, chunked at the 2048 UTF-8 byte platform limit. */
  async sendText({ userId, chatId, content, signal }: ApiTarget & { content: string }): Promise<Record<string, unknown>> {
    const target = cleanString(userId);
    const group = cleanString(chatId);
    if (!target && !group) throw new WecomAppApiError("bad-request", "テキストメッセージの送信には touser または chatid が必要です");
    const results: Record<string, unknown>[] = [];
    for (const chunk of splitUtf8ByBytes(content)) {
      if (!chunk) continue;
      const payload: Record<string, unknown> = target
        ? { touser: target, msgtype: "text", text: { content: chunk }, safe: 0 }
        : { chatid: group, msgtype: "text", text: { content: chunk }, safe: 0 };
      results.push(await this.#send({ payload, signal }));
    }
    return results.at(-1) ?? {};
  }

  /** Uploads bytes as temporary media and sends them as an image/file message. */
  async sendMedia({ userId, chatId, mediaType, bytes, filename, signal }: ApiTarget & {
    mediaType: "image" | "file";
    bytes: Uint8Array;
    filename?: string;
  }): Promise<Record<string, unknown>> {
    const target = cleanString(userId);
    const group = cleanString(chatId);
    if (!target && !group) throw new WecomAppApiError("bad-request", "メディアメッセージの送信には touser または chatid が必要です");
    if (bytes.length === 0) throw new WecomAppApiError("bad-request", "メディアの内容が空のため送信できません");
    const upload = await this.uploadMedia({ type: mediaType, bytes, filename, signal });
    const mediaId = cleanString(upload.media_id);
    if (!mediaId) throw new WecomAppApiError("upload-failed", "メディアアップロードが media_id を返しませんでした。後で再試行してください");
    const payload: Record<string, unknown> = target
      ? { touser: target, msgtype: mediaType, [mediaType]: { media_id: mediaId } }
      : { chatid: group, msgtype: mediaType, [mediaType]: { media_id: mediaId } };
    return this.#send({ payload, signal });
  }

  async uploadMedia({ type = "image", bytes, filename, signal }: {
    type?: "image" | "file";
    bytes: Uint8Array;
    filename?: string;
    signal?: AbortSignal;
  }): Promise<{ media_id: string }> {
    const mediaType = type === "file" ? "file" : "image";
    if (bytes.length === 0) throw new WecomAppApiError("bad-request", "uploadMedia には空でない内容が必要です");
    const token = await this.#tokens.getToken(signal);
    const url = new URL(`${this.apiBaseUrl}/cgi-bin/media/upload`);
    url.searchParams.set("access_token", token);
    url.searchParams.set("type", mediaType);
    const form = new FormData();
    form.append("media", new Blob([new Uint8Array(bytes)]), filename ?? (mediaType === "image" ? "image.png" : "file.bin"));
    const { payload } = await this.#fetchJson(url, { method: "POST", body: form, signal, timeoutMs: 60_000 });
    const errcode = Number(payload.errcode ?? 0);
    if (errcode !== 0) throw this.#apiError(errcode, payload.errmsg);
    const mediaId = cleanString(payload.media_id);
    if (!mediaId) throw new WecomAppApiError("upload-failed", "メディアアップロードが media_id を返しませんでした。後で再試行してください");
    return { media_id: mediaId };
  }

  /** Downloads temporary media (image/voice) bytes by media_id. */
  async downloadMedia({ mediaId, signal }: { mediaId: string; signal?: AbortSignal }): Promise<{
    data: Buffer;
    filename: string | null;
    mime: string | null;
  }> {
    const id = cleanString(mediaId);
    if (!id) throw new WecomAppApiError("bad-request", "メディアのダウンロードには media_id が必要です");
    const token = await this.#tokens.getToken(signal);
    const url = new URL(`${this.apiBaseUrl}/cgi-bin/media/get`);
    url.searchParams.set("access_token", token);
    url.searchParams.set("media_id", id);
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, this.#timeoutMs);
    if (signal) {
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    }
    try {
      const response = await this.#fetchImpl(url, { signal: controller.signal });
      if (!response.ok) {
        throw new WecomAppApiError(
          "download-failed",
          `WeCom メディアのダウンロードに失敗しました（HTTP ${response.status}）`,
          { transient: response.status >= 500 || response.status === 429 },
        );
      }
      const mime = response.headers.get("content-type");
      if (mime && mime.includes("application/json")) {
        const text = await response.text();
        let payload: Record<string, unknown> = {};
        try {
          const parsed: unknown = JSON.parse(text);
          if (isRecord(parsed)) payload = parsed;
        } catch {
          // fall through to generic error
        }
        throw this.#apiError(Number(payload.errcode ?? -1), payload.errmsg);
      }
      const data = Buffer.from(await response.arrayBuffer());
      const disposition = response.headers.get("content-disposition") ?? "";
      const filename = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/iu)?.[1] ?? null;
      return { data, filename, mime: mime && mime !== "application/octet-stream" ? mime : null };
    } catch (error) {
      if (error instanceof WecomAppApiError) throw error;
      throw new WecomAppApiError(
        "network-failed",
        `WeCom メディアのダウンロードに失敗しました：${error instanceof Error ? error.message : String(error)}`,
        { transient: true },
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  /** Credential sanity check: resolves (and caches) a fresh access_token. */
  async health(signal?: AbortSignal): Promise<void> {
    await this.#tokens.getToken(signal);
  }
}
