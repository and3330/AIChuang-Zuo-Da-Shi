import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { tr } from "@/lib/i18n";
import { RELAY_FEATURES, type RelayFeature } from "@shared/modelRelay";
import { Cover, FEATURE_LABEL, FeatureBadge, modelHref, money, studioFetch, unitLabel, type Currency, type StudioModel } from "./shared";

// 開發者 STUDIO 的模型市集：上方主打模型、左側分類（附數量）、右側封面卡片。
// 所有開放的模型一次讀進來，搜尋、分類、排序都在瀏覽器做。

const PAGE = 24;
type Sort = "featured" | "cheap" | "expensive" | "name";
type View = { q: string; features: RelayFeature[]; vendors: string[]; sort: Sort; list: boolean; limit: number; scroll: number };
const EMPTY: View = { q: "", features: [], vendors: [], sort: "featured", list: false, limit: PAGE, scroll: 0 };
// 點進模型再回來時，保留剛才的篩選和捲動位置。
let remembered: View = EMPTY;

const matches = (m: StudioModel, words: string[]) => {
  if (words.length === 0) return true;
  const hay = `${m.id} ${m.name} ${m.vendor} ${m.features.map(f => FEATURE_LABEL[f]).join(" ")}`.toLowerCase();
  return words.every(w => hay.includes(w));
};
const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter(x => x !== item) : [...list, item]);

