/** Devin の free model rate limit エラー判定と reset 時間の解釈 (issue #682)。
 * 例: "Reached free model rate limit. Upgrade to Max for higher limits, or switch
 * to a different model. Your limit will reset in 2 minutes (at 12:01 UTC)." */

export function isRateLimitError(detail: string): boolean {
  return /rate[-\s]?limit/i.test(detail);
}

const defaultResetMs = 120_000;
const minResetMs = 1_000;
const maxResetMs = 60 * 60_000;

/** エラー文から reset 待ち時間を解釈する ("reset in 2 minutes" 等)。
 * 解釈不能なら既定 2 分。1 秒〜60 分にクランプ。 */
export function parseRateLimitResetMs(detail: string): number {
  const m = /reset in (\d+(?:\.\d+)?)\s*(second|minute|hour)s?/i.exec(detail);
  if (!m) return defaultResetMs;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'minute').toLowerCase();
  const secs = unit.startsWith('sec') ? n : unit.startsWith('min') ? n * 60 : n * 3600;
  return Math.min(Math.max(Math.round(secs * 1000), minResetMs), maxResetMs);
}

/** free model の待機許容上限: これ以内の reset は待って無料モデルで再試行する。 */
export const freeModelWaitThresholdMs = 120_000;

export type RateLimitRecoveryPlan = "wait-free" | "fallback-then-wait-free";

/** rate limit 復帰ポリシー (ユーザー指定 2026-12-19):
 * 1. reset が 2 分以内 → 待機して無料モデルで再試行
 * 2. 2 分超 → fallback model (例: swe-2-1-low-priority) を試す
 * 3. fallback が無い/使えない (有料枠 0% 等) → reset を何分でも待って無料モデルで再試行 */
export function rateLimitRecoveryPlan(
  detail: string,
  fallbackModels: readonly string[],
  waitThresholdMs: number = freeModelWaitThresholdMs,
): RateLimitRecoveryPlan {
  if (parseRateLimitResetMs(detail) > waitThresholdMs && fallbackModels.length > 0) {
    return "fallback-then-wait-free";
  }
  return "wait-free";
}
