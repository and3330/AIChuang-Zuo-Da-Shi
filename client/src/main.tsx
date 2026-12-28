import { createRoot } from "react-dom/client";
import { loadLanguage } from "./lib/i18n";
import "./index.css";
import { watchTextZoom } from "./lib/textZoom";
import { liffLogin, openedFromLine } from "./lib/liff";

watchTextZoom();

// 在 LINE 裡打開時先登入再畫畫面；最多等 6 秒，晚一點才登入成功就重新整理。
let rendered = false;
const lineSignIn = openedFromLine()
  ? Promise.race([
      liffLogin().then(signedIn => { if (signedIn && rendered) window.location.reload(); }),
      new Promise<void>(resolve => setTimeout(resolve, 6000)),
    ])
  : Promise.resolve();

// The interface language is downloaded first; only then are the app's modules loaded, because many of
// them translate their text once, when they are first imported.
loadLanguage().finally(async () => {
  await import("./lib/i18n-shared");
  const [{ default: App }, { default: AppErrorBoundary }] = await Promise.all([
    import("./App"),
    import("./components/AppErrorBoundary"),
  ]);
  await lineSignIn;
  rendered = true;
  createRoot(document.getElementById("root")!).render(
    <AppErrorBoundary><App /></AppErrorBoundary>,
  );
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

if (window.matchMedia('(display-mode: standalone)').matches || (window.navigator as any).standalone) {
  document.body.classList.add('pwa-standalone');
}
