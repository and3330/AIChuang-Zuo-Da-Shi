// LINE 登入：授權網址、用授權碼換使用者資料的各種情況（不會真的連到 LINE）、佔位信箱。
//   npx tsx scripts/test-line-login.ts
import assert from "node:assert/strict";

process.env.LINE_CHANNEL_ID = "1234567890";
process.env.LINE_CHANNEL_SECRET = "test-channel-secret-not-real";
delete process.env.LINE_REDIRECT_URI;

const { lineLoginConfigured, lineAuthorizeUrl, lineCallbackAction, newLineLoginState, lineProfileFromCode, lineProfileFromIdToken, lineLiffId, lineRedirectUri } = await import("../server/lineLogin");
const { linePlaceholderEmail, realEmail } = await import("../shared/lineAccount");

assert.equal(lineLoginConfigured(), true);
assert.equal(lineRedirectUri(), "https://cmai-marker.com/api/auth/line/callback");

// 授權網址：帶 state、nonce、openid 範圍；不帶密鑰。
const url = new URL(lineAuthorizeUrl("state-abc", "nonce-xyz"));
assert.equal(url.origin + url.pathname, "https://access.line.me/oauth2/v2.1/authorize");
assert.equal(url.searchParams.get("response_type"), "code");
assert.equal(url.searchParams.get("client_id"), "1234567890");
assert.equal(url.searchParams.get("redirect_uri"), "https://cmai-marker.com/api/auth/line/callback");
assert.equal(url.searchParams.get("state"), "state-abc");
assert.equal(url.searchParams.get("nonce"), "nonce-xyz");
assert.equal(url.searchParams.get("scope"), "profile openid email");
assert.ok(!url.href.includes("test-channel-secret"));

// 平常不關掉自動開 App；重試時才改用網頁登入。
assert.equal(url.searchParams.get("disable_auto_login"), null);
assert.equal(new URL(lineAuthorizeUrl("s", "n", true)).searchParams.get("disable_auto_login"), "true");

// 轉回來的處理：對得上才放行，對不上只重試一次。
{
  const a = newLineLoginState(), b = newLineLoginState(), r = newLineLoginState(true);
  assert.notEqual(a.state, b.state);
  assert.equal(lineCallbackAction("c", a.state, a), "ok");
  assert.equal(lineCallbackAction("c", r.state, r), "ok");
  assert.equal(lineCallbackAction("c", a.state, undefined), "retry"); // 開到另一個瀏覽器
  assert.equal(lineCallbackAction("c", a.state, b), "retry");
  assert.equal(lineCallbackAction("c", r.state, undefined), "fail");  // 重試過了，不再繞圈
  assert.equal(lineCallbackAction("c", r.state, a), "fail");
  assert.equal(lineCallbackAction(undefined, a.state, a), "fail");    // 使用者按取消
  assert.equal(lineCallbackAction("", a.state, a), "fail");
  assert.equal(lineCallbackAction("x".repeat(2001), a.state, a), "fail");
  assert.equal(lineCallbackAction("c", undefined, a), "fail");
  assert.equal(lineCallbackAction(["c"], a.state, a), "fail");
}

const SUB = "U" + "0123456789abcdef".repeat(2);
type Call = { url: string; body: URLSearchParams };
function fakeLine(verify: Record<string, unknown> | null, o: { tokenOk?: boolean; verifyOk?: boolean; idToken?: unknown } = {}) {
  const calls: Call[] = [];
  const impl = async (u: string, init: { body: URLSearchParams }) => {
    calls.push({ url: u, body: init.body });
    if (u.endsWith("/token")) return { ok: o.tokenOk ?? true, status: o.tokenOk === false ? 400 : 200, json: async () => ({ id_token: "idToken" in o ? o.idToken : "id.token.value", access_token: "at" }) };
    return { ok: o.verifyOk ?? true, status: o.verifyOk === false ? 400 : 200, json: async () => verify };
  };
  return { calls, impl: impl as any };
}
const good = { iss: "https://access.line.me", sub: SUB, aud: "1234567890", nonce: "n1", name: "  王阿姨  ", picture: "https://profile.line-scdn.net/abc", email: "Auntie@Example.com" };

