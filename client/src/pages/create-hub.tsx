import { FINISH_BASE_COST } from "@shared/finishedVideo";
import { tr } from "@/lib/i18n";
import { IMAGE_COST, TEXT_IMAGE_COST, VIDEO_COST_PER_SECOND } from "@shared/pricing";
import { AVATAR_COST_PER_SECOND } from "@shared/avatarVideo";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useUser } from "@/hooks/use-user";
import { NavigationHeader } from "@/components/AppNav";
import { Onboarding } from "@/components/Onboarding";

// 創作中心：登入後的首頁。由上到下：
//
//   帳戶列     一條窄列：問候語與儲值按鈕。積分數字已經在右上角，這裡不再放大顯示。
//   四格入口   圖片生成、影片生成、數位人區、我的作品：手機兩欄兩列，寬螢幕一列四格。
//              使用者多是小朋友與長輩，所以每格是一個色塊加一個大圖示和大字，整格可點。
//              數位人區是 client/src/pages/avatar.tsx（照片 + 一段話 → 會說話的影片）。
//   範本牆     給不知道要做什麼的人：看圖選一個想要的成果，點了就進到已經選好設定的流程
//              （寫真工作室、UGC 實拍短片、圖生影片、漫劇）。TEMPLATES 的 href 帶著該流程的參數。
//   素材圖庫   賣點：選好人像、服裝、姿勢就能直接生成
//   我的       一排小格：作品庫、角色庫、場景庫、編輯器、作品牆、會員商城
//
// 範本牆在手機與平板是一排可以左右滑的卡片（固定寬度），寬螢幕才排成一列五格；
// 卡片的標題疊在圖片下緣。
//
// 範本卡的封面圖與小動畫都是靜態檔（client/public/landing/*.webp、*.mp4）：動畫是用封面圖生成一次的 4 秒無聲循環，
// 壓成小檔放進專案，不會在使用者瀏覽時才生成。沒有圖的範本用漸層加圖示。

type Stats = { totalGenerations: number; totalCreditsUsed: number; credits: number };
type Action = { href: string; label: string; icon: string };
type Template = { href: string; title: string; desc: string; tag: string; icon: string; image?: string; video?: string; tile: string };

const TEMPLATES: Template[] = [
  { href: "/photoset?mode=kit", title: tr("寫真套圖"), desc: tr("選服裝和姿勢，一次生成整組可以貼的寫真。"), tag: tr("寫真"), icon: "fa-camera-retro", image: "/landing/cafe-selfie.webp", video: "/landing/cafe-selfie.mp4", tile: "from-indigo-500 to-blue-600" },
  { href: "/photoset?mode=scene", title: tr("照片同款"), desc: tr("放一張喜歡的照片，換成你的角色和服裝。"), tag: tr("寫真"), icon: "fa-panorama", image: "/landing/street-walk.webp", video: "/landing/street-walk.mp4", tile: "from-indigo-500 to-sky-500" },
  { href: "/ugc", title: tr("UGC 實拍"), desc: tr("給一件商品，AI 寫腳本，用你的角色拍成帶貨短片。"), tag: tr("影片"), icon: "fa-mobile-screen", image: "/landing/tpl-ugc.webp", video: "/landing/tpl-ugc.mp4", tile: "from-fuchsia-500 to-indigo-600" },
  { href: "/create/video?mode=photo", title: tr("讓照片動起來"), desc: tr("上傳一張圖，變成 4 到 12 秒的短影片。"), tag: tr("影片"), icon: "fa-clapperboard", image: "/landing/autumn-selfie.webp", video: "/landing/autumn-selfie.mp4", tile: "from-violet-500 to-indigo-600" },
  { href: "/drama", title: tr("一句話做短劇"), desc: tr("從一句劇情，到分鏡、出圖、動畫與整集短劇。"), tag: tr("漫劇"), icon: "fa-film", image: "/landing/tpl-drama.webp", video: "/landing/tpl-drama.mp4", tile: "from-blue-500 to-sky-500" },
];

type Tile = { href?: string; label: string; icon: string; short: string; meta: string; tile: string; soon?: boolean };

const TILES: Tile[] = [
  { href: "/create/image", label: tr("圖片生成"), icon: "fa-image", short: tr("打一句話，AI 幫你畫圖"), meta: tr("{n} 積分／張起", { n: TEXT_IMAGE_COST }), tile: "from-violet-500 to-indigo-600" },
  { href: "/create/video", label: tr("影片生成"), icon: "fa-clapperboard", short: tr("把文字或照片變成短影片"), meta: tr("{n} 積分／秒起", { n: VIDEO_COST_PER_SECOND["720p"] }), tile: "from-fuchsia-500 to-pink-500" },
  { href: "/avatar", label: tr("數位人區"), icon: "fa-user-tie", short: tr("讓你的分身開口說話"), meta: tr("{n} 積分／秒", { n: AVATAR_COST_PER_SECOND }), tile: "from-amber-400 to-orange-500" },
  { href: "/finish", label: tr("成片"), icon: "fa-film", short: tr("加標題、字幕和穿插畫面"), meta: tr("{n} 積分起", { n: FINISH_BASE_COST }), tile: "from-rose-500 to-fuchsia-600" },
  { href: "/vault", label: tr("作品庫"), icon: "fa-photo-film", short: tr("看我做過的圖片和影片"), meta: tr("圖片與影片"), tile: "from-sky-500 to-teal-500" },
  { href: "/prompts", label: tr("提示詞模板庫"), icon: "fa-book-open", short: tr("不會寫提示詞？填空就好"), meta: tr("AI 幫你寫"), tile: "from-emerald-500 to-teal-600" },
];

