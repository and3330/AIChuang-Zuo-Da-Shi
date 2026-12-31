/**
 * AI+ 對話直接用模型市集（開發者 STUDIO）裡的模型（老闆 2026-12-30）。
 *
 * AI 只給：模型代號、提示詞、比例、秒數、要不要用目前那張圖。這裡依每個模型自己的參數規格組出請求，
 * 走中轉站（server/modelRelay.ts）同一套報價、上限、扣款、退款，不另外連別的服務。
 *
 * 價格：帳號開通了開發者 STUDIO，就和開發者專區同價；沒開通，用網站標準價（成本約 2 倍、進位到整數積分）。
 * 組不出請求、報不出價的模型不會給卡片，對話那邊會退回內建模型。
 */

import type { RelayJob } from "@shared/schema";
import { RelayError, type RelayParam, type RelayService } from "./modelRelay";

/** 3d＝做出來的是 3D 模型檔（可旋轉預覽、可下載），2026-12-31 加入。 */
export type ChatModelKind = "image" | "video" | "3d";
/** AI 給的選擇。 */
export type ChatModelPick = { model: string; prompt: string; ratio: string; seconds: number; useImage: boolean };
/** 給 AI 看的一筆模型。image＝這個模型要不要圖。 */
export type ChatMenuModel = { id: string; name: string; kind: ChatModelKind; image: "no" | "optional" | "required"; from: number | null; unit: string | null };

type BrowseModel = { id: string; name: string; type: string | null; vendor: string; features: string[]; hot?: boolean; from_price?: { credits: number } | null; price_unit?: string | null };

const MENU_MAX = 40;
const MENU_NAMED_MAX = 12;
const MENU_HOT_EACH = 14;
const MENU_3D = 4;
/** 同一家、同一類（圖片或影片）最多放幾個系列，清單才不會被一家佔滿。使用者指名的不受限。 */
const MENU_SERIES_PER_VENDOR = 2;
/** 這些要兩張圖、要影片或別的素材，對話裡給不了（2026-12-30 用真實目錄掃過）。 */
const MENU_SKIP = /upscal|start-end|first-last|keyframe|extend|motion-control|animate|reference-to|edit-video|\/studio\/|infinite|sequential/i;

/** 使用者常用的中文叫法 → 目錄裡找得到的字。 */
const ALIASES: [RegExp, string][] = [
  [/可靈|可灵/, "kling"], [/即夢|即梦/, "seedance"], [/豆包/, "seedream"], [/海螺/, "hailuo"], [/萬相|万相|通義|通义/, "wan"],
  [/谷歌/, "google"], [/香蕉/, "banana"], [/馬斯克|马斯克/, "grok"], [/騰訊|腾讯|混元/, "hunyuan"], [/生數|生数/, "vidu"],
  // 3D 模型的代號裡都有 to-3d（text-to-3d、image-to-3d）。
  [/3d|３Ｄ|立體|立体|建模|公仔|模型檔|模型档/i, "to-3d"],
];

/** 使用者說的話裡，可能是模型或廠牌名稱的字。 */
export function modelWords(said: string): string[] {
  const words = new Set<string>();
  for (const w of said.toLowerCase().match(/[a-z][a-z0-9.]{2,}/g) ?? []) words.add(w.replace(/\.+$/, ""));
  for (const [re, w] of ALIASES) if (re.test(said)) words.add(w);
  return Array.from(words).filter(w => w.length >= 3).slice(0, 8);
}

