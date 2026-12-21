import { tr, dateLocale } from "@/lib/i18n";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

// 後台：活動掃碼領點數。建立活動後，把連結做成 QR Code 印出來，使用者掃碼登入就能領。

type Campaign = {
  id: string;
  code: string;
  name: string;
  credits: number;
  maxClaims: number;
  claimedCount: number;
  requireVerified: boolean;
  expiresAt: string | null;
  active: boolean;
  status: "open" | "expired" | "full" | "inactive";
  createdAt: string | null;
};

function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/\{[\s\S]*\}/);
  if (m) {
    try { const j = JSON.parse(m[0]); if (typeof j.error === "string") return j.error; } catch { /* fall through */ }
  }
  return msg;
}

function fmt(d: string | null): string {
  return d ? new Date(d).toLocaleString(dateLocale(), { hour12: false }) : tr("不限");
}

export function claimUrl(code: string): string {
  return `${window.location.origin}/claim/${code}`;
}

/** QR Code 圖：在瀏覽器裡產生，不連外部服務。點「下載 QR Code」存成 PNG 可直接印。 */
function ClaimQr({ code, name }: { code: string; name: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(claimUrl(code), { width: 640, margin: 2, errorCorrectionLevel: "M" })
      .then((url) => { if (alive) setSrc(url); })
      .catch(() => { if (alive) setSrc(null); });
    return () => { alive = false; };
  }, [code]);
  if (!src) return <div className="w-32 h-32 bg-gray-100 rounded-lg" />;
  const file = `${name.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 40) || "claim"}-qr.png`;
  return (
    <div className="flex flex-col items-center gap-2 shrink-0">
      <img src={src} alt={tr("掃碼領點數")} className="w-32 h-32 rounded-lg border" />
      <a href={src} download={file} className="text-xs px-3 py-1.5 rounded-lg border hover:bg-gray-50" data-testid={`claim-qr-download-${code}`}>
        {tr("下載 QR Code")}
      </a>
    </div>
  );
}

const STATUS: Record<Campaign["status"], { label: string; cls: string }> = {
  open: { label: tr("領取中"), cls: "bg-green-100 text-green-700" },
  full: { label: tr("已領完"), cls: "bg-gray-100 text-gray-600" },
  expired: { label: tr("已過期"), cls: "bg-gray-100 text-gray-600" },
  inactive: { label: tr("已關閉"), cls: "bg-red-100 text-red-700" },
};