const LIBRARY_TABS = [
  { tab: "portrait", label: tr("人像"), n: "1,499", icon: "fa-face-smile" },
  { tab: "costume", label: tr("服裝"), n: "3,392", icon: "fa-shirt" },
  { tab: "pose", label: tr("姿勢"), n: "2,034", icon: "fa-person-walking" },
];

const ME: Action[] = [
  { href: "/vault", label: tr("作品庫"), icon: "fa-photo-film" },
  { href: "/character-library", label: tr("角色庫"), icon: "fa-user-group" },
  { href: "/scene-library", label: tr("場景庫"), icon: "fa-mountain-sun" },
  { href: "/edit", label: tr("編輯器"), icon: "fa-pen-ruler" },
  { href: "/wall", label: tr("作品牆"), icon: "fa-globe" },
  { href: "/store", label: tr("會員商城"), icon: "fa-store" },
];

function TemplateCard({ tpl }: { tpl: Template }) {
  return (
    <Link href={tpl.href}>
      <span className="group block w-full cursor-pointer" data-testid={`hub-template-${tpl.href}`}>
        <span className="relative block rounded-3xl overflow-hidden shadow-md ring-1 ring-black/5 transition-all group-hover:shadow-glow group-active:scale-[0.98] aspect-[16/9] lg:aspect-[3/4]">
          {tpl.image
            ? <img src={tpl.image} alt="" loading="lazy" className="w-full h-full object-cover object-[50%_25%] transition-transform duration-300 group-hover:scale-105" />
            : <span className={`w-full h-full flex items-center justify-center bg-gradient-to-br ${tpl.tile} text-white text-4xl`}><i className={`fas ${tpl.icon}`} aria-hidden="true" /></span>}
          {/* A short silent loop made once from the cover and shipped as a static file; the cover stays underneath
              as the poster and is all that shows when the visitor prefers reduced motion. */}
          {tpl.video && (
            <video src={tpl.video} poster={tpl.image} muted loop playsInline autoPlay preload="metadata" aria-hidden="true" tabIndex={-1}
              className="absolute inset-0 w-full h-full object-cover object-[50%_25%] motion-reduce:hidden" />
          )}
          <span className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-black/60 text-white text-xs font-bold">{tpl.tag}</span>
          <span className="absolute inset-x-0 bottom-0 pt-12 pb-3 px-3 bg-gradient-to-t from-black/85 via-black/40 to-transparent">
            <span className="block text-xl lg:text-lg font-extrabold text-white leading-tight drop-shadow">{tpl.title}</span>
          </span>
        </span>
        <span className="block text-xs text-slate-600 leading-snug mt-2 line-clamp-2">{tpl.desc}</span>
      </span>
    </Link>
  );
}

function TileCard({ t }: { t: Tile }) {
  const body = (
    <span
      className={`group relative flex flex-col items-center justify-center text-center gap-2 h-full min-h-[10.5rem] sm:min-h-[12rem] p-3 rounded-3xl overflow-hidden bg-gradient-to-br ${t.tile} text-white shadow-lg ring-1 ring-black/5 transition-all ${t.soon ? "opacity-80 cursor-default" : "cursor-pointer hover:shadow-glow hover:-translate-y-0.5 active:scale-[0.97]"}`}
      data-testid={`hub-tile-${t.href ?? "avatar"}`}
      aria-disabled={t.soon || undefined}
    >
      <span className="absolute -top-8 -right-8 w-28 h-28 rounded-full bg-white/15" aria-hidden="true" />
      <span className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-3xl bg-white/25 flex items-center justify-center text-4xl sm:text-5xl shadow-inner">
        <i className={`fas ${t.icon}`} aria-hidden="true" />
      </span>
      <span className="relative block text-xl sm:text-2xl font-extrabold leading-tight drop-shadow-sm">{t.label}</span>
      <span className="relative block text-xs sm:text-sm text-white/95 leading-snug">{t.short}</span>
      <span className={`relative px-2.5 py-0.5 rounded-full text-[0.6875rem] font-semibold ${t.soon ? "bg-white text-orange-600" : "bg-black/20 text-white"}`}>{t.meta}</span>
    </span>
  );
  return t.href && !t.soon ? <Link href={t.href}>{body}</Link> : body;
}