function Hero({ models }: { models: StudioModel[] }) {
  // 主打：目錄最前面、各家各取一個。
  const picks = useMemo(() => {
    const seen = new Set<string>();
    return models.filter(m => m.cover && !seen.has(m.vendor) && !!seen.add(m.vendor)).slice(0, 5);
  }, [models]);
  const [i, setI] = useState(0);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held || picks.length < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI(n => (n + 1) % picks.length), 6000);
    return () => clearInterval(t);
  }, [held, picks.length]);
  const m = picks[i];
  if (!m) return null;
  return (
    <section className="relative overflow-hidden rounded-3xl bg-slate-950 text-white" data-testid="studio-hero" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)}>
      <Cover key={m.id} src={m.cover} type={m.type} eager className="!absolute inset-0 opacity-60" />
      <div className="absolute inset-0 bg-gradient-to-r from-slate-950 via-slate-950/80 to-slate-950/20" />
      <div className="relative p-6 md:p-10 flex items-end justify-between gap-8 min-h-[19rem] md:min-h-[22rem]">
        <div className="max-w-xl min-w-0">
          <FeatureBadge type={m.type} feature={m.features[0]} />
          <h2 className="text-2xl md:text-4xl font-bold mt-3 leading-tight break-words">{m.name}</h2>
          <p className="text-sm text-white/80 mt-3 leading-relaxed line-clamp-3">{m.description}</p>
          <Link href={modelHref(m.id)} data-testid="studio-hero-cta" className="inline-flex items-center gap-2 mt-6 px-6 py-3 rounded-full bg-white text-slate-900 text-sm font-semibold hover:bg-white/90">
            {tr("立即試用")}<i className="fas fa-arrow-right text-xs" />
          </Link>
          <div className="flex gap-1 mt-5 lg:hidden">
            {picks.map((p, n) => (
              <button key={p.id} onClick={() => { setI(n); setHeld(true); }} aria-label={p.name} className="py-3 px-0.5">
                <span className={`block h-1.5 rounded-full transition-[width] ${n === i ? "w-8 bg-white" : "w-4 bg-white/40"}`} />
              </button>
            ))}
          </div>
        </div>
        <ul className="hidden lg:block text-right shrink-0">
          {picks.map((p, n) => (
            <li key={p.id}>
              <button onClick={() => { setI(n); setHeld(true); }} aria-pressed={n === i}
                className={`py-2 pr-3 border-r-2 text-sm ${n === i ? "border-white text-white font-semibold" : "border-white/30 text-white/70 hover:text-white"}`}>{p.name}</button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function CheckRow({ on, label, count, onClick, testId }: { on: boolean; label: string; count: number; onClick: () => void; testId: string }) {
  return (
    <button role="checkbox" aria-checked={on} onClick={onClick} data-testid={testId} disabled={!on && count === 0}
      className="w-full flex items-center gap-2.5 py-2 text-sm text-left disabled:opacity-40">
      <span className={`w-4 h-4 rounded border flex items-center justify-center text-[0.5625rem] shrink-0 ${on ? "bg-indigo-600 border-indigo-600 text-white" : "border-slate-300 bg-white text-transparent"}`}><i className="fas fa-check" /></span>
      <span className={`flex-1 min-w-0 truncate ${on ? "text-slate-900 font-medium" : "text-slate-700"}`}>{label}</span>
      <span className="text-xs text-slate-500 tabular-nums">{count}</span>
    </button>
  );
}

function ModelCard({ m, currency, list, onOpen }: { m: StudioModel; currency: Currency; list: boolean; onOpen: () => void }) {
  const price = m.from_price ? money(m.from_price, currency) : "—";
  if (list) {
    return (
      <Link href={modelHref(m.id)} onClick={onOpen} data-testid={`model-${m.id}`} className="flex items-center gap-3 md:gap-4 bg-white border border-slate-200 rounded-2xl p-2.5 hover:border-indigo-300">
        <Cover src={m.cover} type={m.type} className="w-20 h-14 rounded-xl shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-slate-900 truncate">{m.name}</p>
          <p className="text-xs text-slate-500 truncate mt-0.5">{m.vendor}・{FEATURE_LABEL[m.features[0]]}</p>
        </div>
        <span className="text-sm font-semibold text-slate-900 whitespace-nowrap">{price}<span className="text-xs font-normal text-slate-500">{unitLabel(m.price_unit)}</span></span>
      </Link>
    );
  }
  return (
    <Link href={modelHref(m.id)} onClick={onOpen} data-testid={`model-${m.id}`}
      className="group flex flex-col bg-white border border-slate-200 rounded-2xl overflow-hidden hover:border-indigo-300 hover:shadow-lg transition-shadow">
      <div className="relative">
        <Cover src={m.cover} type={m.type} className="aspect-[16/9]" />
        {m.hot && <span className="absolute top-2.5 left-2.5 text-xs font-semibold px-2 py-0.5 rounded-md bg-slate-950/75 text-white"><i className="fas fa-fire text-amber-400 mr-1" />{tr("熱門")}</span>}
      </div>
      <div className="flex-1 flex flex-col p-3.5">
        <div className="flex items-center justify-between gap-2">
          <FeatureBadge type={m.type} feature={m.features[0]} />
          <span className="text-xs text-slate-500 truncate">{m.vendor}</span>
        </div>
        <h3 className="text-[0.9375rem] font-semibold text-slate-900 leading-snug mt-2.5 line-clamp-2">{m.name}</h3>
        <p className="text-xs text-slate-500 leading-relaxed mt-1.5 line-clamp-2">{m.description}</p>
        <div className="flex items-end justify-between gap-2 mt-auto pt-3.5">
          <p className="min-w-0">
            <span className="block text-xs text-slate-500">{tr("參考價")}</span>
            <span className="text-base font-bold text-slate-900">{price}</span><span className="text-xs text-slate-500">{unitLabel(m.price_unit)}</span>
          </p>
          <span className="text-sm font-semibold px-4 py-2 rounded-xl bg-indigo-600 text-white group-hover:bg-indigo-700 whitespace-nowrap">{tr("試用")}</span>
        </div>
      </div>
    </Link>
  );
}

export function Market({ currency }: { currency: Currency }) {
  const { data, error } = useQuery<{ models: StudioModel[] }>({ queryKey: ["/api/developer/catalog"], queryFn: () => studioFetch("/api/developer/catalog"), staleTime: 5 * 60_000 });
  const [view, setView] = useState<View>(remembered);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [, navigate] = useLocation();
  const latest = useRef(view);
  latest.current = view;
  const patch = (p: Partial<View>) => setView(v => ({ ...v, limit: PAGE, ...p }));
  const remember = () => { remembered = { ...latest.current, scroll: window.scrollY }; };

  const ready = !!data;
  useEffect(() => { if (ready && remembered.scroll > 0) { const y = remembered.scroll; remembered = { ...remembered, scroll: 0 }; requestAnimationFrame(() => window.scrollTo(0, y)); } }, [ready]);

  const all = data?.models ?? [];
  const { shown, featureCounts, vendorCounts, featureTotal, vendorTotal } = useMemo(() => {
    const words = view.q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter(m => matches(m, words));
    const inFeature = (m: StudioModel) => view.features.length === 0 || m.features.some(f => view.features.includes(f));
    const inVendor = (m: StudioModel) => view.vendors.length === 0 || view.vendors.includes(m.vendor);
    // 每一組的數量都套用「另一組」的篩選，數字才會等於點下去看到的結果。
    const forFeature = found.filter(inVendor); const forVendor = found.filter(inFeature);
    const fc = new Map<string, number>(); const vc = new Map<string, number>();
    for (const m of forFeature) for (const f of m.features) fc.set(f, (fc.get(f) ?? 0) + 1);
    for (const m of forVendor) vc.set(m.vendor, (vc.get(m.vendor) ?? 0) + 1);
    const list = found.filter(m => inFeature(m) && inVendor(m));
    const price = (m: StudioModel) => m.from_price?.credits ?? null;
    const byPrice = (dir: 1 | -1) => (a: StudioModel, b: StudioModel) => {
      const x = price(a), y = price(b);
      return x === null ? (y === null ? 0 : 1) : y === null ? -1 : (x - y) * dir;
    };
    if (view.sort === "cheap") list.sort(byPrice(1));
    else if (view.sort === "expensive") list.sort(byPrice(-1));
    else if (view.sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
    return { shown: list, featureCounts: fc, vendorCounts: vc, featureTotal: forFeature.length, vendorTotal: forVendor.length };
  }, [all, view]);

  const vendors = useMemo(() => {
    const n = new Map<string, number>();
    for (const m of all) n.set(m.vendor, (n.get(m.vendor) ?? 0) + 1);
    return Array.from(n).sort((a, b) => (a[0] === "Other" ? 1 : b[0] === "Other" ? -1 : b[1] - a[1])).map(([v]) => v);
  }, [all]);

  if (error) return <p className="text-sm text-red-600">{(error as Error).message}</p>;
  if (!data) {
    return (
      <div className="space-y-5" aria-busy="true" aria-label={tr("載入中...")}>
        <div className="h-72 rounded-3xl bg-slate-200 animate-pulse" />
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">{Array.from({ length: 8 }, (_, n) => <div key={n} className="h-72 rounded-2xl bg-slate-200 animate-pulse" />)}</div>
      </div>
    );
  }

  const active = view.features.length + view.vendors.length;
  const filters = (
    <div className="space-y-5" data-testid="studio-filters">
      <div>
        <div className="flex items-center justify-between pb-2 border-b border-slate-200">
          <h3 className="text-sm font-bold text-slate-900">{tr("模型功能")}</h3>
          {active > 0 && <button onClick={() => patch({ features: [], vendors: [] })} className="text-xs text-indigo-700 py-1" data-testid="studio-clear">{tr("清除")}</button>}
        </div>
        <CheckRow on={view.features.length === 0} label={tr("全部")} count={featureTotal} onClick={() => patch({ features: [] })} testId="feature-all" />
        {RELAY_FEATURES.filter(f => all.some(m => m.features.includes(f))).map(f => (
          <CheckRow key={f} on={view.features.includes(f)} label={FEATURE_LABEL[f]} count={featureCounts.get(f) ?? 0} onClick={() => patch({ features: toggle(view.features, f) })} testId={`feature-${f}`} />
        ))}
      </div>
      <div>
        <h3 className="text-sm font-bold text-slate-900 pb-2 border-b border-slate-200">{tr("模型系列")}</h3>
        <CheckRow on={view.vendors.length === 0} label={tr("全部")} count={vendorTotal} onClick={() => patch({ vendors: [] })} testId="vendor-all" />
        {vendors.map(v => (
          <CheckRow key={v} on={view.vendors.includes(v)} label={v === "Other" ? tr("其他") : v} count={vendorCounts.get(v) ?? 0} onClick={() => patch({ vendors: toggle(view.vendors, v) })} testId={`vendor-${v}`} />
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-5" data-testid="developer-catalog">
      <Hero models={all} />

      <label className="relative block">
        <i className="fas fa-magnifying-glass absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 text-sm" />
        <span className="sr-only">{tr("搜尋模型或廠商")}</span>
        <input type="search" value={view.q} onChange={e => patch({ q: e.target.value })} placeholder={tr("搜尋模型或廠商，例如 Seedream、Kling")} data-testid="model-search"
          className="w-full text-base pl-11 pr-4 py-3.5 rounded-2xl border border-slate-200 bg-white" />
      </label>

      <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-6">
        <aside className="hidden lg:block">{filters}</aside>
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => setFiltersOpen(o => !o)} aria-expanded={filtersOpen} data-testid="studio-filter-toggle"
              className="lg:hidden inline-flex items-center gap-2 text-sm font-medium px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800">
              <i className="fas fa-sliders" />{tr("分類")}{active > 0 && <span className="text-xs px-1.5 rounded-full bg-indigo-600 text-white">{active}</span>}
            </button>
            <div className="inline-flex rounded-xl border border-slate-200 overflow-hidden bg-white">
              {([[false, "fa-table-cells-large", tr("卡片檢視")], [true, "fa-list", tr("清單檢視")]] as const).map(([v, icon, label]) => (
                <button key={icon} onClick={() => patch({ list: v })} aria-label={label} title={label} aria-pressed={view.list === v}
                  className={`w-11 h-10 text-sm ${view.list === v ? "bg-slate-900 text-white" : "text-slate-600"}`}><i className={`fas ${icon}`} /></button>
              ))}
            </div>
            <p className="text-sm text-slate-600 sm:ml-auto order-last sm:order-none w-full sm:w-auto" data-testid="studio-count">{tr("共 {0} 個模型", { 0: shown.length })}</p>
            <select value={view.sort} onChange={e => patch({ sort: e.target.value as Sort })} aria-label={tr("排序")} data-testid="studio-sort"
              className="ml-auto sm:ml-0 text-sm px-3 h-10 rounded-xl border border-slate-200 bg-white text-slate-800">
              <option value="featured">{tr("推薦")}</option>
              <option value="cheap">{tr("參考價低到高")}</option>
              <option value="expensive">{tr("參考價高到低")}</option>
              <option value="name">{tr("名稱")}</option>
            </select>
          </div>

          {filtersOpen && (
            <div className="lg:hidden bg-white border border-slate-200 rounded-2xl p-4">
              {filters}
              <button onClick={() => setFiltersOpen(false)} className="w-full mt-4 py-3 rounded-xl bg-indigo-600 text-white text-sm font-semibold">{tr("看 {0} 個模型", { 0: shown.length })}</button>
            </div>
          )}

          {shown.length === 0 ? (
            <div className="text-center py-16 bg-white border border-slate-200 rounded-2xl">
              <p className="text-sm text-slate-600">{tr("找不到符合的模型。")}</p>
              <button onClick={() => { setView(EMPTY); navigate("/developer"); }} className="mt-3 text-sm font-medium text-indigo-700 px-4 py-2">{tr("清除搜尋和分類")}</button>
            </div>
          ) : (
            <div className={view.list ? "space-y-2" : "grid sm:grid-cols-2 xl:grid-cols-4 md:grid-cols-3 lg:grid-cols-3 gap-4"}>
              {shown.slice(0, view.limit).map(m => <ModelCard key={m.id} m={m} currency={currency} list={view.list} onOpen={remember} />)}
            </div>
          )}
          {shown.length > view.limit && (
            <button onClick={() => setView(v => ({ ...v, limit: v.limit + PAGE }))} data-testid="studio-more" className="w-full text-sm font-medium py-3 rounded-xl border border-slate-200 bg-white text-slate-800">
              {tr("載入更多")}（{Math.min(view.limit, shown.length)} / {shown.length}）
            </button>
          )}
          <p className="text-xs text-slate-500">{tr("參考價是單價，有些模型會再依秒數或畫質計算。生成前會先顯示這次的實際價格。")}</p>
        </div>
      </div>
    </div>
  );
}
