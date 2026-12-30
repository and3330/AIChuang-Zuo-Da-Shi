// 存圖片：依裝置決定走哪條路。
import assert from "node:assert/strict";
import { savePlan, isInAppBrowser } from "../client/src/lib/saveImage";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const IPHONE_LINE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.9.0";
const IPAD_DESKTOP_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const ANDROID_LINE = "Mozilla/5.0 (Linux; Android 14; SM-A546E; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 Line/14.9.0/IAB";
const ANDROID_FB = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/470.0.0.0;]";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

assert.equal(savePlan(IPHONE, 5), "share");
assert.equal(savePlan(IPHONE_LINE, 5), "share");          // 失敗時程式會改開長按畫面
assert.equal(savePlan(IPAD_DESKTOP_UA, 5), "share");       // iPad 偽裝成 Mac
assert.equal(savePlan(IPAD_DESKTOP_UA, 0), "desktop");     // 真的 Mac
assert.equal(savePlan(ANDROID, 5), "download");
assert.equal(savePlan(ANDROID_LINE, 5), "sheet");
assert.equal(savePlan(ANDROID_FB, 5), "sheet");
assert.equal(savePlan(WINDOWS, 0), "desktop");
assert.equal(isInAppBrowser(IPHONE_LINE), true);
assert.equal(isInAppBrowser(ANDROID), false);
console.log("test-save-image: all good");