/** 目錄 → 給 AI 的清單：使用者提到的排最前面，再來是熱門的圖片與影片模型，最多 40 個。 */
export function chatModelMenu(models: BrowseModel[], said: string, max = MENU_MAX): ChatMenuModel[] {
  const usable: (ChatMenuModel & { hot: boolean; hay: string })[] = [];
  for (const m of models) {
    if ((m.type !== "image" && m.type !== "video" && m.type !== "3d") || MENU_SKIP.test(m.id)) continue;
    const text = m.features.includes(m.type === "image" ? "t2i" : m.type === "video" ? "t2v" : "t3d");
    const img = m.features.includes(m.type === "image" ? "i2i" : m.type === "video" ? "i2v" : "i3d");
    if (!text && !img) continue;
    usable.push({
      id: m.id, name: m.name.slice(0, 60), kind: m.type, image: text && img ? "optional" : img ? "required" : "no",
      from: m.from_price?.credits ?? null, unit: m.price_unit ?? null, hot: !!m.hot, hay: `${m.id} ${m.name} ${m.vendor}`.toLowerCase(),
    });
  }
  const words = modelWords(said);
  const picked = new Map<string, ChatMenuModel>();
  // 一個系列（例如 bytedance/seedream-v5.0-pro）只放一個「不用圖」的和一個「用圖」的。
  const slots = new Map<string, Set<string>>();
  const perVendor = new Map<string, Set<string>>();
  const add = (list: typeof usable, limit: number, named = false) => {
    let n = 0;
    for (const m of list) {
      if (picked.size >= max || n >= limit) return;
      if (picked.has(m.id)) continue;
      // 同一個系列常常同時有圖片版和影片版，分開算。
      const series = `${m.id.split("/").slice(0, 2).join("/")}|${m.kind}`;
      const taken = slots.get(series) ?? new Set<string>();
      const want = m.image === "optional" ? ["text", "image"] : [m.image === "required" ? "image" : "text"];
      if (want.every(s => taken.has(s))) continue;
      const vendor = `${m.id.split("/")[0]}|${m.kind}`;
      const seen = perVendor.get(vendor) ?? new Set<string>();
      if (!named && !seen.has(series) && seen.size >= MENU_SERIES_PER_VENDOR) continue;
      want.forEach(s => taken.add(s));
      slots.set(series, taken);
      perVendor.set(vendor, seen.add(series));
      const { hot: _hot, hay: _hay, ...rest } = m;
      picked.set(m.id, rest);
      n += 1;
    }
  };
  if (words.length) add(usable.filter(m => words.some(w => m.hay.includes(w))), MENU_NAMED_MAX, true);
  add(usable.filter(m => m.hot && m.kind === "image"), MENU_HOT_EACH);
  add(usable.filter(m => m.hot && m.kind === "video"), MENU_HOT_EACH);
  // 3D 模型不多，固定留幾個位置，使用者說「做 3D」時才有得選。
  add(usable.filter(m => m.kind === "3d"), MENU_3D);
  add(usable, max);
  return Array.from(picked.values());
}

/** 清單的一行：代號｜名稱｜類型｜要不要圖｜參考價。 */
export function chatModelLine(m: ChatMenuModel): string {
  const image = m.image === "required" ? "一定要有圖" : m.image === "optional" ? "可用圖" : "不用圖";
  return `  - ${m.id}｜${m.name}｜${m.kind === "image" ? "圖片" : m.kind === "video" ? "影片" : "3D 模型"}｜${image}｜${m.from ? `約 ${m.from} 積分起${m.unit ? `（每 ${m.unit}）` : ""}` : "價格看卡片"}`;
}

const PROMPT = /^(prompt|text)$/i;
const IMAGE = /(^|_)(image|images|img|photo|picture|frame|frames)(_|$)/i;
// 這些雖然名字裡有 image，但不是「要用的那張圖」。
const NOT_IMAGE = /(^|_)(count|num|size|format|type|ratio|resolution|quality|mode|strength|weight|scale|id|ids|prompt|mask|end|last|tail|enable|generate)(_|$)/i;
const MAIN_IMAGE = /^(image|image_url|images|image_urls|input_image|input_images|first_frame|first_frame_image|first_frame_url|start_image)$/i;
const MEDIA = /(^|_)(video|videos|audio|audios|music|clip|url|urls)(_|$)/i;

const isImageParam = (p: RelayParam) => (p.type === "string" || p.type === "array") && IMAGE.test(p.name) && !NOT_IMAGE.test(p.name);

/** "1024*1024"、"1280x720"、"16:9" → 寬高；看不懂回 null。 */
function dims(v: unknown): [number, number] | null {
  const m = /^\s*(\d{1,5})\s*[x*×:]\s*(\d{1,5})\s*$/i.exec(String(v));
  return m && Number(m[1]) > 0 && Number(m[2]) > 0 ? [Number(m[1]), Number(m[2])] : null;
}

/**
 * 依模型的參數規格，把 AI 的選擇組成請求內容。組不出來回 null：
 * 沒有提示詞欄位、需要圖卻沒有圖欄位（或反過來）、還有別的必填欄位我們填不了。
 */
