import { tr } from "@/lib/i18n";
import { LangSwitch } from "@/components/LangSwitch";
import { useEffect, useRef } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { getQueryFn } from "@/lib/queryClient";
import { useSeo } from "@/hooks/use-seo";
import { IMAGE_MODELS, KLING45, MIN_TOPUP, SIGNUP_CREDITS, SUBSCRIPTION_PLANS, TEXT_IMAGE_COST, TOPUP_PACKS, VIDEO_COST_PER_SECOND, VIDEO_MODELS } from "@shared/pricing";
import { AVATAR_COST_PER_SECOND } from "@shared/avatarVideo";
import { FINISH_BASE_COST } from "@shared/finishedVideo";
import { LIBRARY_TARGETS } from "@shared/libraryCatalog";
import type { PostList } from "@/components/Showcase";

// 首頁（未登入看到的行銷頁）。老闆 2026-12-23：不再只主打寫真，改成「一站式 AI 創作中心」，
// 給所有人看的通俗首頁，感覺要像一個機構／平台（參考 Atlas Cloud 這類模型平台的首頁）。
//
// 深色畫布，由上到下：
//   導覽 → 主視覺（最新上線公告、大標、作品跑馬燈）→ 使用的模型 → 創作中心（八個模組）→ 最新上線 →
//   數字 → 三步驟 → 作品牆（有作品才顯示）→ 定價 → 關於平台 → 行動呼籲 → 頁尾。
// 模型名稱、價格、長度都從 shared/pricing 讀，不在這裡另外寫死。跑馬燈與模組卡的圖片、小動畫是站內實際
// 生成的作品（client/public/landing/*）。這一頁不出現黃金會員。
// 動效在「減少動態效果」設定下全部關閉（見 index.css 的 .lp-* 與 .hp-*）。

const LIBRARY_TOTAL = LIBRARY_TARGETS.pose + LIBRARY_TARGETS.costume + LIBRARY_TARGETS.portrait;
const TOP_PACK = TOPUP_PACKS[TOPUP_PACKS.length - 1];
const TOP_BONUS = Math.round((TOP_PACK.credits / TOP_PACK.twd - 1) * 100);
const FIRST_PLAN = SUBSCRIPTION_PLANS[0];

/** Real results made on the site, shown as a slow marquee under the headline. */
const REEL: Array<{ image: string; video?: string; label: string }> = [
  { image: "/landing/tpl-drama.webp", video: "/landing/tpl-drama.mp4", label: tr("一句話做短劇") },
  { image: "/landing/street-walk.webp", video: "/landing/street-walk.mp4", label: tr("照片同款") },
  { image: "/landing/tpl-ugc.webp", video: "/landing/tpl-ugc.mp4", label: tr("UGC 實拍") },
  { image: "/landing/autumn-selfie.webp", video: "/landing/autumn-selfie.mp4", label: tr("讓照片動起來") },
  { image: "/landing/cafe-selfie.webp", video: "/landing/cafe-selfie.mp4", label: tr("寫真套圖") },
  { image: "/landing/cafe-stand.webp", label: tr("圖片生成") },
];

/** The models behind the modules. Labels come from shared/pricing so they never drift from the product. */
const MODELS: Array<{ name: string; kind: string }> = [
  ...Object.values(IMAGE_MODELS).map(m => ({ name: m.label, kind: tr("圖片") })),
  ...Object.values(VIDEO_MODELS).map(m => ({ name: m.label, kind: tr("影片") })),
  { name: "Kling 4.5", kind: tr("長鏡頭") },
  { name: "ElevenLabs", kind: tr("配音與配樂") },
];

type Module = { icon: string; title: string; desc: string; meta: string; image?: string; video?: string; isNew?: boolean };

/** Modules with a real sample behind them: shown as tall picture cards. */
const SHOWCASE_MODULES: Module[] = [
  { icon: "fa-clapperboard", title: tr("影片生成"), desc: tr("把一句話或一張照片，變成 4 到 12 秒的短影片。"), meta: tr("{n} 積分／秒起", { n: VIDEO_COST_PER_SECOND["720p"] }), image: "/landing/autumn-selfie.webp", video: "/landing/autumn-selfie.mp4" },
  { icon: "fa-camera-retro", title: tr("寫真工作室"), desc: tr("選人物、服裝、姿勢，一次生成整組照片。"), meta: tr("{n} 個素材可選", { n: LIBRARY_TOTAL.toLocaleString() }), image: "/landing/cafe-selfie.webp", video: "/landing/cafe-selfie.mp4" },
  { icon: "fa-mobile-screen", title: tr("UGC 實拍短片"), desc: tr("給一件商品，AI 寫腳本，拍成帶貨短片。"), meta: tr("腳本、配音、字幕一次完成"), image: "/landing/tpl-ugc.webp", video: "/landing/tpl-ugc.mp4" },
  { icon: "fa-film", title: tr("漫劇工作室"), desc: tr("從一句劇情，到分鏡、出圖、動畫與整集短劇。"), meta: tr("分鏡到成片"), image: "/landing/tpl-drama.webp", video: "/landing/tpl-drama.mp4" },
];

