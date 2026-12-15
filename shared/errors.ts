/** Errors whose message may be shown verbatim to users in UI and on IM. */
export class UserFacingError extends Error {}

export function userMessage(error: unknown): string {
  if (error instanceof UserFacingError) return error.message;
  return "タスクは Paseo での処理が必要です。Paseo を開いて詳細を確認してください。";
}
