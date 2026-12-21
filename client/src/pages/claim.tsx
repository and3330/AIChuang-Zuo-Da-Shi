import { tr } from "@/lib/i18n";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useRoute } from "wouter";
import { useUser } from "@/hooks/use-user";
import { useSeo } from "@/hooks/use-seo";

// 掃碼領點數頁（/claim/:code）。沒登入也看得到活動內容；按「登入領取」會記住代碼，登入後自動回來。

export const PENDING_CLAIM_KEY = "pendingClaim";

type ClaimInfo = {
  name: string;
  credits: number;
  status: "open" | "expired" | "full" | "inactive";
  remaining: number;
  expiresAt: string | null;
  requireVerified: boolean;
  alreadyClaimed: boolean;
};

async function readError(res: Response): Promise<{ error: string; needVerify?: boolean; alreadyClaimed?: boolean }> {
  try { return await res.json(); } catch { return { error: tr("領取失敗，請稍後再試") }; }
}

export default function ClaimPage() {
  const [, params] = useRoute("/claim/:code");
  const code = params?.code ?? "";
  const { user } = useUser();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ credits: number; balance: number } | null>(null);
  const [failure, setFailure] = useState<{ error: string; needVerify?: boolean } | null>(null);

  useSeo({ title: tr("領取活動點數"), description: tr("掃碼領取 AI 創意工坊活動點數") });

  const { data: info, isLoading, error } = useQuery<ClaimInfo>({
    queryKey: ["/api/claim", code, user?.id ?? "guest"],
    queryFn: async () => {
      const res = await fetch(`/api/claim/${encodeURIComponent(code)}`, { credentials: "include" });
      if (!res.ok) throw new Error((await readError(res)).error);
      return res.json();
    },
    enabled: !!code,
    retry: false,
  });

  const login = () => {
    try { localStorage.setItem(PENDING_CLAIM_KEY, code); } catch { /* private mode */ }
    navigate("/login");
  };

  const claim = async () => {
    setSubmitting(true);
    setFailure(null);
    try {
      const res = await fetch(`/api/claim/${encodeURIComponent(code)}`, { method: "POST", credentials: "include" });
      if (!res.ok) {
        const body = await readError(res);
        setFailure({ error: body.error, needVerify: body.needVerify });
        if (body.alreadyClaimed) queryClient.invalidateQueries({ queryKey: ["/api/claim", code] });
        return;
      }
      const body = await res.json();
      setDone({ credits: body.credits, balance: body.newBalance });
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
    } finally {
      setSubmitting(false);
    }
  };

  const closedText: Record<Exclude<ClaimInfo["status"], "open">, string> = {
    expired: tr("活動已經結束了"),
    full: tr("點數已經被領完了"),
    inactive: tr("活動已經關閉"),
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 via-purple-50 to-pink-50 px-4">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-lg p-6 text-center space-y-4" data-testid="claim-page">
        <div className="mx-auto w-14 h-14 rounded-full bg-purple-100 flex items-center justify-center">
          <i className="fas fa-gift text-2xl text-purple-600" aria-hidden="true"></i>
        </div>

        {isLoading && <p className="text-gray-500">{tr("載入中...")}</p>}

        {error && (
          <>
            <h1 className="text-lg font-semibold text-gray-900">{tr("找不到這個活動")}</h1>
            <p className="text-sm text-gray-500">{tr("請確認 QR Code 是否正確，或向活動人員詢問。")}</p>
          </>
        )}

        {info && (
          <>
            <p className="text-sm text-gray-500">{info.name}</p>
            <h1 className="text-2xl font-bold text-gray-900">{tr("領取 {0} 積分", { 0: info.credits })}</h1>

            {done ? (
              <div className="space-y-3">
                <p className="text-green-700 font-medium">{tr("領取成功！已加入 {0} 積分", { 0: done.credits })}</p>
                <p className="text-sm text-gray-500">{tr("目前餘額：{0} 積分", { 0: done.balance })}</p>
                <Link href="/" className="block w-full py-3 rounded-xl bg-purple-600 text-white font-medium">
                  {tr("開始創作")}
                </Link>
              </div>
            ) : info.alreadyClaimed ? (
              <div className="space-y-3">
                <p className="text-gray-700">{tr("你已經領過這個活動的點數了")}</p>
                <Link href="/" className="block w-full py-3 rounded-xl border font-medium text-gray-700">{tr("開始創作")}</Link>
              </div>
            ) : info.status !== "open" ? (
              <p className="text-gray-700">{closedText[info.status]}</p>
            ) : !user ? (
              <div className="space-y-3">
                <button onClick={login} className="w-full py-3 rounded-xl bg-purple-600 text-white font-medium" data-testid="claim-login">
                  {tr("登入領取")}
                </button>
                <p className="text-xs text-gray-500">{tr("還沒有帳號？登入頁可以免費註冊，註冊後會自動回到這裡。")}</p>
              </div>
            ) : (
              <div className="space-y-3">
                <button
                  onClick={claim}
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-purple-600 text-white font-medium disabled:opacity-50"
                  data-testid="claim-submit"
                >
                  {submitting ? tr("領取中...") : tr("立即領取")}
                </button>
                {failure && (
                  <div className="text-sm text-red-600 space-y-2">
                    <p>{failure.error}</p>
                    {failure.needVerify && (
                      <Link href="/account" className="underline text-purple-700">{tr("前往帳號頁認證 Email")}</Link>
                    )}
                  </div>
                )}
              </div>
            )}

            {info.status === "open" && !done && !info.alreadyClaimed && (
              <p className="text-xs text-gray-400">{tr("剩餘 {0} 份 · 每個帳號限領一次", { 0: info.remaining })}</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