/** The rest: compact cards with an icon. */
const TOOL_MODULES: Module[] = [
  { icon: "fa-image", title: tr("圖片生成"), desc: tr("打一句話就出圖，也能上傳照片請 AI 修改。"), meta: tr("{n} 積分／張起", { n: TEXT_IMAGE_COST }) },
  { icon: "fa-user-tie", title: tr("數位人"), desc: tr("一張照片加一段話，讓你的分身開口說話。"), meta: tr("{n} 積分／秒", { n: AVATAR_COST_PER_SECOND }), isNew: true },
  { icon: "fa-scissors", title: tr("成片"), desc: tr("幫影片加上標題、字幕和穿插畫面，直接輸出成品。"), meta: tr("{n} 積分起", { n: FINISH_BASE_COST }), isNew: true },
  { icon: "fa-layer-group", title: tr("素材圖庫"), desc: tr("人像、服裝、姿勢都準備好了，用點的就能搭。"), meta: tr("{n} 個素材", { n: LIBRARY_TOTAL.toLocaleString() }) },
];

/** What shipped most recently, newest first. Keep this list to things that are live on the site. */
const UPDATES: Array<{ tag: string; title: string; desc: string }> = [
  { tag: tr("新模組"), title: tr("數位人上線"), desc: tr("上傳一張照片、打一段話，就有一支會說話的影片。") },
  { tag: tr("新模組"), title: tr("成片上線"), desc: tr("把做好的影片加上標題、字幕與穿插畫面，一次輸出。") },
  { tag: tr("付款"), title: tr("支援 ATM 轉帳與超商繳費"), desc: tr("台灣地區儲值積分，不用信用卡也可以。") },
  { tag: tr("登入"), title: tr("支援 LINE 登入"), desc: tr("用 LINE 帳號一鍵登入，不用另外記密碼。") },
  { tag: tr("模型"), title: tr("{name} 長鏡頭", { name: "Kling 4.5" }), desc: tr("漫劇工作室可以一次生成最長 {n} 秒的連續鏡頭。", { n: KLING45.maxSeconds }) },
];

const STEPS: Array<{ n: string; icon: string; title: string; desc: string }> = [
  { n: "01", icon: "fa-table-cells-large", title: tr("選一個模組"), desc: tr("圖片、影片、數位人、短劇，想做什麼就點哪一個。") },
  { n: "02", icon: "fa-keyboard", title: tr("說出你要的"), desc: tr("打一句話，或上傳一張照片。不用學指令。") },
  { n: "03", icon: "fa-download", title: tr("下載成品"), desc: tr("做好的作品都留在作品庫，隨時下載、再修改。") },
];

const TRUST: Array<{ icon: string; title: string; desc: string }> = [
  { icon: "fa-rotate-left", title: tr("失敗不扣積分"), desc: tr("生成失敗會自動把積分退回帳戶。") },
  { icon: "fa-wallet", title: tr("付款方式齊全"), desc: tr("信用卡、ATM 轉帳、超商繳費都可以。") },
  { icon: "fa-language", title: tr("五種語言介面"), desc: tr("繁體中文、簡體中文、英文、日文、越南文。") },
  { icon: "fa-headset", title: tr("真人客服"), desc: tr("LINE 與 Email 都找得到我們。") },
];

/** Adds .lp-in to every .lp-reveal inside the page as it scrolls into view. */
function useReveal() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const nodes = Array.from(root.current?.querySelectorAll<HTMLElement>(".lp-reveal") ?? []);
    if (!("IntersectionObserver" in window)) { nodes.forEach(n => n.classList.add("lp-in")); return; }
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add("lp-in"); io.unobserve(e.target); } });
    }, { threshold: 0.12 });
    nodes.forEach(n => io.observe(n));
    return () => io.disconnect();
  });
  return root;
}

