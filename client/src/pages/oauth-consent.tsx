import { tr } from "@/lib/i18n";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { useSeo } from "@/hooks/use-seo";

// Agent 授權頁（/oauth/consent）。Claude、ChatGPT 等 Agent 連 /api/mcp 時會開這頁。
// 沒登入時按「登入後授權」會記住這次的網址，登入後自動回來。

export const PENDING_OAUTH_KEY = "pendingOAuth";

type ConsentInfo = {
  clientName: string;
  redirectLabel: string;
  loggedIn: boolean;
  account: string | null;
  verified: boolean;
  creditChoices: number[];
  defaultCredits: number;
  dailyImageChoices: number[];
  defaultDailyImages: number;
};

const PASS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource"] as const;

async function readError(res: Response): Promise<string> {
  try { return (await res.json()).error || tr("授權失敗，請稍後再試"); } catch { return tr("授權失敗，請稍後再試"); }
}

export default function OAuthConsentPage() {
  const [, navigate] = useLocation();
  const search = typeof window !== "undefined" ? window.location.search : "";
  const params = new URLSearchParams(search);
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  const [credits, setCredits] = useState<number | null>(null);
  const [daily, setDaily] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  useSeo({ title: tr("授權 AI Agent"), description: tr("讓 AI Agent 使用你的 AI 創意工坊帳號") });

  const { data: info, isLoading, error } = useQuery<ConsentInfo>({
    queryKey: ["/api/oauth/consent-info", clientId, redirectUri],
    queryFn: async () => {
      const res = await fetch(`/api/oauth/consent-info?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}`, { credentials: "include" });
      if (!res.ok) throw new Error(await readError(res));
      return res.json();
    },
    enabled: !!clientId,
    retry: false,
  });

  const login = () => {
    try { localStorage.setItem(PENDING_OAUTH_KEY, search); } catch { /* private mode */ }
    navigate("/login");
  };

  const decide = async (approve: boolean) => {
    if (!info) return;
    setSubmitting(true);
    setFailure(null);
    try {
      const body: Record<string, unknown> = { approve };
      for (const k of PASS) { const v = params.get(k); if (v) body[k] = v; }
      body.max_credits_per_call = credits ?? info.defaultCredits;
      body.daily_image_limit = daily ?? info.defaultDailyImages;
      const res = await fetch("/api/oauth/consent", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) { setFailure(await readError(res)); return; }
      const { redirect } = await res.json();
      setLeaving(true);
      window.location.href = redirect;
    } catch {
      setFailure(tr("授權失敗，請稍後再試"));
    } finally {
      setSubmitting(false);
    }
  };

  const pick = (choices: number[], value: number, set: (n: number) => void, unit: (n: number) => string, testid: string) => (
    <div className={`grid gap-2 ${choices.length === 4 ? "grid-cols-2" : "grid-cols-3"}`}>
      {choices.map(n => (
        <button key={n} type="button" onClick={() => set(n)} aria-pressed={value === n}
          className={`py-2 rounded-lg border-2 text-sm ${value === n ? "border-purple-500 bg-purple-50 text-purple-700 font-semibold" : "border-gray-200 text-gray-600"}`}
          data-testid={`${testid}-${n}`}>
          {unit(n)}
        </button>
      ))}
    </div>
  );

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 via-purple-50 to-pink-50 px-4 py-8">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-lg p-6 space-y-5" data-testid="oauth-consent-page">
        <div className="mx-auto w-14 h-14 rounded-full bg-purple-100 flex items-center justify-center">
          <i className="fas fa-plug text-2xl text-purple-600" aria-hidden="true"></i>
        </div>

        {(isLoading || (!clientId && !error)) && !info && (
          <p className="text-center text-gray-500">{clientId ? tr("載入中...") : tr("缺少授權資料，請回到 Agent 重新連線。")}</p>
        )}

        {error && (
          <div className="text-center space-y-2">
            <h1 className="text-lg font-semibold text-gray-900">{tr("無法授權")}</h1>
            <p className="text-sm text-gray-600">{(error as Error).message}</p>
          </div>
        )}

        {info && (
          <>
            <div className="text-center space-y-1">
              <h1 className="text-xl font-bold text-gray-900">{tr("「{0}」想使用你的 AI 創意工坊帳號", { 0: info.clientName })}</h1>
              <p className="text-xs text-gray-500">{tr("名稱是 Agent 自己填的。授權後會回到：{0}", { 0: info.redirectLabel })}</p>
            </div>

            <ul className="text-sm text-gray-700 space-y-2 bg-gray-50 rounded-xl p-4">
              <li className="flex gap-2"><i className="fas fa-check text-green-600 mt-0.5" aria-hidden="true"></i>{tr("看你的角色庫、場景庫、作品庫和積分餘額")}</li>
              <li className="flex gap-2"><i className="fas fa-check text-green-600 mt-0.5" aria-hidden="true"></i>{tr("用你的積分生成和修改圖片、套圖、短影音、數位人、成片和漫劇（價格和網站相同）")}</li>
              <li className="flex gap-2"><i className="fas fa-times text-gray-400 mt-0.5" aria-hidden="true"></i>{tr("不能看到你的密碼、不能儲值或付款、不能代你發文")}</li>
            </ul>

            {!info.loggedIn ? (
              <div className="space-y-3">
                <button onClick={login} className="w-full py-3 rounded-xl bg-purple-600 text-white font-medium" data-testid="oauth-login">
                  {tr("登入後授權")}
                </button>
                <p className="text-xs text-center text-gray-500">{tr("還沒有帳號？登入頁可以免費註冊，註冊後會自動回到這裡。")}</p>
              </div>
            ) : !info.verified ? (
              <div className="space-y-3 text-center">
                <p className="text-sm text-gray-700">{tr("授權 Agent 前，請先完成 Email 認證（或改用 Google 登入）。")}</p>
                <Link href="/account" className="block w-full py-3 rounded-xl bg-purple-600 text-white font-medium">{tr("前往帳號頁認證 Email")}</Link>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-2">
                  <p className="text-sm font-medium text-gray-800">{tr("每次最多花多少積分")}</p>
                  {pick(info.creditChoices, credits ?? info.defaultCredits, setCredits, n => n === 0 ? tr("不限") : tr("{0} 積分", { 0: n }), "oauth-credits")}
                </div>
                <div className="space-y-2">
                  <p className="text-sm font-medium text-gray-800">{tr("每天最多生成幾張圖")}</p>
                  {pick(info.dailyImageChoices, daily ?? info.defaultDailyImages, setDaily, n => tr("{0} 張", { 0: n }), "oauth-daily")}
                </div>
                <p className="text-xs text-gray-500">{tr("以帳號 {0} 授權。之後可以在帳號頁「AI Agent 連線」隨時取消。", { 0: info.account ?? "" })}</p>
                <div className="grid grid-cols-2 gap-3">
                  <button onClick={() => decide(false)} disabled={submitting || leaving}
                    className="py-3 rounded-xl border font-medium text-gray-700 disabled:opacity-50" data-testid="oauth-deny">
                    {tr("拒絕")}
                  </button>
                  <button onClick={() => decide(true)} disabled={submitting || leaving}
                    className="py-3 rounded-xl bg-purple-600 text-white font-medium disabled:opacity-50" data-testid="oauth-approve">
                    {submitting || leaving ? tr("處理中...") : tr("允許")}
                  </button>
                </div>
                {failure && <p className="text-sm text-red-600 text-center">{failure}</p>}
                {leaving && <p className="text-xs text-center text-gray-500">{tr("正在回到 Agent，可以關閉這個分頁。")}</p>}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
