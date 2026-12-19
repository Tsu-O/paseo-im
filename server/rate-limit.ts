/** Devin の free model rate limit エラー判定と reset 時間の解釈 (issue #682)。
 * 例: "Reached free model rate limit. Upgrade to Max for higher limits, or switch
 * to a different model. Your limit will reset in 2 minutes (at 12:01 UTC)." */

export function isRateLimitError(detail: string): boolean {
  return /rate[-\s]?limit/i.test(detail);
}

const defaultResetMs = 120_000;
const minResetMs = 1_000;
const maxResetMs = 300_000;

/** エラー文から reset 待ち時間を解釈する ("reset in 2 minutes" 等)。
 * 解釈不能なら既定 2 分。1 秒〜5 分にクランプ。 */
export function parseRateLimitResetMs(detail: string): number {
  const m = /reset in (\d+(?:\.\d+)?)\s*(second|minute|hour)s?/i.exec(detail);
  if (!m) return defaultResetMs;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'minute').toLowerCase();
  const secs = unit.startsWith('sec') ? n : unit.startsWith('min') ? n * 60 : n * 3600;
  return Math.min(Math.max(Math.round(secs * 1000), minResetMs), maxResetMs);
}
