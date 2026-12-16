/** Matrix channel definition: credential configure/splitting plus the adapter
 * factory. Protocol facts ported from xmanrui/dsh-im (MIT). */
import { CHANNEL_SPECS } from "../../../shared/channels.ts";
import { UserFacingError } from "../../../shared/errors.ts";
import type { AdapterContext, ChannelAdapter, ChannelDefinition } from "../types.ts";
import { defaultConfigure, requireFields } from "../configure.ts";
import { MatrixAdapter } from "./adapter.ts";
import { defaultDeps, homeserverUrl, isMatrixUserId, type MatrixConnection, type MatrixDeps } from "./api.ts";

export type { MatrixConnection };
export { defaultDeps, MatrixApiError } from "./api.ts";
export type { MatrixDeps };

export function createAdapter(ctx: AdapterContext<MatrixConnection>, deps?: MatrixDeps): ChannelAdapter {
  return new MatrixAdapter(ctx, deps);
}

export const definition: ChannelDefinition<MatrixConnection> = {
  channel: "matrix",
  create: createAdapter,
  configure(fields) {
    requireFields(CHANNEL_SPECS.matrix.fields, fields);
    const homeserver = homeserverUrl(fields.homeserver ?? "");
    if (!homeserver) {
      throw new UserFacingError("Homeserver アドレスが無効です。https://matrix.example.org のようなアドレスを入力してください。");
    }
    const userId = (fields.userId ?? "").trim();
    if (!isMatrixUserId(userId)) {
      throw new UserFacingError("ユーザー ID は @bot:example.org の形式である必要があります。確認して入力し直してください。");
    }
    const { config, secrets } = defaultConfigure("matrix", fields);
    if (!secrets.accessToken && !secrets.password) {
      throw new UserFacingError("Access Token またはパスワードの少なくとも一方を入力してください（どちらか一方）。");
    }
    return {
      config: { ...config, homeserver, userId, authMode: secrets.accessToken ? "token" : "password" },
      secrets,
    };
  },
};
