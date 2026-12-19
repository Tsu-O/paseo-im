import assert from "node:assert/strict";
import { test } from "node:test";
import { isRateLimitError, parseRateLimitResetMs, rateLimitRecoveryPlan } from "../server/rate-limit.ts";

const devinRateLimit =
  "Reached free model rate limit. Upgrade to Max for higher limits, or switch to a different model. Your limit will reset in 2 minutes (at 12:01 UTC).";

test("isRateLimitError：devin の free model rate limit 文面を検出する", () => {
  assert.equal(isRateLimitError(devinRateLimit), true);
  assert.equal(isRateLimitError("rate-limit exceeded"), true);
  assert.equal(isRateLimitError("ratelimit"), true);
  assert.equal(isRateLimitError("タスクの実行に失敗しました：timeout"), false);
  assert.equal(isRateLimitError(""), false);
});

test("parseRateLimitResetMs：reset 時間を分/秒/時で解釈しクランプする", () => {
  assert.equal(parseRateLimitResetMs(devinRateLimit), 120_000);
  assert.equal(parseRateLimitResetMs("Your limit will reset in 30 seconds"), 30_000);
  assert.equal(parseRateLimitResetMs("reset in 0.5 minutes"), 30_000);
  assert.equal(parseRateLimitResetMs("reset in 1 hours"), 3_600_000);
  // 解釈不能は既定 2 分
  assert.equal(parseRateLimitResetMs("unknown error"), 120_000);
  // 最小クランプ
  assert.equal(parseRateLimitResetMs("reset in 0 seconds"), 1_000);
});

test("rateLimitRecoveryPlan：2分以内は待機、2分超はfallback、fallback無しは待機 (ユーザー指定ポリシー)", () => {
  // 2分以内 (devin の既定文面) → 待って無料モデル
  assert.equal(rateLimitRecoveryPlan(devinRateLimit, ["swe-2-1-low-priority"]), "wait-free");
  assert.equal(rateLimitRecoveryPlan(devinRateLimit, []), "wait-free");
  // 2分超 → fallback model を先に試す
  const longReset = "Reached free model rate limit. Your limit will reset in 10 minutes (at 12:10 UTC).";
  assert.equal(rateLimitRecoveryPlan(longReset, ["swe-2-1-low-priority"]), "fallback-then-wait-free");
  // 2分超でも fallback 未設定なら待機
  assert.equal(rateLimitRecoveryPlan(longReset, []), "wait-free");
  // 閾値は設定可能 (15 分閾値なら 10 分 reset は待機側)
  assert.equal(rateLimitRecoveryPlan(longReset, ["swe-2-1-low-priority"], 15 * 60_000), "wait-free");
});
