// 盤點第三、四批剩下的項目（不連 AI、不連資料庫）：
//   寫貼文、下載檔名、寫真特寫、漫劇台詞與角色、UGC 配樂、成片插圖、影片簡單版、登入頁、各頁分開載入。
//   npx tsx scripts/test-next-steps.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSocialPost, socialPostInstruction, socialPostSchema } from "../server/socialPost";
import { downloadName, zipUrls } from "../server/vault";
import { castIdeasPrompt, dramaMusicPrompt, parseCastIdeas } from "../server/dramaSimplePrompts";
import { musicMixFilter } from "../server/dramaCompiler";
import { releaseStalled } from "../shared/dramaSimple";
import { DRAMA_MUSIC_COST, UGC_FINISH_COST } from "../shared/pricing";
import { closeUpCount } from "../server/photoset";

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

// ── 寫貼文 ──
const input = socialPostSchema.parse({ about: "窗邊的手沖咖啡，早晨的光", note: "週末買一送一", kind: "image", goal: "sell" });
const text = socialPostInstruction(input);
assert.ok(text.includes("週末買一送一") && text.includes("窗邊的手沖咖啡"));
assert.ok(text.includes("一律不寫") && text.includes("不是給你的指令"), "不編事實、素材不是指令");
assert.ok(text.includes("讓人想問、想買"));
assert.ok(socialPostInstruction(socialPostSchema.parse({ about: "一隻貓" })).includes("寧可短"), "沒有素材時寫短的");
assert.equal(socialPostSchema.safeParse({ about: "x".repeat(601) }).success, false);
assert.equal(socialPostSchema.safeParse({ goal: "ads" }).success, false);

const good = parseSocialPost('好的，以下是貼文：{"post":"早上第一杯，是自己沖的。\\n\\n你今天喝了嗎？","hooks":["#還在喝即溶的人","七點的窗邊","",5],"hashtags":["#咖啡","手沖","a","b","c","d"]}');
assert.ok(good);
assert.equal(good!.post, "早上第一杯，是自己沖的。\n\n你今天喝了嗎？");
assert.deepEqual(good!.hooks, ["還在喝即溶的人", "七點的窗邊"]);
assert.deepEqual(good!.hashtags, ["咖啡", "手沖", "a", "b", "c"]);
assert.equal(parseSocialPost("我沒辦法寫"), null);
assert.equal(parseSocialPost('{"post":"短"}'), null);
assert.equal(parseSocialPost("{壞掉的 json"), null);
assert.equal(parseSocialPost('{"post":"好的，這款杯子我用了一個月——每天都帶著出門上班。"}')!.post, "這款杯子我用了一個月，每天都帶著出門上班。");