function Cta({ children, big = false, testid }: { children: React.ReactNode; big?: boolean; testid: string }) {
  return (
    <Link href="/login?tab=register">
      <span className={`lp-cta inline-flex items-center justify-center gap-2 rounded-full font-bold text-white cursor-pointer whitespace-nowrap ${big ? "min-h-14 px-9 text-base sm:text-lg" : "min-h-11 px-6 text-sm"}`} data-testid={testid}>
        {children}<i className="fas fa-arrow-right text-xs" aria-hidden="true" />
      </span>
    </Link>
  );
}

/** Small uppercase label above a section heading. */
function Eyebrow({ children }: { children: React.ReactNode }) {
  return <p className="text-xs sm:text-sm font-semibold tracking-[0.22em] text-violet-300 uppercase">{children}</p>;
}

/** A sample picture with its short silent loop on top (hidden when the visitor prefers reduced motion). */
function Media({ image, video, eager = false }: { image: string; video?: string; eager?: boolean }) {
  return (
    <>
      <img src={image} alt="" loading={eager ? "eager" : "lazy"} className="absolute inset-0 w-full h-full object-cover object-[50%_25%]" />
      {video && <video src={video} poster={image} muted loop playsInline autoPlay preload="none" className="absolute inset-0 w-full h-full object-cover object-[50%_25%] motion-reduce:hidden" />}
    </>
  );
}

