// LINE 登入（LINE Login v2.1，OpenID Connect）。和 Google 登入並存。
//   1. /api/auth/line 把瀏覽器轉到 LINE 的授權頁（帶一次性的 state 與 nonce，記在 session）。
//   2. LINE 轉回 /api/auth/line/callback?code=…，伺服器用 code 換 id_token，
//      再把 id_token 交給 LINE 的驗證端點檢查（簽章、對象、期限、nonce 都由 LINE 驗）。
//   3. 用回傳的 LINE 使用者編號（sub）找帳號；沒有就建立新帳號。
//
// 很多長輩的 LINE 沒有綁 Email，或 LINE 頻道還沒申請讀取 Email 的權限。這種情況帳號用
// 「<LINE 編號>@line.invalid」當佔位信箱（.invalid 是保留網域，寄不出去），見 shared/lineAccount.ts。
//
// 手機要直接打開 LINE App，登入鈕必須是使用者親手點的真連結（登入頁先向 /api/auth/line/url 拿授權網址）；
// iPhone 上用 JavaScript 跳轉只會停在網頁登入。
//
// 環境變數（只寫名稱，值放在 Replit Secrets）：
//   LINE_CHANNEL_ID, LINE_CHANNEL_SECRET   LINE Developers 後台「LINE Login」頻道的 Channel ID／Channel secret
//   LINE_REDIRECT_URI                      選填；預設 https://cmai-marker.com/api/auth/line/callback
//                                          （要和 LINE 後台登記的 Callback URL 一字不差）

import { randomBytes } from "crypto";

export type LineProfile = { lineId: string; name: string; picture?: string; email?: string };

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: URLSearchParams }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const channelId = () => process.env.LINE_CHANNEL_ID || "";
const channelSecret = () => process.env.LINE_CHANNEL_SECRET || "";
export const lineRedirectUri = () => process.env.LINE_REDIRECT_URI || "https://cmai-marker.com/api/auth/line/callback";

export function lineLoginConfigured(): boolean {
  return !!(channelId() && channelSecret());
}

/**
 * LIFF app 的編號（公開值）。從 LINE 裡打開 https://liff.line.me/<編號> 會直接用 LINE 身分登入。
 * LINE_LIFF_ID 選填。編號開頭就是所屬的頻道，和目前的頻道對不上就不啟用。
 */
export function lineLiffId(): string {
  const id = process.env.LINE_LIFF_ID || "2013390605-nnIsB9jH";
  return lineLoginConfigured() && id.startsWith(`${channelId()}-`) ? id : "";
}

export type LineLoginState = { state: string; nonce: string };

// 重試的 state 有固定開頭，這樣就算瀏覽器不收 cookie，也看得出已經重試過，不會一直繞圈。
const RETRY_PREFIX = "retry-";

export function newLineLoginState(retry = false): LineLoginState {
  return { state: (retry ? RETRY_PREFIX : "") + randomBytes(32).toString("hex"), nonce: randomBytes(16).toString("hex") };
}

/**
 * LINE 轉回來之後要怎麼處理。
 * retry：有授權碼但 state 對不上，通常是 LINE App 登入後開到另一個瀏覽器；
 * 依 LINE 官方建議，改用不開 App 的網頁登入重來一次（只重試一次，原本的授權碼一律不用）。
 */
export function lineCallbackAction(code: unknown, state: unknown, saved: LineLoginState | undefined): "ok" | "retry" | "fail" {
  if (typeof code !== "string" || !code || code.length > 2000 || typeof state !== "string" || !state) return "fail";
  if (saved && state === saved.state) return "ok";
  return state.startsWith(RETRY_PREFIX) ? "fail" : "retry";
}

/** LINE 授權頁的網址。webOnly：不開 LINE App，直接用網頁登入。 */
export function lineAuthorizeUrl(state: string, nonce: string, webOnly = false): string {
  const qs = new URLSearchParams({
    response_type: "code",
    client_id: channelId(),
    redirect_uri: lineRedirectUri(),
    state,
    scope: "profile openid email",
    nonce,
  });
  if (webOnly) qs.set("disable_auto_login", "true");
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

  return verifyIdToken(token.id_token, nonce, fetchImpl);
}

/** LIFF 給的 id_token（沒有 nonce）。一樣交給 LINE 驗，只接受發給本頻道的。 */
export async function lineProfileFromIdToken(idToken: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<LineProfile> {
  if (!lineLoginConfigured()) throw new Error("LINE 登入尚未設定");
  if (!idToken || idToken.length > 4000) throw new Error("LINE id_token is missing or too long");
  return verifyIdToken(idToken, undefined, fetchImpl);
}

async function verifyIdToken(idToken: string, nonce: string | undefined, fetchImpl: FetchLike): Promise<LineProfile> {
  // 交給 LINE 驗：簽章、是不是發給本頻道、有沒有過期、nonce 是不是這次登入的。
  const verifyRes = await fetchImpl("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST", headers: form,
    body: new URLSearchParams({ id_token: idToken, client_id: channelId(), ...(nonce ? { nonce } : {}) }),
  });
  const v = await verifyRes.json().catch(() => null) as Record<string, unknown> | null;
  if (!verifyRes.ok || !v) throw new Error(`LINE id_token rejected (${verifyRes.status})`);
  // 驗證端點已經檢查過；這裡再比一次，回應格式改了也不會放行別的頻道或別次登入的權杖。
  if (v.aud !== channelId() || (nonce !== undefined && v.nonce !== nonce)) throw new Error("LINE id_token is for another login");
  if (typeof v.sub !== "string" || !/^U[0-9a-f]{32}$/.test(v.sub)) throw new Error("LINE id_token has no user id");
  const email = typeof v.email === "string" && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(v.email) ? v.email : undefined;
  return {
    lineId: v.sub,
    name: typeof v.name === "string" ? v.name.trim().slice(0, 40) : "",
    picture: typeof v.picture === "string" && v.picture.startsWith("https://") ? v.picture : undefined,
    email,
  };
}