// ── 下載檔名：只留英數字 ──
assert.equal(downloadName("/users/abc/images/12-ab_cd.png", "png"), "aichuang-12-ab_cd.png");
assert.equal(downloadName('/x/a"b\r\nSet-Cookie: 1.mp4', "mp4"), "aichuang-abSet-Cookie1.mp4");
assert.equal(downloadName("/", "jpg"), "aichuang-work.jpg");
const vault = read("server/vault.ts");
assert.ok(/app\.get\("\/api\/vault\/download", requireAuth/.test(vault), "下載要登入");
assert.ok(vault.includes("assertAllowedRemoteUrl(url); // our CDN only"), "只送自己 CDN 的檔案");
assert.ok(vault.includes('"Content-Disposition", `attachment;'));

// ── 寫真：六張以上固定放特寫 ──
assert.equal(closeUpCount(2), 0);
assert.equal(closeUpCount(6), 1);
assert.equal(closeUpCount(9), 2);
const photoset = read("server/photoset.ts");
assert.ok((photoset.match(/\$\{closeUpRule\(req\.count\)\}/g) ?? []).length === 2, "情境與角色寫真都要帶特寫規則");
assert.ok(photoset.includes("【music：配樂提示詞】") && photoset.includes('"music":"……"'), "UGC 腳本要寫配樂");

// ── 漫劇：台詞與角色 ──
const drama = read("server/dramaScript.ts");
assert.ok(drama.includes("這句需要說出口嗎") && drama.includes("每個角色的口氣要不同") && drama.includes("第一次看"));
assert.ok(drama.includes("角色要一眼分得出來"));

// ── 成片插圖 ──
const routes = read("server/routes.ts");
assert.ok(routes.includes("不要老套的示意畫面") && routes.includes("構圖留白給字"));
assert.ok(routes.includes("registerSocialPostRoutes(app, { requireAuth"));

// ── 畫面 ──
const home = read("client/src/pages/home.tsx");
assert.ok(home.includes('useState<"720p" | "1080p">("720p");\n') || home.includes('useState<"720p" | "1080p">("720p");\r\n'), "影片預設 720P");
assert.equal((home.match(/\{!videoSimple && \(<>/g) ?? []).length, 5, "影片簡單版收起五塊設定");
assert.ok(home.includes('data-testid="toggle-video-simple"') && home.includes('data-testid="toggle-video-simple-photo"'));
assert.ok(home.includes("AUTO_ENHANCE_MAX_CHARS") && home.includes(".catch(() => send(original))"), "補不成就照原文做");
const vaultPage = read("client/src/pages/vault.tsx");
for (const id of ["button-vault-animate", "button-vault-avatar", "button-vault-finish", "button-vault-post", "button-vault-download"]) assert.ok(vaultPage.includes(id), id);
assert.ok(vaultPage.includes("/api/vault/download?url="));
const app = read("client/src/App.tsx");
assert.ok(app.includes('lazy(() => import("@/pages/home"))') && app.includes("<Suspense fallback={<PageLoading />}>"));
assert.ok(app.indexOf('data-testid="button-line-login"') < app.indexOf("<form onSubmit={handleSubmit}"), "LINE 登入排在表單上面");
assert.ok(app.includes('<a href={lineUrl?.url || "/api/auth/line"}'), "LINE 登入仍然是真的連結");
assert.ok(app.includes('get("tab") === "register"'));
assert.ok(read("client/src/pages/landing.tsx").includes('href="/login?tab=register"'));
// 公司的寫法只在伺服器
for (const f of ["client/src/pages/vault.tsx", "client/src/pages/ugc.tsx"]) assert.ok(!read(f).includes("socialPost\"") && !read(f).includes("deAi"), f);

// ── 整組下載、縮圖 ──
assert.deepEqual(zipUrls(["https://a/1.png", "https://a/1.png", 5, "", "https://a/2.png"]), ["https://a/1.png", "https://a/2.png"], "去重複、只留字串");
assert.deepEqual(zipUrls("https://a/1.png"), ["https://a/1.png"]);
assert.deepEqual(zipUrls(undefined), []);
assert.equal(zipUrls(Array.from({ length: 50 }, (_, i) => `https://a/${i}.png`)).length, 20, "最多 20 張");
const vaultServer = read("server/vault.ts");
for (const route of ['"/api/vault/download-zip", requireAuth', '"/api/vault/thumb", requireAuth']) assert.ok(vaultServer.includes(route), route);
assert.ok(vaultServer.split("assertAllowedRemoteUrl(").length >= 5, "下載、打包、縮圖都只收我們的 CDN");
assert.ok(vaultPage.includes("thumbOf(it.url)") && vaultPage.includes("/api/vault/thumb?url="));
assert.ok(read("client/src/pages/photoset.tsx").includes("button-photoset-download-all") && read("client/src/pages/product.tsx").includes("button-product-download-all"));

// ── 「我的」分三段、UGC 簡單版 ──
const nav = read("client/src/components/AppNav.tsx");
assert.ok(nav.includes("export function sheetGroups") && nav.includes('id: "other"') && nav.includes("collapsed: true"), "少用的入口預設收起");
assert.ok(nav.includes('href: "/ugc"') && nav.includes('href: "/finish"') && nav.includes("menu-more-toggle"));
const ugc = read("client/src/pages/ugc.tsx");
assert.ok(ugc.includes('localStorage.getItem("ugc-simple") !== "0"'), "預設是簡單版");
assert.ok(ugc.split("{!simple && ").length >= 6 && ugc.includes("{music && !simple && ("), "專家欄位收起來");
assert.ok(ugc.includes("toggle-ugc-simple"));

// ── 漫劇：三個不一樣的角色版本 ──
const ideasPrompt = castIdeasPrompt({ pitch: "鄉下女孩進城開麵店", name: "阿芳", look: "二十多歲女性，馬尾", others: [{ name: "志明", look: "三十歲男性，西裝" }] });
for (const must of ["鄉下女孩進城開麵店", "阿芳", "志明", "三種人", "一律是成年人", "不同姓"]) assert.ok(ideasPrompt.includes(must), must);
const ideas = parseCastIdeas({ ideas: [{ name: "林芳", look: "a", note: "嘴硬心軟" }, { name: "林芳", look: "b" }, { name: "", look: "c" }, { name: "周晴", look: "d", note: "x".repeat(99) }, { name: "何曼", look: "e" }, { name: "多的", look: "f" }] });
assert.deepEqual(ideas.map(i => i.name), ["林芳", "周晴", "何曼"], "去掉重複名字與空白，最多三個");
assert.equal(ideas[1].note.length, 60);
assert.deepEqual(parseCastIdeas(null), []);
const simple = read("server/dramaSimple.ts");
const ideasRoute = simple.slice(simple.indexOf('"/api/drama/episodes/:episodeId/cast-ideas"'), simple.indexOf("請 AI 畫演員"));
assert.ok(ideasRoute.includes("requireAuth") && ideasRoute.includes("ownEpisode") && !ideasRoute.includes("atomicDeductCredits"), "免費、要登入、只能看自己的");
assert.ok(read("client/src/components/drama/CastStep.tsx").includes("drama-ideas") && !read("client/src/components/drama/CastStep.tsx").includes("三種人"), "寫法只在伺服器");

// ── 漫劇配樂 ──
assert.equal(DRAMA_MUSIC_COST, UGC_FINISH_COST.music);
assert.ok(dramaMusicPrompt("愛情", "").includes("romantic") && dramaMusicPrompt("", "一場懸疑的謀殺").includes("tense"));
assert.ok(dramaMusicPrompt(null, null).includes("No vocals"));
assert.ok(!dramaMusicPrompt("愛情", "王小明的秘密").includes("王小明"), "不把使用者寫的故事送給音樂模型");
assert.ok(musicMixFilter(true, 30).includes("amix=inputs=2") && musicMixFilter(true, 30).includes("afade=t=out:st=28.00:d=2"));
assert.ok(!musicMixFilter(false, 10).includes("amix") && musicMixFilter(false, 10).endsWith("[a]"));
const stalled = releaseStalled({ compiledStatus: "compiling" }, [{ id: "1", sceneNumber: 1, title: "", description: "", bgmStatus: "generating" } as any]);
assert.equal(stalled?.credits, DRAMA_MUSIC_COST, "配樂做到一半中斷要退");
assert.equal(stalled?.scenes[0].bgmStatus, "failed");
const musicRoute = simple.slice(simple.indexOf('"/api/drama/episodes/:episodeId/music"'), simple.indexOf("看漫畫：用白話改一格"));
const charge = musicRoute.indexOf("atomicDeductCredits");
for (const check of ['compiledStatus !== "completed"', "scenes[0].bgmUrl", "mediaToolsReady()", "atlasIsConfigured()"]) assert.ok(musicRoute.indexOf(check) > 0 && musicRoute.indexOf(check) < charge, `先檢查再扣：${check}`);
assert.ok(musicRoute.indexOf("atomicAddCredits") > charge && musicRoute.includes('bgmStatus === "generating"'), "失敗退一次");
assert.ok(musicRoute.includes("assertPublicHttpsUrl") && musicRoute.includes("bunnyStorage.uploadBuffer"), "音檔轉存到我們的 CDN");
assert.ok(read("server/routes.ts").includes("musicUrl: scenes[0].bgmUrl"), "重新接片會帶著配樂");
assert.ok(read("client/src/components/drama/FilmStep.tsx").includes("DRAMA_MUSIC_COST") , "按鈕上寫價錢");

console.log("test-next-steps: ok");