export default function LandingPage() {
  useSeo({
    title: tr("AI 創意工坊｜一站式 AI 創作中心：圖片、影片、數位人、短劇"),
    description: tr("AI 創意工坊是一站式 AI 創作中心：圖片生成、影片生成、數位人、成片、寫真、帶貨短片與短劇，集合 Seedream、Kling、Seedance、WAN 等最新模型。註冊送 {signup} 積分。", { signup: SIGNUP_CREDITS }),
    keywords: tr("AI創作,AI圖片生成,AI影片生成,數位人,AI短劇,AI寫真,UGC短片,AI創意工坊"),
  });

  const root = useReveal();
  const { data: wall } = useQuery<PostList>({ queryKey: ["/api/showcase/posts?sort=hot&page=1"], queryFn: getQueryFn({ on401: "throw" }), retry: false });
  const works = (wall?.items ?? []).filter(p => p.kind === "image");
  const hasWorks = works.length >= 6;

  const stats: Array<[string, string]> = [
    [String(SHOWCASE_MODULES.length + TOOL_MODULES.length), tr("個創作模組")],
    [String(MODELS.length), tr("個 AI 模型")],
    [LIBRARY_TOTAL.toLocaleString(), tr("個現成素材")],
    [tr("{n} 積分", { n: SIGNUP_CREDITS }), tr("註冊就送")],
  ];

  return (
    <div ref={root} className="lp hp min-h-screen bg-[#07070c] text-slate-100 overflow-x-hidden">
      {/* ── 導覽 ── */}
      <nav className="fixed top-0 inset-x-0 z-50 border-b border-white/10 bg-[#07070c]/80 backdrop-blur-md" aria-label={tr("主要導覽")}>
        <div className="max-w-7xl mx-auto h-16 px-4 sm:px-6 lg:px-8 flex items-center gap-6">
          <Link href="/">
            <span className="flex items-center gap-2.5 cursor-pointer">
              <span className="w-9 h-9 rounded-xl lp-cta text-white flex items-center justify-center"><i className="fas fa-wand-magic-sparkles text-sm" aria-hidden="true" /></span>
              <span className="text-lg font-bold tracking-tight whitespace-nowrap text-white">{tr("AI 創意工坊")}</span>
            </span>
          </Link>
          <div className="hidden lg:flex items-center gap-7 text-sm text-slate-300 whitespace-nowrap">
            <a href="#center" className="hover:text-white transition-colors">{tr("創作中心")}</a>
            <a href="#models" className="hover:text-white transition-colors">{tr("模型")}</a>
            <a href="#new" className="hover:text-white transition-colors">{tr("最新上線")}</a>
            <Link href="/wall"><span className="hover:text-white transition-colors cursor-pointer">{tr("作品牆")}</span></Link>
            <a href="#pricing" className="hover:text-white transition-colors">{tr("定價")}</a>
          </div>
          <span className="flex-1" />
          <LangSwitch className="hidden sm:inline-flex text-slate-300 hover:text-white" />
          <Link href="/login"><span className="hidden sm:inline text-sm text-slate-300 hover:text-white cursor-pointer transition-colors whitespace-nowrap" data-testid="landing-login">{tr("登入")}</span></Link>
          <Cta testid="landing-nav-cta">{tr("免費開始")}</Cta>
        </div>
      </nav>

      {/* ── 主視覺 ── */}
      <header className="relative pt-16">
        <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
          <div className="hp-glow hp-glow-a" />
          <div className="hp-glow hp-glow-b" />
          <div className="absolute inset-0 hp-grid" />
        </div>

        <div className="relative max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 sm:pt-24 text-center">
          <a href="#new" className="lp-rise inline-flex items-center gap-2.5 max-w-full pl-1.5 pr-4 py-1.5 rounded-full border border-white/15 bg-white/5 text-xs sm:text-sm text-slate-200 hover:bg-white/10 transition-colors" data-testid="landing-announce">
            <span className="shrink-0 px-2.5 py-0.5 rounded-full lp-cta text-white text-[0.6875rem] font-bold tracking-wider">NEW</span>
            <span className="truncate">{tr("數位人、成片模組上線")}</span>
            <i className="fas fa-arrow-right text-[0.625rem] text-slate-400" aria-hidden="true" />
          </a>
          <h1 className="lp-rise lp-delay-1 mt-7 font-black tracking-tight leading-[1.05] text-[clamp(2.6rem,8.5vw,5.75rem)] text-white">
            {tr("一站式")}<br className="sm:hidden" /><span className="hp-gradient-text">{tr("AI 創作中心")}</span>
          </h1>
          <p className="lp-rise lp-delay-2 mt-6 max-w-2xl mx-auto text-base sm:text-xl text-slate-300 leading-relaxed">
            {tr("圖片、影片、數位人、短劇，一個帳號全部做得到。集合最新的 AI 模型，打一句話或上傳一張照片就能開始。")}
          </p>
          <div className="lp-rise lp-delay-3 mt-9 flex flex-wrap items-center justify-center gap-4">
            <Cta big testid="landing-hero-cta">{tr("免費開始創作")}</Cta>
            <a href="#center" className="inline-flex items-center gap-2 min-h-14 px-7 rounded-full border border-white/20 text-base font-semibold text-white hover:bg-white/10 transition-colors" data-testid="landing-hero-center">
              <i className="fas fa-table-cells-large text-sm" aria-hidden="true" />{tr("看創作中心")}
            </a>
          </div>
          <ul className="lp-rise lp-delay-4 mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-slate-400">
            <li><i className="fas fa-gift text-violet-300 mr-2" aria-hidden="true" />{tr("註冊送 {n} 積分", { n: SIGNUP_CREDITS })}</li>
            <li><i className="fas fa-credit-card text-violet-300 mr-2" aria-hidden="true" />{tr("不用綁卡")}</li>
            <li><i className="fas fa-rotate-left text-violet-300 mr-2" aria-hidden="true" />{tr("生成失敗自動退積分")}</li>
          </ul>
        </div>

        {/* 作品跑馬燈：站內實際生成的作品 */}
        <div className="relative mt-14 sm:mt-20 hp-reel-mask overflow-hidden motion-reduce:overflow-x-auto" aria-hidden="true">
          <div className="hp-marquee flex w-max gap-4 px-2">
            {[...REEL, ...REEL].map((item, i) => (
              <figure key={i} className="relative w-[58vw] max-w-[300px] sm:w-[300px] aspect-[3/4] shrink-0 overflow-hidden rounded-3xl border border-white/10 bg-white/5">
                <Media image={item.image} video={item.video} eager={i < 3} />
                <figcaption className="absolute inset-x-0 bottom-0 p-4 pt-12 bg-gradient-to-t from-black/85 to-transparent text-sm font-semibold text-white">{item.label}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      </header>

      {/* ── 使用的模型 ── */}
      <section id="models" className="relative px-4 sm:px-6 lg:px-8 py-16 sm:py-20 scroll-mt-16" aria-labelledby="hp-models">
        <div className="max-w-7xl mx-auto">
          <div className="lp-reveal text-center">
            <Eyebrow>{tr("模型")}</Eyebrow>
            <h2 id="hp-models" className="mt-3 text-2xl sm:text-4xl font-black tracking-tight text-white">{tr("最新的模型，都在這裡。")}</h2>
            <p className="mt-3 text-slate-400">{tr("不用一個一個去申請帳號。我們把好用的模型接好，你只要選就可以。")}</p>
          </div>
          <ul className="lp-reveal mt-9 flex flex-wrap justify-center gap-3">
            {MODELS.map(m => (
              <li key={m.name + m.kind} className="flex items-center gap-2.5 h-12 pl-4 pr-3 rounded-full border border-white/10 bg-white/[0.04]">
                <span className="text-sm sm:text-base font-bold text-white whitespace-nowrap">{m.name}</span>
                <span className="px-2.5 py-1 rounded-full bg-white/10 text-[0.6875rem] text-slate-300 whitespace-nowrap">{m.kind}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ── 創作中心 ── */}
      <section id="center" className="relative px-4 sm:px-6 lg:px-8 py-20 sm:py-28 border-t border-white/10 scroll-mt-16" aria-labelledby="hp-center">
        <div className="max-w-7xl mx-auto">
          <div className="lp-reveal max-w-3xl">
            <Eyebrow>{tr("創作中心")}</Eyebrow>
            <h2 id="hp-center" className="mt-3 text-4xl sm:text-6xl font-black tracking-tight leading-tight text-white">{tr("想做什麼，")}<br className="sm:hidden" />{tr("點進去就能做。")}</h2>
            <p className="mt-5 text-lg text-slate-400">{tr("{n} 個模組，用同一個帳號、同一份積分。", { n: SHOWCASE_MODULES.length + TOOL_MODULES.length })}</p>
          </div>

          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
            {SHOWCASE_MODULES.map((m, i) => (
              <Link key={m.title} href="/login?tab=register">
                <span className="lp-reveal hp-card group relative block aspect-[3/4] overflow-hidden rounded-3xl border border-white/10 bg-white/5 cursor-pointer" style={{ transitionDelay: `${i * 70}ms` }} data-testid={`landing-module-${m.icon}`}>
                  <Media image={m.image!} video={m.video} />
                  <span className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent" aria-hidden="true" />
                  <span className="absolute inset-x-0 bottom-0 p-4 sm:p-6 block">
                    <span className="flex items-center gap-2 text-lg sm:text-2xl font-black text-white"><i className={`fas ${m.icon} text-sm sm:text-base text-violet-300`} aria-hidden="true" />{m.title}</span>
                    <span className="mt-1.5 block text-xs sm:text-sm text-slate-300 leading-relaxed">{m.desc}</span>
                    <span className="mt-3 inline-block px-2.5 py-1 rounded-full bg-white/15 text-[0.6875rem] sm:text-xs text-white">{m.meta}</span>
                  </span>
                </span>
              </Link>
            ))}
          </div>

          <div className="mt-3 sm:mt-5 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
            {TOOL_MODULES.map((m, i) => (
              <Link key={m.title} href="/login?tab=register">
                <span className="lp-reveal hp-card relative block h-full rounded-3xl border border-white/10 bg-white/[0.04] p-5 sm:p-7 cursor-pointer" style={{ transitionDelay: `${i * 70}ms` }} data-testid={`landing-module-${m.icon}`}>
                  {m.isNew && <span className="absolute top-4 right-4 px-2.5 py-0.5 rounded-full lp-cta text-white text-[0.6875rem] font-bold tracking-wider">NEW</span>}
                  <span className="w-12 h-12 rounded-2xl bg-white/10 text-violet-200 flex items-center justify-center text-lg"><i className={`fas ${m.icon}`} aria-hidden="true" /></span>
                  <span className="mt-5 block text-xl sm:text-2xl font-black text-white">{m.title}</span>
                  <span className="mt-2 block text-sm text-slate-400 leading-relaxed">{m.desc}</span>
                  <span className="mt-4 inline-block px-2.5 py-1 rounded-full bg-white/10 text-xs text-slate-200">{m.meta}</span>
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* ── 最新上線 ── */}
      <section id="new" className="relative px-4 sm:px-6 lg:px-8 py-20 sm:py-28 border-t border-white/10 scroll-mt-16" aria-labelledby="hp-new">
        <div className="max-w-7xl mx-auto grid lg:grid-cols-[0.8fr_1.2fr] gap-10 lg:gap-16">
          <div className="lp-reveal">
            <Eyebrow>{tr("最新上線")}</Eyebrow>
            <h2 id="hp-new" className="mt-3 text-4xl sm:text-6xl font-black tracking-tight leading-tight text-white">{tr("一直在更新。")}</h2>
            <p className="mt-5 text-lg text-slate-400">{tr("有好用的新模型、新功能，我們就接進來。你不用換平台。")}</p>
          </div>
          <ol className="lp-reveal divide-y divide-white/10 border-y border-white/10">
            {UPDATES.map(u => (
              <li key={u.title} className="py-5 sm:py-6 flex items-start gap-4 sm:gap-6">
                <span className="shrink-0 mt-0.5 w-16 text-center px-2 py-1 rounded-full border border-violet-400/40 text-xs font-semibold text-violet-200">{u.tag}</span>
                <div className="min-w-0">
                  <h3 className="text-lg sm:text-xl font-bold text-white">{u.title}</h3>
                  <p className="mt-1 text-sm sm:text-base text-slate-400 leading-relaxed">{u.desc}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── 數字 ── */}
      <section className="relative border-y border-white/10 bg-white/[0.03]" aria-label={tr("平台數字")}>
        <dl className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-2 md:grid-cols-4">
          {stats.map(([value, label], i) => (
            <div key={label} className={`lp-reveal py-9 md:py-12 text-center ${i % 2 === 1 ? "border-l border-white/10" : ""} ${i >= 2 ? "border-t md:border-t-0 border-white/10" : ""} ${i === 2 ? "md:border-l" : ""}`}>
              <dd className="text-3xl sm:text-5xl font-black tracking-tight tabular-nums text-white">{value}</dd>
              <dt className="mt-2 text-sm text-slate-400">{label}</dt>
            </div>
          ))}
        </dl>
      </section>

      {/* ── 三步驟 ── */}
      <section id="how" className="relative py-20 sm:py-28 px-4 sm:px-6 lg:px-8 scroll-mt-16" aria-labelledby="hp-steps">
        <div className="max-w-7xl mx-auto">
          <div className="lp-reveal max-w-3xl">
            <Eyebrow>{tr("怎麼做")}</Eyebrow>
            <h2 id="hp-steps" className="mt-3 text-4xl sm:text-6xl font-black tracking-tight leading-tight text-white">{tr("三個步驟，")}<br className="sm:hidden" />{tr("第一次就會。")}</h2>
          </div>
          <ol className="mt-12 grid md:grid-cols-3 gap-4 sm:gap-5">
            {STEPS.map((s, i) => (
              <li key={s.n} className="lp-reveal relative overflow-hidden rounded-3xl border border-white/10 bg-white/[0.04] p-7 sm:p-8" style={{ transitionDelay: `${i * 90}ms` }}>
                <i className={`fas ${s.icon} absolute top-7 right-8 text-4xl text-white/15`} aria-hidden="true" />
                <span className="block text-6xl font-black tracking-tighter hp-outline-text" aria-hidden="true">{s.n}</span>
                <h3 className="mt-5 text-2xl sm:text-3xl font-black tracking-tight text-white">{s.title}</h3>
                <p className="mt-3 text-slate-400 leading-relaxed">{s.desc}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── 作品牆：有作品才顯示 ── */}
      {hasWorks && (
        <section className="relative py-20 sm:py-28 px-4 sm:px-6 lg:px-8 border-t border-white/10" aria-labelledby="lp-wall" data-testid="landing-wall">
          <div className="max-w-7xl mx-auto">
            <div className="lp-reveal flex items-end justify-between gap-6 flex-wrap">
              <div>
                <Eyebrow>{tr("作品牆")}</Eyebrow>
                <h2 id="lp-wall" className="mt-3 text-4xl sm:text-6xl font-black tracking-tight text-white">{tr("大家正在做這些。")}</h2>
              </div>
              <Link href="/wall"><span className="inline-flex items-center gap-2 min-h-12 px-6 rounded-full border border-white/20 text-sm font-semibold text-white hover:bg-white/10 transition-colors cursor-pointer">{tr("看全部作品")}<i className="fas fa-arrow-right text-xs" aria-hidden="true" /></span></Link>
            </div>
            <div className="mt-12 columns-2 md:columns-3 lg:columns-4 gap-4">
              {works.slice(0, 12).map((p, i) => (
                <Link key={p.id} href={`/wall/${p.id}`}>
                  <span className="lp-reveal group relative block mb-4 break-inside-avoid overflow-hidden rounded-2xl bg-white/5 cursor-pointer" style={{ transitionDelay: `${(i % 4) * 60}ms` }}>
                    <img src={p.mediaUrl} alt={p.title || tr("{name} 的作品", { name: p.author.username })} loading="lazy" className="w-full block transition-transform duration-500 group-hover:scale-105" />
                    <span className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/80 to-transparent text-xs text-white flex items-center gap-2 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-300">
                      <span className="flex-1 min-w-0 truncate">{p.title || p.author.username}</span>
                      <span><i className="fas fa-heart text-rose-500 mr-1" aria-hidden="true" />{p.likeCount}</span>
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ── 定價 ── */}
      <section id="pricing" className="relative py-20 sm:py-28 px-4 sm:px-6 lg:px-8 border-t border-white/10 scroll-mt-16" aria-labelledby="hp-pricing">
        <div className="max-w-7xl mx-auto">
          <div className="lp-reveal max-w-3xl">
            <Eyebrow>{tr("定價")}</Eyebrow>
            <h2 id="hp-pricing" className="mt-3 text-4xl sm:text-6xl font-black tracking-tight text-white">{tr("用多少，付多少。")}</h2>
            <p className="mt-5 text-lg text-slate-400">{tr("所有模組共用積分，1 積分 = NT$1，積分沒有使用期限。先用免費的 {n} 積分試試看。", { n: SIGNUP_CREDITS })}</p>
          </div>

          <div className="mt-12 grid lg:grid-cols-3 gap-4 sm:gap-5 items-stretch">
            <div className="lp-reveal rounded-3xl border border-white/10 bg-white/[0.04] p-7 sm:p-8 flex flex-col">
              <p className="text-sm font-semibold text-slate-300">{tr("免費試用")}</p>
              <p className="mt-3 text-5xl font-black tracking-tight text-white">NT$0</p>
              <ul className="mt-6 space-y-3 text-slate-300 flex-1">
                <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("註冊送 {n} 積分", { n: SIGNUP_CREDITS })}</li>
                <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("不用綁卡")}</li>
                <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("夠做 {n} 張圖片", { n: Math.floor(SIGNUP_CREDITS / TEXT_IMAGE_COST) })}</li>
              </ul>
            </div>

            <div className="lp-reveal relative rounded-3xl p-[1.5px] lp-border-glow" style={{ transitionDelay: "80ms" }}>
              <div className="h-full rounded-[calc(1.5rem-1.5px)] bg-[#0d0d14] p-7 sm:p-8 flex flex-col">
                <span className="absolute -top-3 left-8 px-3 py-1 rounded-full lp-cta text-white text-xs font-bold">{tr("推薦")}</span>
                <p className="text-sm font-semibold text-violet-300">{tr("儲值積分")}</p>
                <p className="mt-3 text-5xl sm:text-6xl font-black tracking-tight text-white">NT${MIN_TOPUP}<span className="text-xl font-bold text-slate-400"> {tr("起")}</span></p>
                <ul className="mt-6 space-y-3 text-slate-200 flex-1">
                  <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("用多少儲多少，沒有月費")}</li>
                  <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("金額越大加贈越多，最高加贈 {n}%", { n: TOP_BONUS })}</li>
                  <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("信用卡、ATM 轉帳、超商繳費")}</li>
                </ul>
                <div className="mt-8"><Cta big testid="landing-pricing-cta">{tr("先免費試用")}</Cta></div>
              </div>
            </div>

            <div className="lp-reveal rounded-3xl border border-white/10 bg-white/[0.04] p-7 sm:p-8 flex flex-col" style={{ transitionDelay: "160ms" }}>
              <p className="text-sm font-semibold text-slate-300">{tr("月費方案")}</p>
              <p className="mt-3 text-5xl font-black tracking-tight text-white">NT${FIRST_PLAN.twd}<span className="text-xl font-bold text-slate-400"> {tr("／月起")}</span></p>
              <ul className="mt-6 space-y-3 text-slate-300 flex-1">
                <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("每月 {n} 積分起", { n: FIRST_PLAN.credits })}</li>
                <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("每月自動加值，不用記得儲值")}</li>
                <li><i className="fas fa-check text-emerald-400 mr-3" aria-hidden="true" />{tr("積分沒有使用期限")}</li>
              </ul>
            </div>
          </div>

          <dl className="lp-reveal mt-5 grid sm:grid-cols-3 rounded-3xl border border-white/10 bg-white/[0.03] divide-y sm:divide-y-0 sm:divide-x divide-white/10">
            {[
              [tr("圖片"), tr("{n} 積分／張起", { n: TEXT_IMAGE_COST }), tr("文字生圖")],
              [tr("影片"), tr("{n} 積分／秒起", { n: VIDEO_COST_PER_SECOND["720p"] }), tr("720p，4 到 12 秒")],
              [tr("數位人"), tr("{n} 積分／秒", { n: AVATAR_COST_PER_SECOND }), tr("照片加一段話")],
            ].map(([label, price, note]) => (
              <div key={label} className="p-6">
                <dt className="text-sm text-slate-400">{label}</dt>
                <dd className="mt-1 text-2xl font-black tracking-tight text-white">{price}</dd>
                <dd className="text-xs text-slate-500 mt-1">{note}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* ── 關於平台 ── */}
      <section className="relative py-20 sm:py-28 px-4 sm:px-6 lg:px-8 border-t border-white/10" aria-labelledby="hp-about">
        <div className="max-w-7xl mx-auto">
          <div className="lp-reveal max-w-3xl">
            <Eyebrow>{tr("關於平台")}</Eyebrow>
            <h2 id="hp-about" className="mt-3 text-3xl sm:text-5xl font-black tracking-tight text-white">{tr("放心用的創作平台。")}</h2>
            <p className="mt-5 text-lg text-slate-400">{tr("AI 創意工坊由極電行銷整合營運。")}</p>
          </div>
          <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-4 gap-6 sm:gap-8">
            {TRUST.map((t, i) => (
              <div key={t.title} className="lp-reveal flex gap-4" style={{ transitionDelay: `${i * 70}ms` }}>
                <span className="shrink-0 w-12 h-12 rounded-2xl bg-white/10 text-violet-200 flex items-center justify-center"><i className={`fas ${t.icon}`} aria-hidden="true" /></span>
                <div>
                  <h3 className="text-lg font-bold text-white">{t.title}</h3>
                  <p className="mt-1 text-sm text-slate-400 leading-relaxed">{t.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── 最後一次行動呼籲 ── */}
      <section className="relative py-24 sm:py-36 px-4 sm:px-6 lg:px-8 overflow-hidden border-t border-white/10">
        <div className="absolute inset-0" aria-hidden="true">
          <div className="hp-glow hp-glow-c" />
        </div>
        <div className="lp-reveal relative max-w-4xl mx-auto text-center">
          <h2 className="font-black tracking-tight leading-[1.08] text-[clamp(2.2rem,7vw,4.75rem)] text-white">{tr("你的第一個作品，")}<br /><span className="hp-gradient-text">{tr("現在就可以開始。")}</span></h2>
          <p className="mt-6 text-lg text-slate-300">{tr("註冊送 {n} 積分，不用綁卡。", { n: SIGNUP_CREDITS })}</p>
          <div className="mt-10"><Cta big testid="landing-final-cta">{tr("免費開始創作")}</Cta></div>
        </div>
      </section>

      {/* ── 頁尾 ── */}
      <footer className="border-t border-white/10 px-4 sm:px-6 lg:px-8 py-12 pb-28 sm:pb-12">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row gap-8 md:items-end md:justify-between text-sm text-slate-400">
          <div>
            <p className="flex items-center gap-2.5 text-white font-bold text-base">
              <span className="w-8 h-8 rounded-xl lp-cta text-white flex items-center justify-center"><i className="fas fa-wand-magic-sparkles text-xs" aria-hidden="true" /></span>
              {tr("AI 創意工坊")}
            </p>
            <p className="mt-3">{tr("極電行銷整合")}</p>
          </div>
          <div className="flex flex-col gap-2 md:items-end">
            <p className="flex flex-wrap gap-x-5 gap-y-1">
              <a href="mailto:Service@cms-edu.com" className="hover:text-white transition-colors">Service@cms-edu.com</a>
              <a href="https://line.me/R/ti/p/@558icnoi" target="_blank" rel="noopener noreferrer" className="hover:text-white transition-colors">LINE @558icnoi</a>
              <a href="https://www.facebook.com/profile.php?id=61569836876332" target="_blank" rel="noopener noreferrer" className="hover:text-white transition-colors">{tr("Facebook 粉絲專頁")}</a>
            </p>
            <p className="flex gap-5">
              <Link href="/wall"><span className="hover:text-white transition-colors cursor-pointer">{tr("作品牆")}</span></Link>
              <LangSwitch className="sm:hidden" />
              <a href="/privacy" className="hover:text-white transition-colors">{tr("隱私政策")}</a>
              <a href="/terms" className="hover:text-white transition-colors">{tr("服務條款")}</a>
            </p>
          </div>
        </div>
      </footer>

      {/* ── 手機：固定在底部的開始按鈕 ── */}
      <div className="sm:hidden fixed bottom-0 inset-x-0 z-40 p-3 pb-[calc(12px+env(safe-area-inset-bottom))] bg-[#07070c]/90 backdrop-blur-md border-t border-white/10">
        <Link href="/login?tab=register">
          <span className="lp-cta flex items-center justify-center gap-2 h-12 rounded-full text-base font-bold text-white cursor-pointer" data-testid="landing-sticky-cta">
            {tr("免費開始・送 {n} 積分", { n: SIGNUP_CREDITS })}<i className="fas fa-arrow-right text-xs" aria-hidden="true" />
          </span>
        </Link>
      </div>
    </div>
  );
}