export default function CreateHub() {
  const { user } = useUser();
  const { data: stats } = useQuery<Stats>({ queryKey: ["/api/stats"] });
  const credits = user?.credits ?? 0;

  return (
    <div className="min-h-screen">
      <NavigationHeader />
      <Onboarding />
      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-5 md:py-8 space-y-6">
        {/* 帳戶列：積分數字在右上角已經有了，這裡只留問候語與儲值 */}
        <section className="relative overflow-hidden bg-brand-night text-white rounded-2xl">
          <div className="absolute inset-0 tech-grid" />
          <div className="relative px-4 py-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">{tr("嗨，{name}，今天想做什麼？", { name: user?.username ?? "" })}</p>
              <p className="text-[0.6875rem] text-indigo-200 truncate">
                {tr("已生成 {n} 次・已使用 {used} 積分", { n: (stats?.totalGenerations ?? 0).toLocaleString(), used: (stats?.totalCreditsUsed ?? 0).toLocaleString() })}
              </p>
            </div>
            <Link href="/store">
              <span className="shrink-0 inline-flex items-center gap-1.5 min-h-9 px-3.5 rounded-full bg-white text-indigo-700 text-sm font-semibold cursor-pointer hover:bg-indigo-50 active:scale-[0.98] whitespace-nowrap" data-testid="hub-topup">
                <i className="fas fa-plus text-xs" />{tr("儲值積分")}
              </span>
            </Link>
          </div>
        </section>

        <section data-testid="hub-tiles" aria-label={tr("自由創作")}>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4 [&>*:last-child:nth-child(odd)]:col-span-2 lg:[&>*:last-child:nth-child(odd)]:col-span-1">
            {TILES.map(t => <TileCard key={t.label} t={t} />)}
          </div>
        </section>

        {credits < IMAGE_COST * 2 && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3">
            {tr("積分快用完了，生成一張圖片需要 {n} 積分。", { n: IMAGE_COST })}
            <Link href="/store"><span className="ml-2 font-semibold underline underline-offset-4 cursor-pointer" data-testid="hub-low-credits-store">{tr("前往會員商城")}</span></Link>
          </p>
        )}

        <section data-testid="hub-templates">
          <div className="flex items-baseline justify-between gap-3 mb-3">
            <h2 className="text-xl font-bold text-slate-900">{tr("熱門範本")}</h2>
            <span className="text-xs text-slate-500">{tr("選一個想要的成果，直接開始")}</span>
          </div>
          {/* 手機：橫式卡片一張一張往下排（老闆 2026-12-23：不要左右滑）；寬螢幕維持一列五張直式。 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 lg:grid-cols-5">
            {TEMPLATES.map(tpl => <TemplateCard key={tpl.href + tpl.title} tpl={tpl} />)}
          </div>
        </section>

        {/* 素材圖庫：選好就生成 */}
        <section className="relative overflow-hidden rounded-3xl border border-sky-200 bg-brand-soft p-5 md:p-6" data-testid="hub-library">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/80 border border-fuchsia-200 text-[0.6875rem] font-semibold text-fuchsia-600">
                <i className="fas fa-bolt" />{tr("選好就生成")}
              </p>
              <h2 className="mt-2 text-xl font-bold text-slate-900">{tr("素材圖庫")} <span className="text-brand">6,925</span> {tr("個素材")}</h2>
              <p className="text-sm text-slate-600 mt-1">{tr("挑一張人像、一套服裝、幾個姿勢，直接帶進寫真工作室生成整組寫真，不用寫提示詞。")}</p>
            </div>
            <Link href="/library">
              <span className="inline-flex items-center gap-2 min-h-11 px-5 rounded-full bg-indigo-600 text-white text-sm font-semibold cursor-pointer shadow-glow active:scale-[0.98]" data-testid="hub-/library">
                {tr("開啟圖庫")}<i className="fas fa-arrow-right text-xs" />
              </span>
            </Link>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-4">
            {LIBRARY_TABS.map(tab => (
              <Link key={tab.tab} href={`/library?tab=${tab.tab}`}>
                <span className="flex items-center gap-2.5 p-3 rounded-2xl bg-white/85 border border-white cursor-pointer transition-colors hover:border-indigo-300" data-testid={`hub-library-${tab.tab}`}>
                  <span className="hidden sm:flex w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 items-center justify-center"><i className={`fas ${tab.icon}`} /></span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900">{tab.label}</span>
                    <span className="block text-[0.6875rem] text-slate-500 tabular-nums">{tr("{n} 張", { n: tab.n })}</span>
                  </span>
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section data-testid="hub-me">
          <h2 className="text-lg font-bold text-slate-900 mb-3">{tr("我的")}</h2>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {ME.map(a => (
              <Link key={a.href} href={a.href}>
                <span className="flex flex-col items-center gap-2 p-3 bg-white border border-slate-200 rounded-2xl cursor-pointer transition-colors hover:border-indigo-300" data-testid={`hub-${a.href}`}>
                  <span className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center"><i className={`fas ${a.icon}`} /></span>
                  <span className="text-xs font-semibold text-slate-900 text-center">{a.label}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>

        <p className="text-xs text-slate-400 text-center pt-2">{tr("圖片使用 Seedream 5.5，影片使用 WAN 3.0、Kling 4.0 或 Seedance 2.5。生成失敗會自動退還積分。")}</p>
      </main>
    </div>
  );
}
