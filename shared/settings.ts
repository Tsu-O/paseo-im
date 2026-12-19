/** Global plugin settings document, persisted by the Paseo host. */
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const imSettings = defineSettings({
  id: "global",
  scope: "host",
  version: 1,
  schema: z
    .object({
      imageMaxDownloadMb: z.number().min(1).max(200).default(30),
      imageMaxSingleMb: z.number().min(1).max(20).default(5),
      imageMaxTotalMb: z.number().min(1).max(100).default(20),
      imageMaxCount: z.number().int().min(1).max(20).default(20),
      busyMode: z.enum(["queue", "steer"]).default("queue"),
      attachmentTtlHours: z.number().min(-1).max(8760).default(168),
      deferTimeoutMinutes: z.number().int().min(5).max(720).default(30),
      /** Rate-limit 検出時に試す fallback model の順序 (同 provider、空 = 使わない)。
       * botThread agent を別モデルで作り直して再送する。 */
      rateLimitFallbackModels: z.array(z.string()).default([]),
      /** fallback model が無い/全滅したとき、reset 時間だけ待って同じ agent に
       * 再送する (無料モデルの rate limit は数分で解除されるため)。 */
      rateLimitRetryAfterReset: z.boolean().default(true),
      /** reset がこの分数以内なら待機して無料モデルで再試行 (超えたら fallback)。 */
      rateLimitWaitThresholdMinutes: z.number().int().min(0).max(120).default(2),
      /** reset 待ちリトライの最大回数。 */
      rateLimitMaxResetAttempts: z.number().int().min(1).max(10).default(3),
    })
    .strict(),
});

export type ImSettings = z.output<(typeof imSettings)["schema"]>;
