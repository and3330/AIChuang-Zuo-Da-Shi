import { tr } from "@/lib/i18n";
import type { Param } from "./shared";

// 把上游的參數說明變成表單欄位，再把表單內容變回請求。純函式，scripts/test-studio-form.ts 有測試。

export type FieldKind = "textarea" | "text" | "select" | "toggle" | "number" | "image" | "images" | "url" | "urls" | "list" | "json";
/** 表單裡的值：數字與 JSON 先存成文字，送出前才轉。 */
export type FormValue = string | boolean | string[];
export type FormState = Record<string, FormValue>;

const LONG = /^(prompt|negative_prompt|text|lyrics|user_prompt|motion_prompt|instruction|instructions|script|input_text|style_prompt)$/i;
const IMAGE = /(^|_)(image|images|img|mask|photo|picture|frame|frames)(_|$)/i;
const MEDIA = /(^|_)(video|videos|audio|audios|music|voice_file|clip)(_|$)/i;
// 要整個字才算，不然 video 裡的 id、model 裡的 mode 會被誤認。
const NOT_MEDIA = /(^|_)(count|num|size|format|type|ratio|resolution|quality|mode|duration|strength|weight|scale|id|ids|voice|generate|enable|prompt)(_|$)/i;
/** 內容安全的開關不放在表單上，用上游預設。 */
const HIDDEN = /moderation|safety/i;
const COMMON = /^(resolution|size|aspect_ratio|ratio|duration|quality|voice|voice_id|generate_audio|sound|n|num_images|output_format|style)$/i;

const isImage = (n: string) => IMAGE.test(n) && !NOT_MEDIA.test(n);
const isMedia = (n: string) => !NOT_MEDIA.test(n) && (MEDIA.test(n) || /(^|_)urls?$/i.test(n));

export function visibleParams(params: Param[]): Param[] {
  return params.filter(p => p.required || !HIDDEN.test(p.name));
}

export function fieldKind(p: Param): FieldKind {
  if (p.type === "array") {
    if (p.items !== undefined && p.items !== "string") return "json";
    if (isImage(p.name)) return "images";
    if (isMedia(p.name)) return "urls";
    return p.items === "string" ? "list" : "json";
  }
  if (p.type === "object") return "json";
  if (p.enum?.length) return "select";
  if (p.type === "boolean") return "toggle";
  if (p.type === "integer" || p.type === "number") return "number";
  if (isImage(p.name)) return "image";
  if (isMedia(p.name)) return "url";
  return LONG.test(p.name) ? "textarea" : "text";
}

/** 先出現的欄位：必填、提示詞、常用設定；其他收在「更多設定」。 */
export function isMain(p: Param): boolean {
  const kind = fieldKind(p);
  return p.required || kind === "image" || kind === "images" || /^(prompt|text|lyrics)$/i.test(p.name) || COMMON.test(p.name);
}

const LABEL: Record<string, string> = {
  prompt: tr("提示詞"), negative_prompt: tr("不要出現的內容"), text: tr("文字內容"), lyrics: tr("歌詞"), image: tr("圖片"), images: tr("圖片"), image_url: tr("圖片"),
  reference_images: tr("參考圖"), end_image: tr("結尾圖片"), last_image: tr("結尾圖片"), mask: tr("遮罩圖"), video: tr("影片"), audio: tr("聲音"),
  reference_videos: tr("參考影片"), reference_audios: tr("參考聲音"), aspect_ratio: tr("畫面比例"), ratio: tr("畫面比例"), size: tr("尺寸"), resolution: tr("解析度"),
  duration: tr("秒數"), quality: tr("畫質"), num_images: tr("張數"), n: tr("張數"), voice: tr("聲音角色"), voice_id: tr("聲音角色"), speed: tr("速度"), style: tr("風格"),
  output_format: tr("檔案格式"), seed: tr("隨機種子"), generate_audio: tr("產生聲音"), sound: tr("產生聲音"),
};
/** 常見參數的中文名稱；沒有就回 null，畫面只顯示原名。 */
export const paramLabel = (name: string): string | null => LABEL[name] ?? null;
const shown = (name: string) => LABEL[name] ?? name;

/** 表單順序：提示詞 → 素材 → 其他必填 → 其他。 */
export function formOrder(params: Param[]): Param[] {
  const rank = (p: Param) => {
    const kind = fieldKind(p);
    return /^(prompt|text|lyrics|user_prompt)$/i.test(p.name) ? 0 : ["image", "images", "url", "urls"].includes(kind) ? 1 : p.required ? 2 : 3;
  };
  return params.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(x => x.p);
}

export function initialForm(params: Param[]): FormState {
  const form: FormState = {};
  for (const p of visibleParams(params)) {
    const kind = fieldKind(p);
    if (kind === "images" || kind === "urls") form[p.name] = [];
    else if (kind === "toggle") form[p.name] = p.default === true;
    else if (kind === "select") form[p.name] = p.default !== undefined && p.default !== null ? String(p.default) : p.required ? String(p.enum![0]) : "";
    else if (kind === "number") form[p.name] = typeof p.default === "number" ? String(p.default) : "";
    // 上游放的範例提示詞、範例素材不預填，免得使用者沒看就送出去。
    else form[p.name] = kind === "text" && typeof p.default === "string" ? p.default : "";
  }
  return form;
}

/** 表單 → 請求內容。missing＝還沒填的必填欄位；problem＝填錯的地方。 */
export function buildInput(params: Param[], form: FormState): { input: Record<string, unknown>; missing: string[]; problem: string | null } {
  const input: Record<string, unknown> = {};
  const missing: string[] = [];
  let problem: string | null = null;
  const fail = (m: string) => { problem = problem ?? m; };
  for (const p of visibleParams(params)) {
    const kind = fieldKind(p);
    const raw = form[p.name];
    if (kind === "toggle") {
      // 和預設一樣就不送，沒有預設的「關」也不送。
      if (p.required || raw !== (p.default === true)) input[p.name] = raw === true;
      continue;
    }
    const list = Array.isArray(raw) ? raw.map(s => s.trim()).filter(Boolean) : null;
    const text = typeof raw === "string" ? raw.trim() : "";
    if (list ? list.length === 0 : text === "") { if (p.required) missing.push(shown(p.name)); continue; }
    const urls = list ?? (kind === "image" || kind === "url" ? [text] : []);
    if (urls.some(u => !/^https:\/\/\S+$/i.test(u))) { fail(tr("「{0}」要填 https 開頭的網址。", { 0: shown(p.name) })); continue; }
    if (list) input[p.name] = list;
    else if (kind === "number") {
      const n = Number(text);
      if (!Number.isFinite(n) || (p.type === "integer" && !Number.isInteger(n))) fail(tr("「{0}」要填數字。", { 0: shown(p.name) }));
      else if (p.minimum !== undefined && n < p.minimum) fail(tr("「{0}」最小是 {1}。", { 0: shown(p.name), 1: p.minimum }));
      else if (p.maximum !== undefined && n > p.maximum) fail(tr("「{0}」最大是 {1}。", { 0: shown(p.name), 1: p.maximum }));
      else input[p.name] = n;
    } else if (kind === "select") input[p.name] = p.enum!.find(e => String(e) === text) ?? text;
    else if (kind === "list") input[p.name] = text.split("\n").map(s => s.trim()).filter(Boolean);
    else if (kind === "json") {
      try { input[p.name] = JSON.parse(text); } catch { fail(tr("「{0}」不是正確的 JSON。", { 0: shown(p.name) })); }
    } else input[p.name] = text;
  }
  return { input, missing, problem };
}