export function chatModelInput(params: RelayParam[], a: ChatModelPick & { kind: ChatModelKind; image: string | null }): Record<string, unknown> | null {
  const input: Record<string, unknown> = {};
  const prompt = params.find(p => p.name.toLowerCase() === "prompt") ?? params.find(p => PROMPT.test(p.name));
  if (prompt && prompt.type !== "string") return null;
  if (prompt) input[prompt.name] = a.prompt;
  // 只有「照片變 3D 模型」可以沒有提示詞欄位：有照片就夠了。
  else if (a.kind !== "3d" || !a.image) return null;

  const images = params.filter(isImageParam);
  if (a.image) {
    const rank = (p: RelayParam) => (p.required ? 0 : 2) + (MAIN_IMAGE.test(p.name) ? 0 : 1);
    const target = [...images].sort((x, y) => rank(x) - rank(y))[0];
    if (!target) return null;
    if (target.type === "array") {
      if (target.items !== undefined && target.items !== "string") return null;
      input[target.name] = [a.image];
    } else input[target.name] = a.image;
  }

  const ratio = params.find(p => /^(aspect_ratio|ratio)$/i.test(p.name));
  const ratioValue = ratio?.enum?.find(e => String(e) === a.ratio);
  if (ratio && ratioValue !== undefined) input[ratio.name] = ratioValue;
  else {
    // 沒有比例欄位：從尺寸選項裡挑一個同比例的（至少一百萬像素裡最小的；都不到就挑最大的）。
    const want = dims(a.ratio);
    const size = params.find(p => /^(size|image_size|video_size)$/i.test(p.name) && p.enum?.length);
    if (want && size) {
      const same = size.enum!.map(e => ({ e, d: dims(e) })).filter((x): x is { e: unknown; d: [number, number] } => !!x.d && Math.abs(x.d[0] / x.d[1] - want[0] / want[1]) < 0.03)
        .sort((x, y) => x.d[0] * x.d[1] - y.d[0] * y.d[1]);
      const pick = same.find(x => x.d[0] * x.d[1] >= 1_000_000) ?? same[same.length - 1];
      if (pick) input[size.name] = pick.e;
    }
  }

  if (a.kind === "video") {
    const duration = params.find(p => /^(duration|seconds|length)$/i.test(p.name));
    if (duration?.enum?.length) {
      const options = duration.enum.filter(e => Number.isFinite(Number(e)));
      if (options.length) input[duration.name] = options.reduce((best, e) => (Math.abs(Number(e) - a.seconds) < Math.abs(Number(best) - a.seconds) ? e : best));
    } else if (duration && (duration.type === "integer" || duration.type === "number")) {
      input[duration.name] = Math.max(duration.minimum ?? 1, Math.min(duration.maximum ?? 60, Math.round(a.seconds)));
    } else if (duration?.type === "string") input[duration.name] = String(Math.round(a.seconds));
    // 沒指定就用 720p，和內建影片一樣，價格比較低。
    const resolution = params.find(p => p.name.toLowerCase() === "resolution");
    const hd = resolution?.enum?.find(e => String(e).toLowerCase() === "720p");
    if (resolution && hd !== undefined) input[resolution.name] = hd;
  }

  for (const p of params) {
    if (!p.required || input[p.name] !== undefined) continue;
    // 還沒填的必填欄位：圖片、影片、聲音這類素材我們給不了。
    if (isImageParam(p) || (MEDIA.test(p.name) && !NOT_IMAGE.test(p.name))) return null;
    if (p.default !== undefined && p.default !== null && !(typeof p.default === "string" && /^https?:\/\//i.test(p.default))) input[p.name] = p.default;
    else if (p.enum?.length) input[p.name] = p.enum[0];
    else if (p.type === "boolean") input[p.name] = false;
    else return null;
  }
  return input;
}

export type ChatModelsDeps = {
  /** 中轉站服務；還沒準備好或沒開放時回 undefined。 */
  relay: () => RelayService | undefined;
  /** 把對話裡目前那張圖變成模型讀得到的公開 https 網址（放到本站 CDN）；不行就回 null。 */
  publicImage(userId: string, url: string): Promise<string | null>;
  /** 做好的成品放進作品庫。 */
  saveToVault?(item: { userId: string; kind: "image" | "video"; model: string; prompt: string; urls: string[]; credits: number; seconds: number; ratio: string }): Promise<void>;
};

const KEY_PREFIX = "aichat-";

export function createChatModels(deps: ChatModelsDeps) {
  /** 任務 → 當時的提示詞（作品庫要顯示）。只放在記憶體，重新啟動後就用模型名稱代替。 */
  const briefs = new Map<string, { prompt: string; seconds: number; ratio: string }>();

  async function build(relay: RelayService, userId: string, pick: ChatModelPick, imageUrl: string | null) {
    const model = await relay.getModel(userId, pick.model);
    const kind = model.type === "image" || model.type === "video" || model.type === "3d" ? model.type : null;
    if (!kind) return null;
    const image = pick.useImage && imageUrl ? await deps.publicImage(userId, imageUrl) : null;
    if (pick.useImage && !image) return null;
    const input = chatModelInput(model.params, { ...pick, kind, image });
    return input ? { input, kind, name: model.name } : null;
  }

  return {
    /** 這次對話可以挑的模型；讀不到就當作沒有，不擋對話。 */
    async menu(userId: string, said: string): Promise<ChatMenuModel[]> {
      const relay = deps.relay();
      if (!relay || !relay.settings.enabled) return [];
      try { return chatModelMenu((await relay.browse(userId, true)).models, said); } catch { return []; }
    },

    /** AI 選了一個模型：組得出請求、也報得出價，就回名稱、類型與這個帳號要扣的積分；不行回 null。 */
    async resolve(userId: string, pick: ChatModelPick, imageUrl: string | null): Promise<{ name: string; kind: ChatModelKind; cost: number } | null> {
      const relay = deps.relay();
      if (!relay || !relay.settings.enabled) return null;
      try {
        const built = await build(relay, userId, pick, imageUrl);
        if (!built) return null;
        const quote = await relay.quote(userId, pick.model, built.input, true, true);
        return { name: built.name, kind: built.kind, cost: quote.hold.credits };
      } catch { return null; }
    },

    /** 使用者按了「開始製作」。扣的不會比卡片上寫的多；同一張卡片連點只會做一次。 */
    async start(userId: string, pick: ChatModelPick, imageUrl: string | null, maxCredits: number, requestId: string) {
      const relay = deps.relay();
      if (!relay || !relay.settings.enabled) throw new RelayError(503, "relay_unavailable", "這個模型現在不能用，請再說一次，我換一個做法。");
      const built = await build(relay, userId, pick, imageUrl);
      if (!built) throw new RelayError(400, "model_not_usable", "這個模型現在不能用，請再說一次，我換一個做法。");
      try {
        const job = await relay.generate({ userId, tokenId: null, chat: true }, { model: pick.model, input: built.input, maxCredits, idempotencyKey: `${KEY_PREFIX}${requestId}` });
        briefs.set(job.id, { prompt: pick.prompt, seconds: pick.seconds, ratio: pick.ratio });
        if (briefs.size > 2000) briefs.delete(briefs.keys().next().value as string);
        return job;
      } catch (e) {
        if (e instanceof RelayError && e.code === "over_budget") throw new RelayError(409, e.code, "這個模型的價格剛剛有變動，請再說一次，我重新算。");
        throw e;
      }
    },

    async job(userId: string, id: string) {
      const relay = deps.relay();
      if (!relay) throw new RelayError(404, "not_found", "找不到這個任務。");
      const job = await relay.getJob(userId, id);
      return {
        id: job.id, kind: job.type,
        status: job.status === "succeeded" ? "completed" : job.status === "failed" ? "failed" : "processing",
        url: job.outputs[0] ?? null, urls: job.outputs, error: job.error,
      };
    },

    /** 中轉站任務成功後呼叫：是 AI+ 送的就放進作品庫。3D 模型不用另外存，作品庫直接讀中轉站的任務。 */
    finished(job: RelayJob, outputs: string[], credits: number) {
      if (!job.idempotencyKey?.startsWith(KEY_PREFIX) || !outputs.length || (job.kind !== "image" && job.kind !== "video")) return;
      const brief = briefs.get(job.id);
      briefs.delete(job.id);
      deps.saveToVault?.({
        userId: job.userId, kind: job.kind, model: job.model, prompt: brief?.prompt ?? job.model, urls: outputs, credits,
        seconds: brief?.seconds ?? 5, ratio: brief?.ratio ?? "9:16",
      }).catch(e => console.error("AI chat model: could not save to vault:", e instanceof Error ? e.message.slice(0, 120) : "unknown"));
    },
  };
}

export type ChatModels = ReturnType<typeof createChatModels>;
