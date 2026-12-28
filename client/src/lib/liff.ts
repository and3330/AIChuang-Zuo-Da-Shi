// 從 LINE 裡打開網站（https://liff.line.me/…）時，直接用 LINE 身分登入，不出現網頁登入。
// 一般瀏覽器不會載入任何東西。

/** LINE 內建瀏覽器，或 LIFF 網址剛轉進來。 */
export const openedFromLine = () => /\bLine\//i.test(navigator.userAgent) || new URLSearchParams(window.location.search).has("liff.state");

// 每次打開只自動登入一次，使用者自己登出後不會馬上又被登入。
const TRIED = "liffLoginTried";

function loadSdk(): Promise<any> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://static.line-scdn.net/liff/edge/2/sdk.js";
    script.onload = () => resolve((window as any).liff);
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

/** 回傳 true 代表這次剛登入。任何一步失敗都回 false，照平常的登入頁走。 */
export async function liffLogin(): Promise<boolean> {
  try {
    const { liffId } = await (await fetch("/api/auth/providers")).json();
    if (!liffId) return false;
    const liff = await loadSdk();
    await liff.init({ liffId });
    if (!liff.isInClient() || sessionStorage.getItem(TRIED)) return false;
    sessionStorage.setItem(TRIED, "1");
    if ((await fetch("/api/auth/me", { credentials: "include" })).ok) return false;
    const idToken = liff.getIDToken();
    if (!idToken) return false;
    const res = await fetch("/api/auth/line/liff", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
