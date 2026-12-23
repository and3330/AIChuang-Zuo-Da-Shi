import { useCallback, useState } from "react";

// 存在這台裝置上的小狀態（老闆 2026-12-23：頁面不小心跳掉，回來要接得上）。
//   草稿：打到一半的字。  進行中的工作：生成任務的編號——伺服器本來就會繼續做，
//   這裡只是記住編號，回到頁面時接著問進度、把結果顯示出來。
// 存不了（無痕模式、空間滿）就當作沒有這個功能，不影響使用。
const PREFIX = "aichuang:";

export function readStored(key: string): string {
  try { return window.localStorage.getItem(PREFIX + key) ?? ""; } catch { return ""; }
}

export function writeStored(key: string, value: string): void {
  try {
    if (value) window.localStorage.setItem(PREFIX + key, value);
    else window.localStorage.removeItem(PREFIX + key);
  } catch { /* 存不了就算了 */ }
}

/** 跟 useState<string> 一樣用，值會留在這台裝置上；空字串等於清掉。 */
export function useStoredString(key: string, initial: string | (() => string) = ""): [string, (v: string) => void] {
  const [value, setValue] = useState<string>(() => readStored(key) || (typeof initial === "function" ? initial() : initial));
  const set = useCallback((v: string) => { setValue(v); writeStored(key, v); }, [key]);
  return [value, set];
}
