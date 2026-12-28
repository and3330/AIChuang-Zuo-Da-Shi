import { tr, dateLocale } from "@/lib/i18n";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useUser } from "@/hooks/use-user";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useSeo } from "@/hooks/use-seo";
import { Link } from "wouter";
import { PartnerTokensPanel } from "@/components/PartnerTokensPanel";
import { NavigationHeader } from "@/components/AppNav";
import { LibraryAdminPanel } from "@/components/LibraryAdminPanel";
import { CostPanel } from "@/components/CostPanel";
import { ShowcaseAdminPanel } from "@/components/ShowcaseAdminPanel";
import { OrderStatsPanel } from "@/components/OrderStatsPanel";
import { ClaimCampaignsPanel } from "@/components/ClaimCampaignsPanel";

interface AdminUser {
  id: string;
  username: string;
  email: string;
  credits: number;
  isAdmin: boolean;
  isMember: boolean;
  isGold: boolean;
  createdAt: string;
  totalGenerations: number;
  totalCreditsUsed: number;
}

interface AdminStats {
  totalUsers: number;
  totalCreditsInCirculation: number;
  totalGenerations: number;
  totalCost: number;
  totalImages: number;
  totalVideos: number;
  completedImages: number;
  completedVideos: number;
  failedImages: number;
  failedVideos: number;
  imageCost: number;
  videoCost: number;
  imageCreditsUsed: number;
  videoCreditsUsed: number;
  totalCreditsUsed: number;
}

interface OrderRecord {
  id: string;
  userId: string;
  type: string;
  amount: number;
  balance: number;
  description: string | null;
  createdAt: string;
  paidAmount?: number | null;
  paidCurrency?: string | null;
  username: string;
  email: string;
}

interface GenerationRecord {
  id: string;
  userId: string;
  username: string;
  email: string;
  category: "image" | "video" | "story";
  sceneCount?: number;
  completedCount?: number;
  type: string;
  prompt: string;
  status: string;
  creditsUsed: number;
  duration?: number;
  createdAt: string;
  thumbnailUrl: string | null;
}

interface UserDetail {
  user: {
    id: string;
    username: string;
    email: string;
    credits: number;
    isAdmin: boolean;
    isMember: boolean;
    isGold: boolean;
    promptLibrary: boolean;
    isAiUniversity: boolean;
    birthDate: string | null;
    adultConfirmed: boolean;
    createdAt: string;
  };
  stats: {
    totalGenerations: number;
    totalCost: number;
    totalCreditsUsed: number;
  };
  transactions: Array<{
    id: string;
    type: string;
    amount: number;
    balance: number;
    description: string | null;
    createdAt: string;
  }>;
  imageGenerations: Array<{
    id: string;
    type: string;
    prompt: string;
    status: string;
    creditsUsed: number;
    createdAt: string;
    bunnyImageUrl: string | null;
    bunnyImageUrls: string[] | null;
  }>;
  videoGenerations: Array<{
    id: string;
    prompt: string;
    duration: number;
    status: string;
    creditsUsed: number;
    createdAt: string;
    bunnyVideoUrl: string | null;
  }>;
}

