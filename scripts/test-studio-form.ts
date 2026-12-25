// 開發者 STUDIO 表單測試：npx tsx scripts/test-studio-form.ts
// 上游參數說明 → 表單欄位 → 請求內容。純函式，不連線。
import assert from "node:assert/strict";
import type { Param } from "../client/src/components/studio/shared";

(globalThis as any).window = { location: { search: "", href: "http://localhost/" }, localStorage: { getItem: () => "zh", setItem() {} } };
(globalThis as any).document = { documentElement: { lang: "" } };

const p = (name: string, type: string, extra: Partial<Param> = {}): Param => ({ name, type, required: false, description: "", ...extra });

async function main() {
  const { buildInput, fieldKind, formOrder, initialForm, isMain, visibleParams } = await import("../client/src/components/studio/params");

  // 欄位種類：名字裡剛好有 id、mode 的不能誤判。
  const kinds: [Param, string][] = [
    [p("prompt", "string"), "textarea"], [p("video", "string"), "url"], [p("video_url", "string"), "url"], [p("audio", "string"), "url"], [p("audio", "boolean"), "toggle"],
    [p("model_image", "string"), "image"], [p("middle_images", "array", { items: "string" }), "images"], [p("reference_videos", "array", { items: "string" }), "urls"],
    [p("voice_id", "string"), "text"], [p("voice_ids", "array", { items: "string" }), "list"], [p("image_size", "string"), "text"], [p("num_images", "integer"), "number"],
    [p("elements", "array", { items: "object" }), "json"], [p("size", "string", { enum: ["1K", "2K"] }), "select"],
  ];
  for (const [param, kind] of kinds) assert.equal(fieldKind(param), kind, param.name);

  // 安全開關不放上表單，除非必填。
  assert.deepEqual(visibleParams([p("moderation", "string"), p("safety_tolerance", "integer"), p("seed", "integer")]).map(x => x.name), ["seed"]);

  const params = [
    p("num_images", "integer", { default: 1, minimum: 1, maximum: 4 }), p("prompt", "string", { required: true, default: "sample prompt" }),
    p("image", "string", { default: "https://static.example/sample.png" }), p("duration", "integer", { enum: [5, 10], default: 5 }),
    p("generate_audio", "boolean", { default: true }), p("watermark", "boolean"), p("elements", "array", { items: "object" }), p("images", "array", { items: "string" }),
  ];
  assert.deepEqual(formOrder(params).slice(0, 3).map(x => x.name), ["prompt", "image", "images"]);
  assert.equal(isMain(params[5]), false);

  // 範例提示詞與範例素材不預填，沒填必填就不能送。
  const form = initialForm(params);
  assert.equal(form.prompt, ""); assert.equal(form.image, "");
  assert.equal(buildInput(params, form).missing.length, 1);

  // 型別照參數說明轉回去；和預設一樣的開關不送。
  form.prompt = "  a cat  ";
  let r = buildInput(params, form);
  assert.deepEqual(r, { input: { num_images: 1, prompt: "a cat", duration: 5 }, missing: [], problem: null });
  form.generate_audio = false; form.duration = "10"; form.elements = '[{"a":1}]'; form.images = ["https://a.example/1.png", " "];
  r = buildInput(params, form);
  assert.deepEqual(r.input, { num_images: 1, prompt: "a cat", duration: 10, generate_audio: false, elements: [{ a: 1 }], images: ["https://a.example/1.png"] });

  // 填錯會說清楚，不會送出。
  const wrong = (patch: Record<string, any>, re: RegExp) => assert.match(buildInput(params, { ...form, ...patch }).problem ?? "", re);
  wrong({ num_images: "9" }, /最大是 4/); wrong({ num_images: "1.5" }, /數字/); wrong({ num_images: "0" }, /最小是 1/);
  wrong({ image: "http://a.example/1.png" }, /https/); wrong({ images: ["ftp://x"] }, /https/); wrong({ elements: "{oops" }, /JSON/);
  console.log("studio form: ok");
}
main().catch(e => { console.error(e); process.exit(1); });