// 正常：換到資料；兩次呼叫的內容正確。
{
  const f = fakeLine(good);
  const p = await lineProfileFromCode("code-1", "n1", f.impl);
  assert.deepEqual(p, { lineId: SUB, name: "王阿姨", picture: "https://profile.line-scdn.net/abc", email: "Auntie@Example.com" });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].url, "https://api.line.me/oauth2/v2.1/token");
  assert.equal(f.calls[0].body.get("grant_type"), "authorization_code");
  assert.equal(f.calls[0].body.get("code"), "code-1");
  assert.equal(f.calls[0].body.get("redirect_uri"), "https://cmai-marker.com/api/auth/line/callback");
  assert.equal(f.calls[1].url, "https://api.line.me/oauth2/v2.1/verify");
  assert.equal(f.calls[1].body.get("id_token"), "id.token.value");
  assert.equal(f.calls[1].body.get("client_id"), "1234567890");
  assert.equal(f.calls[1].body.get("nonce"), "n1");
  assert.equal(f.calls[1].body.get("client_secret"), null);
}
// 沒有 Email、沒有名字、大頭貼不是 https：照樣能登入，欄位留空。
{
  const p = await lineProfileFromCode("c", "n1", fakeLine({ sub: SUB, aud: "1234567890", nonce: "n1", picture: "http://x/y", email: "not-an-email" }).impl);
  assert.deepEqual(p, { lineId: SUB, name: "", picture: undefined, email: undefined });
}
// 各種不該放行的情況。
const fails = async (f: ReturnType<typeof fakeLine>, nonce = "n1") => {
  await assert.rejects(lineProfileFromCode("c", nonce, f.impl));
  return f;
};
await fails(fakeLine(good, { tokenOk: false }));                       // 授權碼換不到權杖
assert.equal((await fails(fakeLine(good, { idToken: undefined }))).calls.length, 1); // 沒有 id_token 就不往下驗
await fails(fakeLine({ error: "invalid_request" }, { verifyOk: false })); // LINE 說權杖無效
await fails(fakeLine(null));
await fails(fakeLine({ ...good, aud: "9999999999" }));                 // 別的頻道的權杖
await fails(fakeLine({ ...good, nonce: "other" }));                    // 別次登入的權杖
await fails(fakeLine(good), "n2");
await fails(fakeLine({ ...good, sub: "not-a-line-id" }));
await fails(fakeLine({ ...good, sub: undefined }));
// 錯誤訊息不帶密鑰或權杖。
await lineProfileFromCode("c", "n1", fakeLine(good, { tokenOk: false }).impl).catch(e => {
  assert.ok(!String(e.message).includes("test-channel-secret") && !String(e.message).includes("id.token.value"));
});

// LIFF：只打驗證端點，不帶 nonce；別的頻道的權杖、空字串都不收。
{
  const f = fakeLine(good);
  assert.equal((await lineProfileFromIdToken("liff.id.token", f.impl)).lineId, SUB);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "https://api.line.me/oauth2/v2.1/verify");
  assert.equal(f.calls[0].body.get("id_token"), "liff.id.token");
  assert.equal(f.calls[0].body.get("client_id"), "1234567890");
  assert.equal(f.calls[0].body.has("nonce"), false);
  await assert.rejects(lineProfileFromIdToken("t", fakeLine({ ...good, aud: "9999999999" }).impl));
  await assert.rejects(lineProfileFromIdToken("t", fakeLine(good, { verifyOk: false }).impl));
  await assert.rejects(lineProfileFromIdToken("", fakeLine(good).impl));
  // LIFF 編號要屬於目前的頻道才啟用。
  assert.equal(lineLiffId(), "");
  process.env.LINE_LIFF_ID = "1234567890-abc";
  assert.equal(lineLiffId(), "1234567890-abc");
}

// 佔位信箱。
assert.equal(linePlaceholderEmail(SUB), `${SUB.toLowerCase()}@line.invalid`);
assert.equal(realEmail(linePlaceholderEmail(SUB)), null);
assert.equal(realEmail("X@LINE.INVALID"), null);
assert.equal(realEmail("a@example.com"), "a@example.com");
assert.equal(realEmail(""), null);
assert.equal(realEmail(null), null);

// 沒設定就不啟用。
delete process.env.LINE_CHANNEL_SECRET;
assert.equal(lineLoginConfigured(), false);
await assert.rejects(lineProfileFromCode("c", "n1", fakeLine(good).impl));

console.log("LINE login: authorize URL, code exchange checks and placeholder e-mail passed.");