export default function AdminPage() {
  const { user } = useUser();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [creditAmount, setCreditAmount] = useState("");
  const [creditDescription, setCreditDescription] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [activeTab, setActiveTab] = useState<"users" | "orders" | "generations" | "chats" | "tokens" | "library" | "costs" | "showcase" | "claims">("users");
  const [orderSearch, setOrderSearch] = useState("");
  const [promptDialog, setPromptDialog] = useState<{ open: boolean; prompt: string; type: string }>({ open: false, prompt: "", type: "" });
  const [mediaDialog, setMediaDialog] = useState<{ open: boolean; url: string; type: "image" | "video" }>({ open: false, url: "", type: "image" });

  useSeo({
    title: tr("管理後台 - 系統管理 | AI 創意工坊"),
    description: tr("AI 創意工坊管理後台，管理用戶、調整積分、查看平台統計數據。"),
  });

  const { data: stats, isLoading: statsLoading } = useQuery<AdminStats>({
    queryKey: ["/api/admin/stats"],
    enabled: !!user?.isAdmin,
  });

  const { data: users, isLoading: usersLoading } = useQuery<AdminUser[]>({
    queryKey: ["/api/admin/users"],
    enabled: !!user?.isAdmin,
  });

  const { data: userDetail, isLoading: detailLoading } = useQuery<UserDetail>({
    queryKey: ["/api/admin/users", selectedUserId],
    enabled: !!selectedUserId && !!user?.isAdmin,
  });

  const { data: orders, isLoading: ordersLoading } = useQuery<OrderRecord[]>({
    queryKey: ["/api/admin/orders"],
    enabled: !!user?.isAdmin && activeTab === "orders",
  });

  const [genSearch, setGenSearch] = useState("");
  const [genFilter, setGenFilter] = useState<"all" | "image" | "video" | "story">("all");
  const { data: generations, isLoading: generationsLoading } = useQuery<GenerationRecord[]>({
    queryKey: ["/api/admin/generations"],
    enabled: !!user?.isAdmin && activeTab === "generations",
  });

  const [selectedChatUserId, setSelectedChatUserId] = useState<string | null>(null);
  const [chatReply, setChatReply] = useState("");
  const { data: chatList, isLoading: chatsLoading } = useQuery<{
    userId: string; username: string; email: string; lastMessage: string; lastMessageAt: string; unreadCount: number;
  }[]>({
    queryKey: ["/api/admin/chats"],
    enabled: !!user?.isAdmin && activeTab === "chats",
    refetchInterval: activeTab === "chats" ? 5000 : false,
  });
  const { data: chatMessages, isLoading: chatMessagesLoading } = useQuery<{
    id: string; userId: string; message: string; isAdmin: boolean; isRead: boolean; createdAt: string;
  }[]>({
    queryKey: ["/api/admin/chats", selectedChatUserId],
    enabled: !!selectedChatUserId && !!user?.isAdmin && activeTab === "chats",
    refetchInterval: activeTab === "chats" && selectedChatUserId ? 3000 : false,
  });

  const handleSendChatReply = async () => {
    if (!selectedChatUserId || !chatReply.trim()) return;
    try {
      await apiRequest("POST", `/api/admin/chats/${selectedChatUserId}/reply`, {
        message: chatReply.trim(),
      });
      setChatReply("");
      queryClient.invalidateQueries({ queryKey: ["/api/admin/chats", selectedChatUserId] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/chats"] });
    } catch (err: any) {
      toast({ title: tr("錯誤"), description: err?.message || tr("回覆失敗"), variant: "destructive" });
    }
  };

  const handleSetTier = async (tier: "none" | "member" | "gold") => {
    if (!selectedUserId) return;
    try {
      await apiRequest("PATCH", `/api/admin/users/${selectedUserId}/membership`, { tier });
      toast({ title: tr("成功"), description: tr("會員階級已改為{0}", { 0: tier === "gold" ? "黃金會員" : tier === "member" ? "正式會員" : "未開通" }) });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users", selectedUserId] });
    } catch (err: any) {
      toast({ title: tr("錯誤"), description: err?.message || tr("操作失敗"), variant: "destructive" });
    }
  };

  const handleSetAccess = async (patch: { promptLibrary?: boolean; isAiUniversity?: boolean }) => {
    if (!selectedUserId) return;
    try {
      await apiRequest("PATCH", `/api/admin/users/${selectedUserId}/access`, patch);
      toast({ title: tr("成功"), description: tr("權限已更新") });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users", selectedUserId] });
    } catch (err: any) {
      toast({ title: tr("錯誤"), description: err?.message || tr("操作失敗"), variant: "destructive" });
    }
  };

  const handleAdjustCredits = async () => {
    if (!selectedUserId || !creditAmount) return;
    const amount = parseInt(creditAmount);
    if (isNaN(amount) || amount === 0) {
      toast({ title: tr("錯誤"), description: tr("請輸入有效的積分數量"), variant: "destructive" });
      return;
    }
    try {
      await apiRequest("POST", `/api/admin/users/${selectedUserId}/credits`, {
        amount,
        description: creditDescription || undefined,
      });
      toast({ title: tr("成功"), description: tr("已{0} {1} 積分", { 0: amount > 0 ? tr("加值") : tr("扣除"), 1: Math.abs(amount) }) });
      setCreditAmount("");
      setCreditDescription("");
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users", selectedUserId] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/stats"] });
    } catch (err: any) {
      toast({ title: tr("錯誤"), description: err?.message || tr("操作失敗"), variant: "destructive" });
    }
  };

  if (!user?.isAdmin) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <Card className="w-full max-w-md">
          <CardContent className="pt-6 text-center">
            <i className="fas fa-lock text-4xl text-gray-300 mb-4"></i>
            <p className="text-gray-500">{tr("您沒有管理員權限")}</p>
            <Link href="/">
              <Button className="mt-4">{tr("返回首頁")}</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const filteredUsers = users?.filter(
    (u) =>
      u.username.toLowerCase().includes(searchTerm.toLowerCase()) ||
      u.email.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const getTypeBadge = (type: string) => {
    switch (type) {
      case "topup":
        return <span className="px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700">{tr("充值")}</span>;
      case "consume":
        return <span className="px-2 py-0.5 text-xs rounded-full bg-red-100 text-red-700">{tr("消費")}</span>;
      case "refund":
        return <span className="px-2 py-0.5 text-xs rounded-full bg-blue-100 text-blue-700">{tr("退款")}</span>;
      default:
        return <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-700">{type}</span>;
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "completed":
        return <span className="px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700">{tr("完成")}</span>;
      case "pending":
      case "processing":
        return <span className="px-2 py-0.5 text-xs rounded-full bg-yellow-100 text-yellow-700">{tr("處理中")}</span>;
      case "failed":
        return <span className="px-2 py-0.5 text-xs rounded-full bg-red-100 text-red-700">{tr("失敗")}</span>;
      default:
        return <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-700">{status}</span>;
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <NavigationHeader />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex gap-2 mb-6 flex-wrap">
          <button
            onClick={() => setActiveTab("users")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "users"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
          >
            <i className="fas fa-users mr-2"></i>{tr("用戶管理")}
          </button>
          <button
            onClick={() => setActiveTab("orders")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "orders"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
          >
            <i className="fas fa-shopping-cart mr-2"></i>{tr("訂單管理")}
          </button>
          <button
            onClick={() => setActiveTab("generations")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "generations"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
          >
            <i className="fas fa-stream mr-2"></i>{tr("生成紀錄")}
          </button>
          <button
            onClick={() => setActiveTab("tokens")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "tokens"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
            data-testid="tab-partner-tokens"
          >
            <i className="fas fa-key mr-2"></i>{tr("對外 API")}
          </button>
          <button
            onClick={() => setActiveTab("library")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "library"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
            data-testid="tab-library"
          >
            <i className="fas fa-images mr-2"></i>{tr("素材圖庫")}
          </button>
          <button
            onClick={() => setActiveTab("costs")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "costs"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
            data-testid="tab-costs"
          >
            <i className="fas fa-coins mr-2"></i>{tr("成本")}
          </button>
          <button
            onClick={() => setActiveTab("showcase")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "showcase"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
            data-testid="admin-tab-showcase"
          >
            <i className="fas fa-globe mr-2"></i>{tr("作品牆")}
          </button>
          <button
            onClick={() => setActiveTab("claims")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "claims"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
            data-testid="admin-tab-claims"
          >
            <i className="fas fa-qrcode mr-2"></i>{tr("掃碼領點數")}
          </button>
          <button
            onClick={() => setActiveTab("chats")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all relative ${
              activeTab === "chats"
                ? "bg-purple-600 text-white shadow-sm"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
          >
            <i className="fas fa-comments mr-2"></i>{tr("客服對話")}
            {chatList && chatList.reduce((sum, c) => sum + c.unreadCount, 0) > 0 && (
              <span className="absolute -top-1 -right-1 w-5 h-5 bg-red-500 rounded-full text-white text-[0.625rem] flex items-center justify-center font-bold">
                {chatList.reduce((sum, c) => sum + c.unreadCount, 0)}
              </span>
            )}
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 mb-8">
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center">
                  <i className="fas fa-users text-blue-600"></i>
                </div>
                <div>
                  <p className="text-sm text-gray-500">{tr("總用戶數")}</p>
                  <p className="text-2xl font-bold">{statsLoading ? "..." : stats?.totalUsers || 0}</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-yellow-100 rounded-lg flex items-center justify-center">
                  <i className="fas fa-coins text-yellow-600"></i>
                </div>
                <div>
                  <p className="text-sm text-gray-500">{tr("流通積分")}</p>
                  <p className="text-2xl font-bold">{statsLoading ? "..." : stats?.totalCreditsInCirculation || 0}</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-purple-100 rounded-lg flex items-center justify-center">
                  <i className="fas fa-image text-purple-600"></i>
                </div>
                <div>
                  <p className="text-sm text-gray-500">{tr("圖片生成")}</p>
                  <p className="text-2xl font-bold">{statsLoading ? "..." : stats?.completedImages || 0} <span className="text-sm font-normal text-gray-400">{tr("/ {0} 次", { 0: stats?.totalImages || 0 })}</span></p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-indigo-100 rounded-lg flex items-center justify-center">
                  <i className="fas fa-video text-indigo-600"></i>
                </div>
                <div>
                  <p className="text-sm text-gray-500">{tr("影片生成")}</p>
                  <p className="text-2xl font-bold">{statsLoading ? "..." : stats?.completedVideos || 0} <span className="text-sm font-normal text-gray-400">{tr("/ {0} 次", { 0: stats?.totalVideos || 0 })}</span></p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-green-100 rounded-lg flex items-center justify-center">
                  <i className="fas fa-dollar-sign text-green-600"></i>
                </div>
                <div>
                  <p className="text-sm text-gray-500">{tr("API 總成本")}</p>
                  <p className="text-2xl font-bold">${statsLoading ? "..." : (stats?.totalCost || 0).toFixed(2)}</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-orange-100 rounded-lg flex items-center justify-center">
                  <i className="fas fa-fire text-orange-600"></i>
                </div>
                <div>
                  <p className="text-sm text-gray-500">{tr("已消耗積分")}</p>
                  <p className="text-2xl font-bold">{statsLoading ? "..." : stats?.totalCreditsUsed || 0}</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center">
                  <i className="fas fa-chart-line text-emerald-600"></i>
                </div>
                <div>
                  <p className="text-sm text-gray-500">{tr("利潤（TWD）")}</p>
                  {statsLoading || ordersLoading ? (
                    <p className="text-2xl font-bold">...</p>
                  ) : (
                    (() => {
                      const stripeRevenue = orders?.filter(o => /Stripe|Airwallex/.test(o.description ?? "")).reduce((sum, o) => sum + o.amount, 0) || 0;
                      const apiCostTwd = (stats?.totalCost || 0) * 32;
                      const profit = stripeRevenue - apiCostTwd;
                      return (
                        <div>
                          <p className={`text-2xl font-bold ${profit >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                            ${profit.toFixed(0)}
                          </p>
                          <p className="text-xs text-gray-400">{tr("收入 ${0} - 成本 ${1}", { 0: stripeRevenue, 1: apiCostTwd.toFixed(0) })}</p>
                        </div>
                      );
                    })()
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {!statsLoading && stats && (
          <Card>
            <CardContent className="pt-6">
              <h3 className="text-sm font-semibold text-gray-700 mb-4 flex items-center gap-2">
                <i className="fas fa-chart-bar text-blue-500"></i>
                {tr("詳細成本明細")}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-purple-50 rounded-lg p-4">
                  <p className="text-sm font-medium text-purple-700 mb-2">{tr("圖片生成")}</p>
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between"><span className="text-gray-600">{tr("成功")}</span><span className="font-medium">{tr("{0} 張", { 0: stats.completedImages })}</span></div>
                    <div className="flex justify-between"><span className="text-gray-600">{tr("失敗")}</span><span className="font-medium text-red-500">{tr("{0} 次", { 0: stats.failedImages })}</span></div>
                    <div className="flex justify-between"><span className="text-gray-600">{tr("消耗積分")}</span><span className="font-medium">{tr("{0} 積分", { 0: stats.imageCreditsUsed })}</span></div>
                    <div className="flex justify-between border-t pt-1 mt-1"><span className="text-gray-600">{tr("API 成本")}</span><span className="font-bold text-green-700">${stats.imageCost.toFixed(2)} USD</span></div>
                    <div className="text-[0.625rem] text-gray-400 text-right">{tr("圖片成本以 USD 計算")}</div>
                  </div>
                </div>
                <div className="bg-indigo-50 rounded-lg p-4">
                  <p className="text-sm font-medium text-indigo-700 mb-2">{tr("影片生成")}</p>
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between"><span className="text-gray-600">{tr("成功")}</span><span className="font-medium">{tr("{0} 部", { 0: stats.completedVideos })}</span></div>
                    <div className="flex justify-between"><span className="text-gray-600">{tr("失敗")}</span><span className="font-medium text-red-500">{tr("{0} 次", { 0: stats.failedVideos })}</span></div>
                    <div className="flex justify-between"><span className="text-gray-600">{tr("消耗積分")}</span><span className="font-medium">{tr("{0} 積分", { 0: stats.videoCreditsUsed })}</span></div>
                    <div className="flex justify-between border-t pt-1 mt-1"><span className="text-gray-600">{tr("API 成本")}</span><span className="font-bold text-green-700">NT${stats.videoCost.toFixed(2)}</span></div>
                    <div className="text-[0.625rem] text-gray-400 text-right">{tr("影片成本：720P 5.5/秒、1080P 11/秒（TWD）")}</div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {activeTab === "library" && <LibraryAdminPanel />}

        {activeTab === "costs" && <CostPanel />}

        {activeTab === "showcase" && <ShowcaseAdminPanel />}

        {activeTab === "claims" && <ClaimCampaignsPanel />}

        {activeTab === "tokens" && (
          <PartnerTokensPanel users={(users ?? []).map((u: any) => ({ id: u.id, username: u.username, email: u.email ?? null, credits: u.credits ?? 0 }))} />
        )}

        {activeTab === "orders" && <OrderStatsPanel orders={orders ?? []} />}

        {activeTab === "orders" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <i className="fas fa-shopping-cart text-green-500"></i>
                {tr("付費訂單記錄")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="mb-4">
                <Input
                  placeholder={tr("搜尋用戶名稱、電子郵件或說明...")}
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  className="text-sm"
                />
              </div>
              {ordersLoading ? (
                <div className="text-center py-8 text-gray-400">
                  <i className="fas fa-spinner fa-spin text-2xl mb-2"></i>
                  <p>{tr("載入中...")}</p>
                </div>
              ) : !orders || orders.length === 0 ? (
                <div className="text-center py-12 text-gray-400">
                  <i className="fas fa-receipt text-4xl mb-3"></i>
                  <p>{tr("尚無付費訂單記錄")}</p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                    <div className="p-3 bg-green-50 rounded-lg text-center">
                      <p className="text-xs text-gray-500">{tr("總訂單數")}</p>
                      <p className="text-xl font-bold text-green-600">{orders.length}</p>
                    </div>
                    <div className="p-3 bg-yellow-50 rounded-lg text-center">
                      <p className="text-xs text-gray-500">{tr("總充值積分")}</p>
                      <p className="text-xl font-bold text-yellow-600">
                        {orders.reduce((sum, o) => sum + o.amount, 0)}
                      </p>
                    </div>
                    <div className="p-3 bg-blue-50 rounded-lg text-center">
                      <p className="text-xs text-gray-500">{tr("線上付款（Stripe＋Airwallex）")}</p>
                      <p className="text-xl font-bold text-blue-600">
                        {orders.filter(o => /Stripe|Airwallex/.test(o.description ?? "")).length}
                      </p>
                    </div>
                    <div className="p-3 bg-purple-50 rounded-lg text-center">
                      <p className="text-xs text-gray-500">{tr("總收入（TWD）")}</p>
                      <p className="text-xl font-bold text-purple-600">
                        ${orders.filter(o => /Stripe|Airwallex/.test(o.description ?? "")).reduce((sum, o) => sum + o.amount, 0)}
                      </p>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-gray-50">
                          <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("時間")}</th>
                          <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("用戶")}</th>
                          <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("電子郵件")}</th>
                          <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("來源")}</th>
                          <th className="text-right px-3 py-2 font-medium text-gray-600">{tr("金額（積分）")}</th>
                          <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("說明")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orders
                          .filter(o => {
                            if (!orderSearch) return true;
                            const s = orderSearch.toLowerCase();
                            return (
                              (o.username || "").toLowerCase().includes(s) ||
                              (o.email || "").toLowerCase().includes(s) ||
                              (o.description || "").toLowerCase().includes(s)
                            );
                          })
                          .map((order) => (
                          <tr key={order.id} className="border-b hover:bg-gray-50">
                            <td className="px-3 py-2 text-gray-500 text-xs whitespace-nowrap">
                              {new Date(order.createdAt).toLocaleString(dateLocale())}
                            </td>
                            <td className="px-3 py-2 font-medium text-sm">{order.username || "-"}</td>
                            <td className="px-3 py-2 text-gray-500 text-xs">{order.email || "-"}</td>
                            <td className="px-3 py-2">
                              {/Stripe|Airwallex/.test(order.description ?? "") ? (
                                <span className="px-2 py-0.5 text-xs rounded-full bg-blue-100 text-blue-700">{tr("{0} 付款", { 0: order.description?.startsWith("Airwallex") ? "Airwallex" : "Stripe" })}</span>
                              ) : order.description?.includes("管理員") ? (
                                <span className="px-2 py-0.5 text-xs rounded-full bg-orange-100 text-orange-700">{tr("管理員調整")}</span>
                              ) : order.description?.includes("歡迎") || order.description?.includes("注册") ? (
                                <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-600">{tr("註冊贈送")}</span>
                              ) : (
                                <span className="px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700">{tr("手動充值")}</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-bold text-green-600">+{order.amount}</td>
                            <td className="px-3 py-2 text-gray-500 text-xs max-w-[200px] truncate">
                              {order.description || "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        )}

        {activeTab === "chats" && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-1">
              <Card>
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <i className="fas fa-comments text-purple-500"></i>
                    {tr("對話列表")}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {chatsLoading ? (
                    <div className="text-center py-8 text-gray-400">
                      <i className="fas fa-spinner fa-spin text-2xl mb-2"></i>
                      <p>{tr("載入中...")}</p>
                    </div>
                  ) : !chatList || chatList.length === 0 ? (
                    <div className="text-center py-12 text-gray-400">
                      <i className="fas fa-inbox text-4xl mb-3"></i>
                      <p>{tr("尚無對話記錄")}</p>
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[600px] overflow-y-auto">
                      {chatList.map((chat) => (
                        <button
                          key={chat.userId}
                          onClick={() => setSelectedChatUserId(chat.userId)}
                          className={`w-full text-left p-3 rounded-lg border transition-all ${
                            selectedChatUserId === chat.userId
                              ? "border-purple-500 bg-purple-50"
                              : "border-gray-200 hover:border-purple-200 hover:bg-gray-50"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-sm flex items-center gap-2">
                                {chat.username}
                                {chat.unreadCount > 0 && (
                                  <span className="px-1.5 py-0.5 text-[0.625rem] bg-red-500 text-white rounded-full font-bold">
                                    {chat.unreadCount}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-gray-400 mt-0.5 truncate">{chat.email}</div>
                              <div className="text-xs text-gray-500 mt-1 truncate">{chat.lastMessage}</div>
                            </div>
                            <div className="text-[0.625rem] text-gray-400 whitespace-nowrap ml-2">
                              {chat.lastMessageAt ? new Date(chat.lastMessageAt).toLocaleString(dateLocale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            <div className="lg:col-span-2">
              {!selectedChatUserId ? (
                <Card>
                  <CardContent className="pt-6">
                    <div className="text-center py-16 text-gray-400">
                      <i className="fas fa-comment-dots text-5xl mb-4"></i>
                      <p>{tr("請從左側選擇一個對話查看詳情")}</p>
                    </div>
                  </CardContent>
                </Card>
              ) : (
                <Card className="flex flex-col" style={{ height: "650px" }}>
                  <CardHeader className="shrink-0 border-b">
                    <CardTitle className="text-lg flex items-center gap-2">
                      <i className="fas fa-user text-purple-500"></i>
                      {chatList?.find(c => c.userId === selectedChatUserId)?.username || tr("用戶")} {tr("的對話")}
                      <span className="text-xs text-gray-400 font-normal">
                        {chatList?.find(c => c.userId === selectedChatUserId)?.email}
                      </span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="flex-1 overflow-y-auto py-4 px-4 space-y-3 bg-gray-50">
                    {chatMessagesLoading ? (
                      <div className="text-center py-8 text-gray-400">
                        <i className="fas fa-spinner fa-spin text-2xl"></i>
                      </div>
                    ) : !chatMessages || chatMessages.length === 0 ? (
                      <div className="text-center py-8 text-gray-400">
                        <p className="text-sm">{tr("尚無對話訊息")}</p>
                      </div>
                    ) : (
                      chatMessages.map((msg) => (
                        <div key={msg.id} className={`flex ${msg.isAdmin ? "justify-end" : "justify-start"}`}>
                          <div className={`max-w-[75%] px-3 py-2 rounded-2xl text-sm whitespace-pre-line leading-relaxed ${
                            msg.isAdmin
                              ? "bg-gradient-to-r from-purple-600 to-blue-600 text-white rounded-tr-sm"
                              : "bg-white text-gray-800 rounded-tl-sm shadow-sm border border-gray-100"
                          }`}>
                            {msg.message}
                            <div className={`text-[0.625rem] mt-1 ${msg.isAdmin ? "text-white/60" : "text-gray-400"}`}>
                              {new Date(msg.createdAt).toLocaleString(dateLocale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </CardContent>
                  <div className="shrink-0 px-4 py-3 border-t bg-white flex gap-2">
                    <Input
                      value={chatReply}
                      onChange={(e) => setChatReply(e.target.value)}
                      placeholder={tr("輸入回覆訊息...")}
                      className="text-sm flex-1"
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSendChatReply();
                        }
                      }}
                    />
                    <Button
                      onClick={handleSendChatReply}
                      disabled={!chatReply.trim()}
                      className="bg-purple-600 hover:bg-purple-700 text-white"
                    >
                      <i className="fas fa-paper-plane mr-1"></i>{tr("發送")}
                    </Button>
                  </div>
                </Card>
              )}
            </div>
          </div>
        )}

        {activeTab === "generations" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <i className="fas fa-stream text-purple-500"></i>
                {tr("全站生成紀錄")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col sm:flex-row gap-3 mb-4">
                <Input
                  placeholder={tr("搜尋用戶名稱、電子郵件或提示詞...")}
                  value={genSearch}
                  onChange={(e) => setGenSearch(e.target.value)}
                  className="text-sm flex-1"
                />
                <div className="flex gap-2">
                  <button
                    onClick={() => setGenFilter("all")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      genFilter === "all" ? "bg-purple-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                    }`}
                  >
                    {tr("全部")}
                  </button>
                  <button
                    onClick={() => setGenFilter("image")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      genFilter === "image" ? "bg-purple-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                    }`}
                  >
                    <i className="fas fa-image mr-1"></i>{tr("圖片")}
                  </button>
                  <button
                    onClick={() => setGenFilter("video")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      genFilter === "video" ? "bg-purple-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                    }`}
                  >
                    <i className="fas fa-video mr-1"></i>{tr("影片")}
                  </button>
                  <button
                    onClick={() => setGenFilter("story")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      genFilter === "story" ? "bg-purple-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                    }`}
                  >
                    <i className="fas fa-book-open mr-1"></i>{tr("故事")}
                  </button>
                </div>
              </div>
              {generationsLoading ? (
                <div className="text-center py-8 text-gray-400">
                  <i className="fas fa-spinner fa-spin text-2xl mb-2"></i>
                  <p>{tr("載入中...")}</p>
                </div>
              ) : !generations || generations.length === 0 ? (
                <div className="text-center py-12 text-gray-400">
                  <i className="fas fa-history text-4xl mb-3"></i>
                  <p>{tr("尚無生成紀錄")}</p>
                </div>
              ) : (() => {
                const filtered = generations
                  .filter(g => genFilter === "all" || g.category === genFilter)
                  .filter(g => {
                    if (!genSearch) return true;
                    const s = genSearch.toLowerCase();
                    return (
                      g.username.toLowerCase().includes(s) ||
                      g.email.toLowerCase().includes(s) ||
                      g.prompt.toLowerCase().includes(s)
                    );
                  });
                return (
                  <>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                      <div className="p-3 bg-purple-50 rounded-lg text-center">
                        <p className="text-xs text-gray-500">{tr("總紀錄數")}</p>
                        <p className="text-xl font-bold text-purple-600">{filtered.length}</p>
                      </div>
                      <div className="p-3 bg-green-50 rounded-lg text-center">
                        <p className="text-xs text-gray-500">{tr("成功")}</p>
                        <p className="text-xl font-bold text-green-600">{filtered.filter(g => g.status === "completed").length}</p>
                      </div>
                      <div className="p-3 bg-yellow-50 rounded-lg text-center">
                        <p className="text-xs text-gray-500">{tr("處理中")}</p>
                        <p className="text-xl font-bold text-yellow-600">{filtered.filter(g => g.status === "pending" || g.status === "processing" || g.status === "generating").length}</p>
                      </div>
                      <div className="p-3 bg-red-50 rounded-lg text-center">
                        <p className="text-xs text-gray-500">{tr("失敗")}</p>
                        <p className="text-xl font-bold text-red-600">{filtered.filter(g => g.status === "failed").length}</p>
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b bg-gray-50">
                            <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("時間")}</th>
                            <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("用戶")}</th>
                            <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("類型")}</th>
                            <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("提示詞")}</th>
                            <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("狀態")}</th>
                            <th className="text-right px-3 py-2 font-medium text-gray-600">{tr("積分")}</th>
                            <th className="text-center px-3 py-2 font-medium text-gray-600">{tr("預覽")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filtered.slice(0, 100).map((g) => (
                            <tr key={`${g.category}-${g.id}`} className="border-b hover:bg-gray-50">
                              <td className="px-3 py-2 text-gray-500 text-xs whitespace-nowrap">
                                {new Date(g.createdAt).toLocaleString(dateLocale())}
                              </td>
                              <td className="px-3 py-2">
                                <div className="text-sm font-medium">{g.username}</div>
                                <div className="text-[0.625rem] text-gray-400">{g.email}</div>
                              </td>
                              <td className="px-3 py-2">
                                {g.category === "image" ? (
                                  <span className="px-2 py-0.5 text-xs rounded-full bg-purple-100 text-purple-700">
                                    {g.type === "text-to-image" ? tr("文字生圖") : tr("圖片編輯")}
                                  </span>
                                ) : g.category === "story" ? (
                                  <span className="px-2 py-0.5 text-xs rounded-full bg-emerald-100 text-emerald-700">
                                    {(g as any).type || tr("故事")}
                                    {(g as any).completedCount != null && <span className="ml-1 text-gray-400">({(g as any).completedCount}/{(g as any).sceneCount})</span>}
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 text-xs rounded-full bg-indigo-100 text-indigo-700">
                                    {tr("影片 {0}秒", { 0: (g as any).duration || 5 })}
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-gray-600 text-xs max-w-[200px]">
                                <span
                                  className="cursor-pointer hover:text-purple-600 hover:underline truncate block"
                                  title={tr("點擊查看完整提示詞")}
                                  onClick={() => setPromptDialog({
                                    open: true,
                                    prompt: g.prompt,
                                    type: g.category === "image" ? (g.type === "text-to-image" ? tr("文字生圖") : tr("圖片編輯")) :
                                           g.category === "story" ? (g as any).type :
                                           tr("影片 {0}秒", { 0: (g as any).duration || 5 })
                                  })}
                                >
                                  {g.prompt}
                                </span>
                              </td>
                              <td className="px-3 py-2">{getStatusBadge(g.status)}</td>
                              <td className="px-3 py-2 text-right font-medium">{g.creditsUsed}</td>
                              <td className="px-3 py-2">
                                {g.thumbnailUrl ? (
                                  g.category === "video" ? (
                                    <div
                                      className="w-10 h-10 bg-gray-100 rounded flex items-center justify-center cursor-pointer hover:bg-gray-200 transition-colors"
                                      onClick={() => setMediaDialog({ open: true, url: g.thumbnailUrl!, type: "video" })}
                                    >
                                      <i className="fas fa-play text-xs text-purple-600"></i>
                                    </div>
                                  ) : (
                                    <img
                                      src={g.thumbnailUrl}
                                      alt={tr("生成結果")}
                                      className="w-10 h-10 object-cover rounded cursor-pointer hover:opacity-80 transition-opacity"
                                      onClick={() => setMediaDialog({ open: true, url: g.thumbnailUrl!, type: "image" })}
                                    />
                                  )
                                ) : (
                                  <div className="w-10 h-10 bg-gray-50 rounded flex items-center justify-center">
                                    <i className="fas fa-minus text-xs text-gray-300"></i>
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {filtered.length > 100 && (
                      <p className="text-center text-xs text-gray-400 mt-4">{tr("僅顯示最近 100 筆紀錄")}</p>
                    )}
                  </>
                );
              })()}
            </CardContent>
          </Card>
        )}

        {activeTab === "users" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-1">
            <Card>
              <CardHeader>
                <CardTitle className="text-lg flex items-center gap-2">
                  <i className="fas fa-users text-gray-500"></i>
                  {tr("用戶列表")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="mb-4">
                  <Input
                    placeholder={tr("搜尋用戶名稱或電子郵件...")}
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="text-sm"
                  />
                </div>
                {usersLoading ? (
                  <div className="text-center py-8 text-gray-400">
                    <i className="fas fa-spinner fa-spin text-2xl mb-2"></i>
                    <p>{tr("載入中...")}</p>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[600px] overflow-y-auto">
                    {filteredUsers?.map((u) => (
                      <button
                        key={u.id}
                        onClick={() => setSelectedUserId(u.id)}
                        className={`w-full text-left p-3 rounded-lg border transition-all ${
                          selectedUserId === u.id
                            ? "border-purple-500 bg-purple-50"
                            : "border-gray-200 hover:border-purple-200 hover:bg-gray-50"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="font-medium text-sm flex items-center gap-2">
                              {u.username}
                              {u.isAdmin && (
                                <span className="px-1.5 py-0.5 text-[0.625rem] bg-red-100 text-red-700 rounded">{tr("管理員")}</span>
                              )}
                              {u.isGold ? (
                                <span className="px-1.5 py-0.5 text-[0.625rem] bg-amber-100 text-amber-800 rounded">{tr("黃金")}</span>
                              ) : u.isMember ? (
                                <span className="px-1.5 py-0.5 text-[0.625rem] bg-indigo-100 text-indigo-700 rounded">{tr("會員")}</span>
                              ) : null}
                            </div>
                            <div className="text-xs text-gray-400 mt-0.5">{u.email}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-sm font-semibold text-yellow-600">
                              <i className="fas fa-coins mr-1"></i>{u.credits}
                            </div>
                            <div className="text-[0.625rem] text-gray-400">{tr("{0} 次生成", { 0: u.totalGenerations })}</div>
                          </div>
                        </div>
                      </button>
                    ))}
                    {filteredUsers?.length === 0 && (
                      <p className="text-center text-gray-400 py-4 text-sm">{tr("沒有找到用戶")}</p>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="lg:col-span-2">
            {!selectedUserId ? (
              <Card>
                <CardContent className="pt-6">
                  <div className="text-center py-16 text-gray-400">
                    <i className="fas fa-user-circle text-5xl mb-4"></i>
                    <p>{tr("請從左側選擇一個用戶查看詳情")}</p>
                  </div>
                </CardContent>
              </Card>
            ) : detailLoading ? (
              <Card>
                <CardContent className="pt-6">
                  <div className="text-center py-16 text-gray-400">
                    <i className="fas fa-spinner fa-spin text-3xl mb-2"></i>
                    <p>{tr("載入用戶資料中...")}</p>
                  </div>
                </CardContent>
              </Card>
            ) : userDetail ? (
              <div className="space-y-6">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg flex items-center gap-2">
                      <i className="fas fa-user text-purple-500"></i>
                      {userDetail.user.username} {tr("的資料")}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                      <div className="p-3 bg-gray-50 rounded-lg">
                        <p className="text-xs text-gray-500">{tr("電子郵件")}</p>
                        <p className="text-sm font-medium truncate">{userDetail.user.email}</p>
                      </div>
                      <div className="p-3 bg-yellow-50 rounded-lg">
                        <p className="text-xs text-gray-500">{tr("目前積分")}</p>
                        <p className="text-sm font-bold text-yellow-600">{userDetail.user.credits}</p>
                      </div>
                      <div className="p-3 bg-purple-50 rounded-lg">
                        <p className="text-xs text-gray-500">{tr("總生成次數")}</p>
                        <p className="text-sm font-bold text-purple-600">{userDetail.stats.totalGenerations}</p>
                      </div>
                      <div className="p-3 bg-blue-50 rounded-lg">
                        <p className="text-xs text-gray-500">{tr("累計消耗積分")}</p>
                        <p className="text-sm font-bold text-blue-600">{userDetail.stats.totalCreditsUsed}</p>
                      </div>
                    </div>

                    <div className="border-t pt-4 mb-4" data-testid="admin-membership">
                      <h4 className="text-sm font-medium mb-3">
                        <i className="fas fa-crown mr-1 text-amber-500"></i>{tr("會員階級")}
                      </h4>
                      <div className="flex flex-wrap gap-2">
                        {([["none", tr("未開通")], ["member", tr("正式會員")], ["gold", tr("黃金會員")]] as const).map(([tier, label]) => {
                          const current = userDetail.user.isGold ? "gold" : userDetail.user.isMember ? "member" : "none";
                          return (
                            <button key={tier} onClick={() => handleSetTier(tier)} disabled={current === tier}
                              className={`px-4 py-2 rounded-lg border text-sm ${current === tier ? "border-amber-400 bg-amber-50 text-amber-900 font-semibold" : "border-gray-200 text-gray-600 hover:border-amber-300"}`}
                              data-testid={`admin-tier-${tier}`}>
                              {label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-xs text-gray-500 mt-2">
                        {tr("生日：{0}・年滿 18 歲並同意條款：{1}。", { 0: userDetail.user.birthDate ?? tr("未設定"), 1: userDetail.user.adultConfirmed ? tr("已確認") : tr("尚未確認") })}
                        {tr("黃金會員要本人在帳戶設定打開「內容審查限制」的開關（Email 認證、真實姓名、同意條款）後，黃金專區才會開啟；手動設定不會收費，也不會增減積分。")}
                      </p>
                    </div>
                    <div className="border-t pt-4 mb-4" data-testid="admin-access">
                      <h4 className="text-sm font-medium mb-3">
                        <i className="fas fa-book-open mr-1 text-indigo-500"></i>{tr("提示詞模組庫")}
                      </h4>
                      <div className="flex flex-wrap gap-2">
                        <button onClick={() => handleSetAccess({ promptLibrary: !userDetail.user.promptLibrary })} aria-pressed={userDetail.user.promptLibrary}
                          className={`px-4 py-2 rounded-lg border text-sm ${userDetail.user.promptLibrary ? "border-indigo-500 bg-indigo-50 text-indigo-900 font-semibold" : "border-gray-200 text-gray-600 hover:border-indigo-300"}`}
                          data-testid="admin-access-prompt-library">
                          {userDetail.user.promptLibrary ? tr("模組庫：已開通（按一下關閉）") : tr("模組庫：未開通（按一下開通）")}
                        </button>
                        <button onClick={() => handleSetAccess({ isAiUniversity: !userDetail.user.isAiUniversity })} aria-pressed={userDetail.user.isAiUniversity}
                          className={`px-4 py-2 rounded-lg border text-sm ${userDetail.user.isAiUniversity ? "border-indigo-500 bg-indigo-50 text-indigo-900 font-semibold" : "border-gray-200 text-gray-600 hover:border-indigo-300"}`}
                          data-testid="admin-access-ai-university">
                          {userDetail.user.isAiUniversity ? tr("AI 大學會員：是（按一下取消）") : tr("AI 大學會員：否（按一下標記）")}
                        </button>
                      </div>
                      <p className="text-xs text-gray-500 mt-2">{tr("開通模組庫或標記為 AI 大學會員後，這個帳號在做圖、做影片、漫劇的輸入框旁會出現「加詞句」，用 MCP 連線時也能查詞庫。")}</p>
                    </div>
                    <div className="border-t pt-4">
                      <h4 className="text-sm font-medium mb-3">
                        <i className="fas fa-coins mr-1 text-yellow-500"></i>{tr("調整積分")}
                      </h4>
                      <div className="flex gap-2">
                        <Input
                          type="number"
                          placeholder={tr("積分數量（正數加值、負數扣除）")}
                          value={creditAmount}
                          onChange={(e) => setCreditAmount(e.target.value)}
                          className="text-sm"
                        />
                        <Input
                          placeholder={tr("備註說明（選填）")}
                          value={creditDescription}
                          onChange={(e) => setCreditDescription(e.target.value)}
                          className="text-sm"
                        />
                        <Button
                          onClick={handleAdjustCredits}
                          className="bg-purple-600 hover:bg-purple-700 text-white whitespace-nowrap"
                          disabled={!creditAmount}
                        >
                          {tr("確認調整")}
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg flex items-center gap-2">
                      <i className="fas fa-receipt text-blue-500"></i>
                      {tr("交易記錄")}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {userDetail.transactions.length === 0 ? (
                      <p className="text-center text-gray-400 py-6 text-sm">{tr("尚無交易記錄")}</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b bg-gray-50">
                              <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("時間")}</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("類型")}</th>
                              <th className="text-right px-3 py-2 font-medium text-gray-600">{tr("金額")}</th>
                              <th className="text-right px-3 py-2 font-medium text-gray-600">{tr("餘額")}</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("說明")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {userDetail.transactions.slice(0, 20).map((t) => (
                              <tr key={t.id} className="border-b hover:bg-gray-50">
                                <td className="px-3 py-2 text-gray-500 text-xs">
                                  {new Date(t.createdAt).toLocaleString(dateLocale())}
                                </td>
                                <td className="px-3 py-2">{getTypeBadge(t.type)}</td>
                                <td className={`px-3 py-2 text-right font-medium ${t.amount > 0 ? "text-green-600" : "text-red-600"}`}>
                                  {t.amount > 0 ? "+" : ""}{t.amount}
                                </td>
                                <td className="px-3 py-2 text-right text-gray-600">{t.balance}</td>
                                <td className="px-3 py-2 text-gray-500 text-xs max-w-[200px] truncate">
                                  {t.description || "-"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg flex items-center gap-2">
                      <i className="fas fa-history text-green-500"></i>
                      {tr("生成記錄")}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {(userDetail.imageGenerations.length + userDetail.videoGenerations.length) === 0 ? (
                      <p className="text-center text-gray-400 py-6 text-sm">{tr("尚無生成記錄")}</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b bg-gray-50">
                              <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("時間")}</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("類型")}</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("提示詞")}</th>
                              <th className="text-left px-3 py-2 font-medium text-gray-600">{tr("狀態")}</th>
                              <th className="text-right px-3 py-2 font-medium text-gray-600">{tr("積分")}</th>
                              <th className="text-center px-3 py-2 font-medium text-gray-600">{tr("預覽")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {[
                              ...userDetail.imageGenerations.map((g) => ({
                                id: g.id,
                                createdAt: g.createdAt,
                                typeLabel: g.type === "text-to-image" ? tr("文字生圖") : tr("圖片編輯"),
                                prompt: g.prompt,
                                status: g.status,
                                credits: g.creditsUsed || 3,
                                mediaType: "image" as const,
                                thumbnailUrl: g.bunnyImageUrl || (g.bunnyImageUrls && g.bunnyImageUrls[0]) || null,
                              })),
                              ...userDetail.videoGenerations.map((g) => ({
                                id: g.id,
                                createdAt: g.createdAt,
                                typeLabel: tr("影片 {0}秒", { 0: g.duration }),
                                prompt: g.prompt,
                                status: g.status,
                                credits: g.creditsUsed || Math.round((g.duration || 5) * 15),
                                mediaType: "video" as const,
                                thumbnailUrl: g.bunnyVideoUrl || null,
                              })),
                            ]
                              .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                              .slice(0, 30)
                              .map((g) => (
                                <tr key={g.id} className="border-b hover:bg-gray-50">
                                  <td className="px-3 py-2 text-gray-500 text-xs">
                                    {new Date(g.createdAt).toLocaleString(dateLocale())}
                                  </td>
                                  <td className="px-3 py-2">
                                    <span className="px-2 py-0.5 text-xs rounded-full bg-purple-100 text-purple-700">
                                      {g.typeLabel}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 text-gray-600 text-xs max-w-[200px]">
                                    <span
                                      className="cursor-pointer hover:text-purple-600 hover:underline truncate block"
                                      title={tr("點擊查看完整提示詞")}
                                      onClick={() => setPromptDialog({ open: true, prompt: g.prompt, type: g.typeLabel })}
                                    >
                                      {g.prompt}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2">{getStatusBadge(g.status)}</td>
                                  <td className="px-3 py-2 text-right font-medium">{g.credits}</td>
                                  <td className="px-3 py-2">
                                    {g.thumbnailUrl ? (
                                      g.mediaType === "image" ? (
                                        <img
                                          src={g.thumbnailUrl}
                                          alt={tr("生成結果")}
                                          className="w-10 h-10 object-cover rounded cursor-pointer hover:opacity-80 transition-opacity"
                                          onClick={() => setMediaDialog({ open: true, url: g.thumbnailUrl!, type: "image" })}
                                        />
                                      ) : (
                                        <div
                                          className="w-10 h-10 bg-gray-100 rounded flex items-center justify-center cursor-pointer hover:bg-gray-200 transition-colors"
                                          onClick={() => setMediaDialog({ open: true, url: g.thumbnailUrl!, type: "video" })}
                                        >
                                          <i className="fas fa-play text-xs text-purple-600"></i>
                                        </div>
                                      )
                                    ) : (
                                      <div className="w-10 h-10 bg-gray-50 rounded flex items-center justify-center">
                                        <i className="fas fa-minus text-xs text-gray-300"></i>
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            ) : null}
          </div>
        </div>
        )}
      </div>

      <Dialog open={promptDialog.open} onOpenChange={(open) => setPromptDialog((prev) => ({ ...prev, open }))}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <i className="fas fa-comment-alt text-purple-500"></i>
              {tr("完整提示詞")}
              <span className="px-2 py-0.5 text-xs rounded-full bg-purple-100 text-purple-700">{promptDialog.type}</span>
            </DialogTitle>
          </DialogHeader>
          <div className="bg-gray-50 rounded-lg p-4 text-sm text-gray-700 whitespace-pre-wrap break-words max-h-[400px] overflow-y-auto">
            {promptDialog.prompt}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={mediaDialog.open} onOpenChange={(open) => setMediaDialog((prev) => ({ ...prev, open }))}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <i className={`fas ${mediaDialog.type === "image" ? "fa-image" : "fa-video"} text-purple-500`}></i>
              {mediaDialog.type === "image" ? tr("圖片預覽") : tr("影片預覽")}
            </DialogTitle>
          </DialogHeader>
          <div className="flex items-center justify-center">
            {mediaDialog.type === "image" ? (
              <img src={mediaDialog.url} alt={tr("生成結果")} className="max-w-full max-h-[70vh] rounded-lg object-contain" />
            ) : (
              <video src={mediaDialog.url} controls className="max-w-full max-h-[70vh] rounded-lg" />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