export function ClaimCampaignsPanel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [credits, setCredits] = useState("50");
  const [maxClaims, setMaxClaims] = useState("100");
  const [expiresAt, setExpiresAt] = useState("");
  const [requireVerified, setRequireVerified] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const key = ["/api/admin/claims"];
  const { data: list = [], isLoading, error } = useQuery<Campaign[]>({ queryKey: key });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });

  const create = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/claims", {
        name,
        credits: Number(credits),
        maxClaims: Number(maxClaims),
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        requireVerified,
      });
      return res.json() as Promise<Campaign>;
    },
    onSuccess: () => {
      setName("");
      refresh();
      toast({ title: tr("活動已建立") });
    },
    onError: (e) => toast({ title: tr("建立失敗"), description: errorText(e), variant: "destructive" }),
  });

  const toggle = useMutation({
    mutationFn: async (c: Campaign) => (await apiRequest("PATCH", `/api/admin/claims/${c.id}`, { active: !c.active })).json(),
    onSuccess: refresh,
    onError: (e) => toast({ title: tr("更新失敗"), description: errorText(e), variant: "destructive" }),
  });

  const copy = async (c: Campaign) => {
    try {
      await navigator.clipboard.writeText(claimUrl(c.code));
      setCopiedId(c.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      toast({ title: tr("複製失敗"), variant: "destructive" });
    }
  };

  const total = Number(credits) * Number(maxClaims);

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
        <h3 className="font-semibold text-gray-900">{tr("建立掃碼領點數活動")}</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="text-sm text-gray-700 space-y-1">
            <span>{tr("活動名稱")}</span>
            <input className="w-full border rounded-lg px-3 py-2" value={name} maxLength={60}
              placeholder={tr("例如：12 月講座來賓")} onChange={e => setName(e.target.value)} data-testid="claim-name" />
          </label>
          <label className="text-sm text-gray-700 space-y-1">
            <span>{tr("每人積分")}</span>
            <input className="w-full border rounded-lg px-3 py-2" type="number" min={1} max={5000} value={credits}
              onChange={e => setCredits(e.target.value)} data-testid="claim-credits" />
          </label>
          <label className="text-sm text-gray-700 space-y-1">
            <span>{tr("總份數")}</span>
            <input className="w-full border rounded-lg px-3 py-2" type="number" min={1} max={10000} value={maxClaims}
              onChange={e => setMaxClaims(e.target.value)} data-testid="claim-max" />
          </label>
          <label className="text-sm text-gray-700 space-y-1">
            <span>{tr("截止時間（可不填）")}</span>
            <input className="w-full border rounded-lg px-3 py-2" type="datetime-local" value={expiresAt}
              onChange={e => setExpiresAt(e.target.value)} data-testid="claim-expires" />
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm text-gray-700">
          <input type="checkbox" className="mt-1" checked={requireVerified} onChange={e => setRequireVerified(e.target.checked)} />
          <span>{tr("只限已認證 Email 或 Google 登入的帳號（建議開啟，避免一人開很多帳號重複領）")}</span>
        </label>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <p className="text-sm text-gray-500">
            {Number.isFinite(total) && total > 0 ? tr("最多送出 {0} 積分", { 0: total.toLocaleString() }) : ""}
          </p>
          <button
            className="px-4 py-2 rounded-lg bg-purple-600 text-white text-sm font-medium disabled:opacity-50"
            disabled={!name.trim() || create.isPending}
            onClick={() => create.mutate()}
            data-testid="claim-create"
          >
            {create.isPending ? tr("建立中...") : tr("建立活動")}
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-5">
        <h3 className="font-semibold text-gray-900 mb-3">{tr("活動列表")}</h3>
        {isLoading && <p className="text-sm text-gray-500">{tr("載入中...")}</p>}
        {error && <p className="text-sm text-red-600">{errorText(error)}</p>}
        {!isLoading && list.length === 0 && <p className="text-sm text-gray-500">{tr("還沒有活動")}</p>}
        <div className="space-y-3">
          {list.map(c => (
            <div key={c.id} className="border rounded-lg p-4 flex flex-col md:flex-row gap-4" data-testid={`claim-row-${c.id}`}>
              <ClaimQr code={c.code} name={c.name} />
              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-gray-900">{c.name}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS[c.status].cls}`}>{STATUS[c.status].label}</span>
                </div>
                <p className="text-sm text-gray-600">
                  {tr("每人 {0} 積分，已領 {1} / {2} 份", { 0: c.credits, 1: c.claimedCount, 2: c.maxClaims })}
                </p>
                <p className="text-xs text-gray-500">
                  {tr("截止：{0}", { 0: fmt(c.expiresAt) })}
                  {c.requireVerified ? ` · ${tr("限已認證帳號")}` : ""}
                </p>
                <p className="text-xs text-gray-500 break-all">{claimUrl(c.code)}</p>
                <div className="flex gap-2 pt-1 flex-wrap">
                  <button className="text-xs px-3 py-1.5 rounded-lg border hover:bg-gray-50" onClick={() => copy(c)}>
                    {copiedId === c.id ? tr("已複製") : tr("複製連結")}
                  </button>
                  <button
                    className="text-xs px-3 py-1.5 rounded-lg border hover:bg-gray-50 disabled:opacity-50"
                    disabled={toggle.isPending}
                    onClick={() => toggle.mutate(c)}
                  >
                    {c.active ? tr("關閉活動") : tr("重新開啟")}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
