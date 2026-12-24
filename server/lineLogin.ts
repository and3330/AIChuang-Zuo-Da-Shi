// LINE 登入（LINE Login v2.1，OpenID Connect）。和 Google 登入並存。
//   1. /api/auth/line 把瀏覽器轉到 LINE 的授權頁（帶一次性的 state 與 nonce，記在 session）。
//   2. LINE 轉回 /api/auth/line/callback?code=…，伺服器用 code 換 id_token，
//      再把 id_token 交給 LINE 的驗證端點檢查（簽章、對象、期限、nonce 都由 LINE 驗）。
//   3. 用回傳的 LINE 使用者編號（sub）找帳號；沒有就建立新帳號。
//
// 很多長輩的 LINE 沒有綁 Email，或 LINE 頻道還沒申請讀取 Email 的權限。這種情況帳號用
// 「<LINE 編號>@line.invalid」當佔位信箱（.invalid 是保留網域，寄不出去），見 shared/lineAccount.ts。
//
// 環境變數（只寫名稱，值放在 Replit Secrets）：
//   LINE_CHANNEL_ID, LINE_CHANNEL_SECRET   LINE Developers 後台「LINE Login」頻道的 Channel ID／Channel secret
//   LINE_REDIRECT_URI                      選填；預設 https://cmai-marker.com/api/auth/line/callback
//                                          （要和 LINE 後台登記的 Callback URL 一字不差）

export type LineProfile = { lineId: string; name: string; picture?: string; email?: string };

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: URLSearchParams }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const channelId = () => process.env.LINE_CHANNEL_ID || "";
const channelSecret = () => process.env.LINE_CHANNEL_SECRET || "";
export const lineRedirectUri = () => process.env.LINE_REDIRECT_URI || "https://cmai-marker.com/api/auth/line/callback";

export function lineLoginConfigured(): boolean {
  return !!(channelId() && channelSecret());
}

/** LINE 授權頁的網址。 */
export function lineAuthorizeUrl(state: string, nonce: string): string {
  const qs = new URLSearchParams({
    response_type: "code",
    client_id: channelId(),
    redirect_uri: lineRedirectUri(),
    state,
    scope: "profile openid email",
    nonce,
  });
  return `https://access.line.me/oauth2/v2.1/authorize?${qs.toString()}`;
}

const form = { "Content-Type": "application/x-www-form-urlencoded" };

/**
 * 用授權碼換出 LINE 使用者資料。任何一步不對都丟錯（訊息不含權杖或密鑰），呼叫端一律當作登入失敗。
 */
export async function lineProfileFromCode(code: string, nonce: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<LineProfile> {
  if (!lineLoginConfigured()) throw new Error("LINE 登入尚未設定");
  const tokenRes = await fetchImpl("https://api.line.me/oauth2/v2.1/token", {
    method: "POST", headers: form,
    body: new URLSearchParams({
      grant_type: "authorization_code", code, redirect_uri: lineRedirectUri(),
      client_id: channelId(), client_secret: channelSecret(),
    }),
  });
  const token = await tokenRes.json().catch(() => null) as { id_token?: unknown } | null;
  if (!tokenRes.ok || typeof token?.id_token !== "string") throw new Error(`LINE token exchange failed (${tokenRes.status})`);

  // 交給 LINE 驗：簽章、是不是發給本頻道、有沒有過期、nonce 是不是這次登入的。
  const verifyRes = await fetchImpl("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST", headers: form,
    body: new URLSearchParams({ id_token: token.id_token, client_id: channelId(), nonce }),
  });
  const v = await verifyRes.json().catch(() => null) as Record<string, unknown> | null;
  if (!verifyRes.ok || !v) throw new Error(`LINE id_token rejected (${verifyRes.status})`);
  // 驗證端點已經檢查過；這裡再比一次，回應格式改了也不會放行別的頻道或別次登入的權杖。
  if (v.aud !== channelId() || v.nonce !== nonce) throw new Error("LINE id_token is for another login");
  if (typeof v.sub !== "string" || !/^U[0-9a-f]{32}$/.test(v.sub)) throw new Error("LINE id_token has no user id");
  const email = typeof v.email === "string" && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(v.email) ? v.email : undefined;
  return {
    lineId: v.sub,
    name: typeof v.name === "string" ? v.name.trim().slice(0, 40) : "",
    picture: typeof v.picture === "string" && v.picture.startsWith("https://") ? v.picture : undefined,
    email,
  };
}
