import { dateLocale, tr } from "@/lib/i18n";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";

// 帳號頁「AI Agent 連線」：顯示 MCP 網址與連線教學、已授權的 Agent、自己建立的權杖（明文只顯示一次）。

type Agent = {
  id: string; kind: "oauth" | "personal"; name: string; clientName: string | null; tokenPrefix: string | null;
  maxCreditsPerCall: number | null; dailyImageLimit: number | null; createdAt: string | null; lastUsedAt: string | null;
};
type AgentsInfo = { mcpUrl: string; agents: Agent[]; creditChoices: number[]; dailyImageChoices: number[]; maxPersonalTokens: number };

async function errorOf(res: Response) {
  try { return (await res.json()).error || tr("操作失敗，請稍後再試"); } catch { return tr("操作失敗，請稍後再試"); }
}

export function AgentConnectionsPanel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery<AgentsInfo>({
    queryKey: ["/api/account/agents"],
    queryFn: async () => {
      const res = await fetch("/api/account/agents", { credentials: "include" });
      if (!res.ok) throw new Error(await errorOf(res));
      return res.json();
    },
  });
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [credits, setCredits] = useState(0);
  const [daily, setDaily] = useState(50);
  const [busy, setBusy] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast({ title: tr("已複製") }); }
    catch { toast({ title: tr("複製失敗"), variant: "destructive" }); }
  };

  const revoke = async (a: Agent) => {
    if (!window.confirm(tr("確定要取消「{0}」的連線嗎？取消後它就不能再用你的帳號。", { 0: a.clientName ?? a.name }))) return;
    const res = await fetch(`/api/account/agents/${a.id}/revoke`, { method: "POST", credentials: "include" });
    if (!res.ok) { toast({ title: await errorOf(res), variant: "destructive" }); return; }
    toast({ title: tr("已取消連線") });
    queryClient.invalidateQueries({ queryKey: ["/api/account/agents"] });
  };

  const create = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/account/agents", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), max_credits_per_call: credits, daily_image_limit: daily }),
      });
      if (!res.ok) { toast({ title: await errorOf(res), variant: "destructive" }); return; }
      const body = await res.json();
      setNewToken(body.token);
      setShowCreate(false);
      setName("");
      queryClient.invalidateQueries({ queryKey: ["/api/account/agents"] });
    } finally {
      setBusy(false);
    }
  };

  const fmt = (d: string | null) => d ? new Date(d).toLocaleDateString(dateLocale()) : tr("還沒用過");

  if (isLoading) return <p className="text-sm text-slate-500">{tr("載入中...")}</p>;
  if (error || !data) return <p className="text-sm text-red-600">{(error as Error)?.message ?? tr("讀取失敗，請稍後再試。")}</p>;

  return (
    <div className="space-y-5" data-testid="agent-connections">
      <div className="space-y-2">
        <p className="text-sm text-slate-700">{tr("讓 Claude、ChatGPT 等 AI Agent 用你的帳號找素材、生圖、做短影音和漫劇，價格和網站相同。")}</p>
        <div className="flex items-center gap-2 bg-slate-50 rounded-xl px-3 py-2">
          <code className="flex-1 text-xs text-slate-800 break-all" data-testid="mcp-url">{data.mcpUrl}</code>
          <button onClick={() => copy(data.mcpUrl)} className="text-xs px-2.5 py-1 rounded-lg border border-slate-200 text-slate-700 whitespace-nowrap">{tr("複製網址")}</button>
        </div>
        <ol className="text-xs text-slate-600 list-decimal pl-5 space-y-1">
          <li>{tr("在 Agent 的「新增連接器／自訂 MCP」貼上這個網址。")}</li>
          <li>{tr("Agent 會打開本站的授權頁，登入後選好上限，按「允許」。")}</li>
          <li>{tr("完成後就能直接叫 Agent 幫你生成。要停用時，在下面按「取消連線」。")}</li>
        </ol>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-900">{tr("已連線的 Agent 與權杖")}</h3>
        {data.agents.length === 0 ? (
          <p className="text-sm text-slate-500">{tr("目前沒有任何連線。")}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {data.agents.map(a => (
              <li key={a.id} className="py-3 flex items-start gap-3 text-sm" data-testid={`agent-${a.id}`}>
                <i className={`fas ${a.kind === "oauth" ? "fa-robot" : "fa-key"} w-5 text-center text-slate-400 mt-0.5`} />
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-slate-900 truncate">{a.kind === "oauth" ? (a.clientName ?? a.name) : a.name}</p>
                  <p className="text-xs text-slate-500">
                    {a.kind === "oauth" ? tr("授權連線") : tr("權杖 {0}…", { 0: a.tokenPrefix ?? "" })}
                    {" · "}{a.maxCreditsPerCall ? tr("每次最多 {0} 積分", { 0: a.maxCreditsPerCall }) : tr("積分不限")}
                    {" · "}{tr("每天最多 {0} 張", { 0: a.dailyImageLimit ?? "—" })}
                  </p>
                  <p className="text-xs text-slate-400">{tr("建立於 {0} · 最後使用 {1}", { 0: fmt(a.createdAt), 1: fmt(a.lastUsedAt) })}</p>
                </div>
                <button onClick={() => revoke(a)} className="text-xs px-2.5 py-1 rounded-lg border border-red-200 text-red-600 whitespace-nowrap" data-testid={`agent-revoke-${a.id}`}>
                  {tr("取消連線")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {newToken && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2" data-testid="new-token">
          <p className="text-sm font-semibold text-amber-900">{tr("這組權杖只會顯示這一次，請現在複製保存")}</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 text-xs break-all text-slate-800">{newToken}</code>
            <button onClick={() => copy(newToken)} className="text-xs px-2.5 py-1 rounded-lg border border-amber-300 text-amber-900 whitespace-nowrap">{tr("複製")}</button>
          </div>
          <p className="text-xs text-amber-800">{tr("請把它放在 Agent 的環境變數，用 Authorization: Bearer 標頭帶上。不要貼到聊天或公開的地方。")}</p>
          <button onClick={() => setNewToken(null)} className="text-xs underline text-amber-900">{tr("我已保存")}</button>
        </div>
      )}

      <details className="text-sm" open={showCreate} onToggle={e => setShowCreate((e.target as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer text-slate-700 font-medium">{tr("進階：自己建立權杖（給 Claude Code、Codex 等用設定檔連線的工具）")}</summary>
        <div className="mt-3 space-y-3">
          <input value={name} onChange={e => setName(e.target.value)} maxLength={40} placeholder={tr("名稱，例如：我的 Claude Code")}
            className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" data-testid="token-name" />
          <div>
            <p className="text-xs text-slate-600 mb-1">{tr("每次最多花多少積分")}</p>
            <div className="grid grid-cols-2 gap-2">
              {data.creditChoices.map(n => (
                <button key={n} type="button" onClick={() => setCredits(n)} aria-pressed={credits === n}
                  className={`py-1.5 rounded-lg border-2 text-xs ${credits === n ? "border-indigo-500 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-600"}`}>{n === 0 ? tr("不限") : tr("{0} 積分", { 0: n })}</button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs text-slate-600 mb-1">{tr("每天最多生成幾張圖")}</p>
            <div className="grid grid-cols-3 gap-2">
              {data.dailyImageChoices.map(n => (
                <button key={n} type="button" onClick={() => setDaily(n)} aria-pressed={daily === n}
                  className={`py-1.5 rounded-lg border-2 text-xs ${daily === n ? "border-indigo-500 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-600"}`}>{tr("{0} 張", { 0: n })}</button>
              ))}
            </div>
          </div>
          <button onClick={create} disabled={busy || !name.trim()}
            className="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-medium disabled:opacity-50" data-testid="token-create">
            {busy ? tr("建立中...") : tr("建立權杖")}
          </button>
          <p className="text-[0.6875rem] text-slate-400">{tr("最多 {0} 組。需要先完成 Email 認證或用 Google 登入。", { 0: data.maxPersonalTokens })}</p>
        </div>
      </details>
    </div>
  );
}
