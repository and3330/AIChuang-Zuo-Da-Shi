import { useState } from "react";
import { tr, trServer } from "@/lib/i18n";
import { useToast } from "@/hooks/use-toast";
import type { RelayFeature } from "@shared/modelRelay";

// 開發者 STUDIO 各區塊共用的型別、價格顯示與小元件。

export type Money = { credits: number; twd: number; usd: number };
export type Currency = "credits" | "twd" | "usd";
export type Status = {
  available: boolean; enabled: boolean; suspended: boolean;
  requirements: { verified: boolean; member: boolean; needMember: boolean; ok: boolean };
  blur_outputs: boolean; terms: string[]; rates: { usd_twd: number; credit_twd: number };
};
export type StudioModel = {
  id: string; name: string; type: "image" | "video" | "audio"; vendor: string; features: RelayFeature[];
  description: string; cover: string | null; hot: boolean; from_price: Money | null; price_unit: string | null;
};
export type Param = { name: string; type: string; required: boolean; description: string; default?: unknown; enum?: unknown[]; minimum?: number; maximum?: number; items?: string };
export type ModelDetail = {
  id: string; name: string; type: "image" | "video" | "audio"; vendor_name: string; features: RelayFeature[];
  description: string; cover: string | null; from_price: Money | null; price_unit: string | null; params: Param[];
};
export type Job = { id: string; model: string; type: string; status: string; outputs: string[]; charged: Money; refunded: Money; error: string | null; created_at: string | null };
export type Usage = {
  balance: Money; spent_today: Money; spent_30_days: Money; daily_cap_credits: number; max_credits_per_call: number;
  max_concurrent: number; open_jobs: number; tier: "standard" | "volume" | "custom"; volume_threshold_credits: number; jobs: Job[];
};
export type Quote = { model: string; price: Money; hold: Money; estimated: boolean; balance: Money; enough: boolean };

export async function studioFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  if (!res.ok) {
    let message = tr("讀取失敗，請稍後再試。");
    try { message = trServer((await res.json()).error) || message; } catch { /* keep default */ }
    throw new Error(message);
  }
  return res.json();
}

export function postJson<T>(url: string, body: unknown): Promise<T> {
  return studioFetch<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export function money(m: Money | null | undefined, currency: Currency): string {
  if (!m) return "—";
  if (currency === "twd") return `NT$${m.twd}`;
  if (currency === "usd") return `US$${m.usd}`;
  return tr("{0} 積分", { 0: m.credits });
}

/** 上游的計價單位；沒寫單位的回空字串（實際價格以試算為準）。 */
export function unitLabel(unit: string | null): string {
  const names: Record<string, string> = {
    second: tr("秒"), image: tr("張"), minute: tr("分鐘"), "1k characters": tr("千字元"), generation: tr("次"), call: tr("次"),
  };
  return unit && names[unit] ? ` / ${names[unit]}` : "";
}

export const FEATURE_LABEL: Record<RelayFeature, string> = {
  t2i: tr("文字生圖"), i2i: tr("圖片修改"), t2v: tr("文字生影片"), i2v: tr("圖片生影片"), r2v: tr("參考圖生影片"), v2v: tr("影片轉影片"),
  a2v: tr("聲音生影片"), t2a: tr("文字生聲音"), v2a: tr("影片配音"), a2a: tr("聲音轉聲音"), t3d: tr("文字生 3D"), i3d: tr("圖片生 3D"), tool: tr("工具"),
};
export const TYPE_ICON: Record<string, string> = { image: "fa-image", video: "fa-clapperboard", audio: "fa-music", "3d": "fa-cube" };
const TYPE_TONE: Record<string, string> = {
  image: "bg-teal-50 text-teal-700 border-teal-200", video: "bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200", audio: "bg-sky-50 text-sky-700 border-sky-200", "3d": "bg-amber-50 text-amber-800 border-amber-200",
};

export function FeatureBadge({ type, feature }: { type: string; feature: RelayFeature }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-md border whitespace-nowrap ${TYPE_TONE[type] ?? TYPE_TONE.image}`}>
      <i className={`fas ${TYPE_ICON[type] ?? "fa-cube"} text-[0.625rem]`} />{FEATURE_LABEL[feature]}
    </span>
  );
}

/** 封面圖；讀不到就用自己的底色和圖示，不留破圖。 */
export function Cover({ src, type, className = "", eager }: { src: string | null; type: string; className?: string; eager?: boolean }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className={`relative overflow-hidden bg-brand-night ${className}`}>
      {src && !broken
        ? <img src={src} alt="" loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="absolute inset-0 w-full h-full object-cover" />
        : <div className="absolute inset-0 flex items-center justify-center text-white/50 text-3xl"><i className={`fas ${TYPE_ICON[type] ?? "fa-cube"}`} /></div>}
    </div>
  );
}

export function Card({ title, icon, children, action }: { title: string; icon: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="bg-white border border-indigo-100 rounded-3xl p-5 md:p-6">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h2 className="flex items-center gap-2.5 text-base font-bold text-slate-900">
          <span className="w-8 h-8 rounded-xl bg-brand-soft text-indigo-600 flex items-center justify-center text-sm"><i className={`fas ${icon}`} /></span>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function useCopy() {
  const { toast } = useToast();
  return async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast({ title: tr("已複製") }); }
    catch { toast({ title: tr("複製失敗"), variant: "destructive" }); }
  };
}

export function Code({ text }: { text: string }) {
  const copy = useCopy();
  return (
    <div className="relative">
      <pre className="bg-slate-900 text-slate-100 text-xs rounded-xl p-3 pr-16 overflow-x-auto whitespace-pre">{text}</pre>
      <button onClick={() => copy(text)} className="absolute top-2 right-2 text-xs px-2 py-1 rounded-lg bg-white/10 text-white hover:bg-white/20">{tr("複製")}</button>
    </div>
  );
}

export function CurrencyToggle({ value, onChange }: { value: Currency; onChange: (c: Currency) => void }) {
  const options: [Currency, string][] = [["credits", tr("積分")], ["twd", tr("台幣")], ["usd", tr("美金")]];
  return (
    <div className="inline-flex rounded-xl border border-slate-200 overflow-hidden text-xs shrink-0" data-testid="currency-toggle">
      {options.map(([key, label]) => (
        <button key={key} onClick={() => onChange(key)} data-testid={`currency-${key}`} aria-pressed={value === key}
          className={`px-3 py-2 ${value === key ? "bg-indigo-600 text-white" : "bg-white text-slate-600"}`}>{label}</button>
      ))}
    </div>
  );
}

export const modelHref = (id: string) => `/developer/model/${id}`;

/** 扣掉退款後實際花的。 */
export function netCharge(j: Job): Money {
  return { credits: +(j.charged.credits - j.refunded.credits).toFixed(3), twd: +(j.charged.twd - j.refunded.twd).toFixed(2), usd: +(j.charged.usd - j.refunded.usd).toFixed(4) };
}

export function JobStatus({ status }: { status: string }) {
  const label: Record<string, string> = { queued: tr("排隊中"), processing: tr("生成中"), succeeded: tr("完成"), failed: tr("失敗") };
  const tone = status === "succeeded" ? "bg-emerald-50 text-emerald-700" : status === "failed" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700";
  return <span className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${tone}`}>{label[status] ?? status}</span>;
}
