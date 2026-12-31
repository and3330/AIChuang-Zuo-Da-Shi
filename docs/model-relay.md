# 模型中轉站（開發者 STUDIO）方案

2026-12-23 整理，2026-12-24 做完程式。分支 `feat/model-relay`，尚未提交、未推送、未部署。

**老闆 2026-12-23 決定：不先問 Atlas，直接做；放在「開發者 STUDIO」，要開通才能用。** 第二節查到的政策風險仍然存在，沒有因為做了而消失。

## 一、先講結論

1. **技術上做得到，而且大部分機制現成可用。** 金鑰、授權連線、扣點退款、防重複扣款都能沿用；Atlas 有公開的模型目錄和免費的試算價格介面，目錄可以自動更新，報價可以和 Atlas 實收一致。
2. **但 Atlas 的使用政策明文禁止「把它的 API 直接開放給終端使用者」和「沒有加值的純轉售」。** 「學員接上我們的 API 就能調用 Atlas 所有模型、我們加一點差價」正好是這個描述。違規的後果是帳號可被直接停用、剩餘儲值沒收，而本站所有圖片、影片、語音都靠這個帳號。
3. **原本建議先寫信問 Atlas 拿到書面同意再開放；老闆決定不問、直接做。** 信的草稿留在第八節，之後想問隨時可以寄。出事時可以用環境變數 `MODEL_RELAY=off` 立刻關掉整個功能。
4. **加價：1.2 倍在大額儲值包會賠錢。** 因為儲值包最多加贈 20%，損益兩平其實是 1.30 倍，不是 1.087 倍。建議一般 1.4 倍、大量 1.3 倍（見第五節）。

## 二、Atlas 條款查證

讀的是 Atlas 官網原文（2026-12-23）。

| 問題 | 結果 | 來源 |
|---|---|---|
| 可以讓我們的使用者透過我們的產品用到 Atlas 模型嗎？ | 可以。條款授權「讓終端使用者透過客戶的解決方案取用服務」。 | [Acceptable Use Policy](https://www.atlascloud.ai/acceptable-use) 第 2 節 |
| 可以把 API 直接開放給使用者嗎？ | **不可以。** 原文："Client will not expose any of the Services APIs directly to any End Users." | 同上 |
| 可以純轉售嗎？ | **不可以。** 要求「實質加值」，做成薄薄一層包裝拿去轉售「嚴格禁止」。 | 同上；[政策總覽](https://www.atlascloud.ai/docs/policies)「You must add value on top of the API」；[政策摘要](https://www.atlascloud.ai/docs/acceptable-use) |
| 可以加價嗎？ | 未確認。條款沒有寫可以或不可以。專案管理文件提到「預算管的是 Atlas 成本，不是你賣給客戶的價格」，等於默認客戶會自訂售價。 | [Projects, Budgets, and API Keys](https://www.atlascloud.ai/docs/project-provisioning) |
| 「實質加值」的界線在哪？ | 未確認。條款沒有定義，由 Atlas 認定。 | — |
| 做多模型平台算不算「競爭產品」？ | 未確認。條款禁止用它的 API 做競爭產品，但沒有定義。 | Acceptable Use Policy 第 7 節；[Privacy & Terms](https://www.atlascloud.ai/privacy) 第 7 節 |
| 有經銷或分潤方案嗎？ | 沒有找到正式的經銷、白牌方案。有推薦獎勵（對方首次儲值，推薦人得 5 美金額度，不是現金）；條款提到聯盟分潤按淨收入算，但比例與申請方式查不到，需老闆向 Atlas 詢問。 | [Credits 說明](https://www.atlascloud.ai/docs/billing/credits)；Acceptable Use Policy 第 4 節 |
| 大量有折扣嗎？ | 有，找業務談（sales@atlascloud.ai）。表單上的級距從每月 1 萬美金起。 | [Enterprise](https://www.atlascloud.ai/enterprise) |
| 使用者亂生成內容誰負責？ | 我們。條款要我們替「自己和終端使用者生成的內容」負賠償責任。 | Acceptable Use Policy 第 10 節 |
| 違規會怎樣？ | 可不經通知停用或終止，剩餘儲值沒收。 | Acceptable Use Policy 第 11 節 |
| 流量限制 | 每個帳號、每個模型各自限流，數字沒公開。所有開發者會共用我們這一個帳號的額度。要提高得找 Atlas 談。 | [Errors](https://www.atlascloud.ai/docs/errors)、[FAQ](https://www.atlascloud.ai/docs/faq) |
| 上游模型廠商的條款 | 會一併適用（Atlas 不擁有模型），但沒有列出各家內容。聲音複製、換臉的具體規定未確認。 | Privacy & Terms 第 21 節；[Services Agreement](https://www.atlascloud.ai/services-agreement) 第 8 節 |

備註：Atlas 沒有單獨的服務條款頁（`/terms` 是 404），規定分散在上面幾頁，適用法律還互相不一致（紐約與德拉瓦）。

### 這對我們的意思

- 現有的網站功能、對外 API、MCP（寫真套圖、角色、漫劇、UGC）都是「我們做好的產品」，有角色庫、素材庫、規劃、後製，屬於有加值，沒有問題。
- 「任選 Atlas 模型、原樣送參數、原樣回結果、價格是 Atlas 價加幾成」就是條款說的直接開放與薄包裝。就算網址是我們的、結果轉存到我們的 CDN，實質仍是轉售。
- 風險不對稱：中轉站每 1 美金只賺 0.2–0.3 美金，但出事賠掉的是整個平台的供應來源。

## 三、現有機制哪些可以沿用

| 機制 | 現況 | 能不能直接用 |
|---|---|---|
| API 金鑰 | `partner_tokens`，格式 `ptk_…`，資料庫只存 SHA-256，明文只在建立時顯示一次。使用者可在帳戶頁自建，最多 5 組。 | 可以，同一把金鑰通用。 |
| OAuth 授權連線 | `server/oauth.ts`：動態登記、PKCE、存取權杖 1 小時、更新權杖 60 天。Claude、ChatGPT 貼上 `/api/mcp` 就能連。 | 可以。 |
| MCP 伺服器 | `server/agentMcp.ts`，無狀態 JSON-RPC。加工具只要加定義和處理。 | 可以。 |
| 扣積分 | `atomicDeductCredits`，餘額不足不會扣成負數。 | 可以，但積分是整數，見下方。 |
| 失敗退款 | 對外 API 的 `failJobAndRefund`、各 worker 的退款。 | 做法可以照抄，中轉站要有自己的任務表。 |
| 防重複扣款 | `Idempotency-Key`，24 小時內同一把鑰匙同一個請求只算一次。 | 可以照抄。 |
| 頻率與每日上限 | 每權杖每分鐘次數、每日張數。 | 可以，另外要加「每日花費上限」。 |
| 拒絕瀏覽器請求 | 帶 Origin 的請求一律擋。 | 可以。 |
| 成本紀錄 | `provider_costs`，後台「成本」分頁。 | 可以，中轉站的成本改記實際報價。 |
| 成品轉存 CDN | Bunny，含重試。 | 可以。 |

要新做的：

- **積分零頭。** 積分是整數，但中轉站單價常不到 1 積分（一句配音 0.05 積分）。每次無條件進位會變成加價幾十倍。做法是另記「毫積分」零頭：不夠時才從主帳扣整數積分，找零留在零頭帳。
- **模型目錄與報價**（見下一節）。
- **開通狀態、任務表、管理員開關**：三張新表，不改現有表。

## 四、設計

### 開通

- 入口：`/developer`「開發者 STUDIO」，放在「我的」選單。
- 預設要同時符合三個條件才能開通：信箱已認證（或 Google 登入）、已是正式會員或訂閱中、勾選同意開發者條款。
- 管理員可以停用個別帳號。全站另有總開關：程式上線後預設開啟（老闆已決定直接做），設 `MODEL_RELAY=off` 就整個關掉。被停用的帳號不能自己重新開通。嵌入模式（客戶小鎮）的工作階段不能開通。

### 模型目錄

- 來源：Atlas 公開目錄 `GET https://api.atlascloud.ai/api/v1/models`，不用登入。2026-12-23 共 647 個：文字 122、圖片 168、影片 317、聲音 40。
- 每 6 小時同步一次，存在記憶體；同步失敗就繼續用上一份。
- 每個模型的參數說明來自目錄裡附的規格檔，第一次查詢時抓取並快取。

### 價格

- 報價用 Atlas 的試算介面 `POST /api/v1/pricing/calculate`（免費、不用登入、不會生成）。把使用者實際要送的參數丟進去，回傳這一筆的確定價格。實測：WAN 3.0 720p 5 秒 0.40 美金、ElevenLabs 一句 0.0012 美金、Seedream 改圖帶 2 張參考圖 0.0357 美金。
- 售價 = Atlas 美金價 × 匯率（預設 32）× 加價倍數，換成積分（1 積分 = NT$1）。
- 每個價格同時回傳積分、台幣、美金三種，頁面上可切換。
- 目錄列表顯示「起價」，實際價格以報價為準。
- 試算失敗就不接這一單，不會用猜的價格賣。

### 扣款與結算

1. 檢查參數、內容、各種上限（都在扣款前）。
2. 向 Atlas 試算，換成積分，先扣。
3. 送出生成。送出失敗全額退。
4. 背景每 5 秒查一次進度。完成後把成品轉存到我們的 CDN，回傳我們的網址。
5. 失敗、逾時、轉存失敗：全額退。
6. Atlas 標示報價為「估算」的少數情況，先多扣 20%，完成後照實際金額退差額。

未確認：任務完成的回應裡有沒有帶實際金額。用 Atlas 命令列工具查歷史紀錄看得到每筆實際金額，但用 API 金鑰讀不讀得到，要做一次真實生成才能確認（這次沒有做任何付費測試）。讀不到時就以試算價結算，試算價標示為確定價時兩者應該相同。

### 對外端點（都用現有的 `ptk_` 金鑰）

| 端點 | 用途 |
|---|---|
| `GET /api/v1/relay/models` | 列出模型，可依類別、關鍵字篩選 |
| `GET /api/v1/relay/models/{id}` | 一個模型的參數與價格 |
| `POST /api/v1/relay/quote` | 報價，不扣款 |
| `POST /api/v1/relay/generations` | 送出生成，可帶 `max_credits` 和 `Idempotency-Key` |
| `GET /api/v1/relay/generations/{id}` | 查進度與結果 |
| `GET /api/v1/relay/usage` | 今日用量、上限、最近任務 |

### MCP 工具（加在現有的 `/api/mcp`）

`relay_list_models`、`relay_get_model`、`relay_quote`、`relay_generate`（必帶 `max_credits`）、`relay_get_result`。沒開通的帳號呼叫時，會回覆請先到開發者 STUDIO 開通。

### 不開放的模型

依名稱與分類自動排除，管理員可以逐一改。以 2026-12-23 的目錄試算，非文字的 525 個模型裡會排除 41 個。

| 類別 | 原因 | 例子 |
|---|---|---|
| 文字對話模型（122 個） | 按字數計費，機制不同，第一版不做 | GPT、Gemini、Qwen |
| 聲音複製、自訂聲音 | 冒用他人聲音 | Kling custom-voice |
| 換臉、對嘴、數字人、仿做 | 需要肖像同意流程 | HeyGen Avatar、lipsync、OmniHuman、studio/video-clone |
| 可掛自訂權重（LoRA） | 內容無法把關 | flux-dev-lora、wan-2.2 lora |
| 成人內容 | 平台規則與 Atlas 政策都禁止 | 名稱含 nsfw、uncensored |
| 3D、語音轉文字 | 成品不是圖片影片聲音，第一版不做 | hunyuan3d、seed-asr |

提示詞規則：網頁試用時，能進黃金專區的帳號（或管理員）照黃金專區規則，只拒絕未成年、學生相關內容，成品先模糊；其他帳號，以及所有金鑰／MCP 呼叫，照一般區的成人詞檢查。命中就拒絕且不扣款。參數只收模型規格裡列出的欄位，其他一律拒絕。

### 用量上限與防濫用

| 項目 | 預設 |
|---|---|
| 每位使用者每天花費 | 2,000 積分 |
| 單次呼叫花費 | 500 積分（授權連線時使用者選的上限較小就用較小的） |
| 每位使用者同時進行的任務 | 5 個 |
| 每分鐘請求 | 送出 30 次、查詢 300 次 |
| 全站每天替開發者向 Atlas 花的錢 | 300 美金，超過暫停接單 |
| 總開關 | 預設開啟；`MODEL_RELAY=off` 關閉 |

以上都可以用環境變數調整，個別帳號可以另外設定。

## 五、加價建議

前提：1 積分 = NT$1、US$1 = NT$32、金流手續費 8%。

### 使用者用原價買積分（NT$1 買 1 積分）

每 1 美金 Atlas 成本：

| 加價倍數 | 扣手續費後收入 | 毛利 | 毛利率 | Atlas 收 US$0.10 時我們收 |
|---|---|---|---|---|
| 1.087（兩平） | 1.000 | 0 | 0% | NT$3.48 |
| 1.15 | 1.058 | 0.058 | 5.5% | NT$3.68 |
| 1.2 | 1.104 | 0.104 | 9.4% | NT$3.84 |
| 1.3 | 1.196 | 0.196 | 16.4% | NT$4.16 |
| 1.4 | 1.288 | 0.288 | 22.4% | NT$4.48 |

### 加上儲值包的加贈

儲值包和月費方案會多送積分，等於每 1 積分實收不到 NT$1。下表是每 1 美金成本的淨收入，小於 1 就是賠錢。

| 買法 | 每積分實收 | 1.15 倍 | 1.2 倍 | 1.3 倍 | 1.4 倍 |
|---|---|---|---|---|---|
| NT$100 包（不加贈） | 1.000 | 1.058 | 1.104 | 1.196 | 1.288 |
| NT$300 包 | 0.938 | **0.992** | 1.035 | 1.121 | 1.208 |
| NT$500 包 | 0.909 | **0.962** | 1.004 | 1.087 | 1.171 |
| NT$1,000 包／專業月費 | 0.870 | **0.920** | **0.960** | 1.040 | 1.120 |
| NT$3,000 包 | 0.833 | **0.882** | **0.920** | **0.997** | 1.073 |

- 1.2 倍：買 NT$500 包剛好打平，NT$1,000 以上賠錢。
- 1.3 倍：買到 NT$3,000 包剛好打平。
- 會用 API 的開發者，正是最會買大包的人。

### 建議

- **一般開發者 1.4 倍，大量使用者 1.3 倍**（近 30 天中轉站消費滿 5,000 積分自動適用）。最差情況仍有 7% 毛利。
- 如果老闆希望對外說「只加兩成」，要另外規定中轉站消費不適用儲值加贈（例如開發者 STUDIO 用另一種不加贈的儲值），這要多做一套儲值，建議第二階段再談。
- 程式裡倍數是設定值，隨時可調，不用改程式。

## 六、風險

| 風險 | 說明 | 對策 |
|---|---|---|
| **違反 Atlas 政策** | 見第二節。帳號被停，全站停擺，儲值沒收。 | 老闆決定承擔。減輕的做法：要開通才能用、條款禁止轉售金鑰、不回傳上游網址與任務代號、可用 `MODEL_RELAY=off` 立刻關閉。這些不等於 Atlas 同意。 |
| 使用者生成違規內容 | 責任在我們。 | 排除高風險模型、提示詞檢查、開通門檻、可停用帳號、保留紀錄。 |
| 共用限流 | 開發者大量呼叫會擠到網站一般使用者。 | 同時任務數與全站每日上限；必要時向 Atlas 申請提高或另開專案金鑰。 |
| Atlas 調價 | 條款說可以不通知就調。 | 每筆都即時試算，不存死價格。 |
| 逾時後 Atlas 仍完成並收費 | 我們已退款給使用者，成本自己吸收。 | 逾時設寬（圖 10 分鐘、影片 30 分鐘）；後台可查。 |
| 金鑰外洩被盜刷 | 損失的是使用者自己的積分，但會來客訴。 | 每日與單次上限、可隨時撤銷。 |
| 匯率 | 固定用 32，台幣貶值會吃掉毛利。 | 設定值可調；毛利留有餘裕。 |

## 七、已決定與還沒決定的事

已決定（老闆 2026-12-23）：

1. 不先問 Atlas，直接做。
2. 放在開發者 STUDIO，要開通才能用。

老闆沒有指定、先照建議值做的（都是設定值，改了不用動程式）：

| 項目 | 目前的值 | 怎麼改 |
|---|---|---|
| 一般加價 | 1.4 倍 | `RELAY_MARKUP` |
| 大量加價 | 1.3 倍（近 30 天用超過 5,000 積分自動適用） | `RELAY_MARKUP_VOLUME`、`RELAY_VOLUME_THRESHOLD_CREDITS` |
| AI+ 對話裡、沒開通的帳號 | 2 倍（網站標準價），進位到整數積分 | `RELAY_SITE_MARKUP` |
| 開通門檻 | 信箱已認證＋正式會員＋同意條款，自己按就開 | `RELAY_ACTIVATION=verified` 可改成不用會員 |
| 範圍 | 只開圖片、影片、聲音；不開文字對話、3D、語音轉文字 | 程式規則（`shared/modelRelay.ts`） |
| 數字人、對嘴、換臉、聲音複製、LoRA、成人模型 | 不開 | 後台可以逐個模型放行或關閉 |
| 每人每日上限／單次上限／同時任務 | 2,000 積分／500 積分／5 個 | `RELAY_DAILY_CAP_CREDITS`、`RELAY_MAX_CREDITS_PER_CALL`、`RELAY_MAX_CONCURRENT` |
| 全站每日替開發者花的 Atlas 成本 | 300 美金 | `RELAY_GLOBAL_DAILY_USD` |

## 八、給 Atlas 的詢問信草稿

收件人：sales@atlascloud.ai（尚未寄出，內容請老闆確認）

> Subject: Question about offering Atlas models to our platform's developer users
>
> Hello,
>
> We run a creative platform built on Atlas Cloud. All of our image, video and audio generation goes through your API.
>
> We would like to add a developer area where our verified, paying members can call a curated list of Atlas image, video and audio models through our own API and MCP server. Requests would be authenticated with our keys, checked by our content rules and spending limits, billed in our own credits at your price plus a margin, and the results stored on our CDN. Your API keys would never be given to users.
>
> Before we build this, could you confirm in writing:
>
> 1. Does this satisfy Section 2 of your Acceptable Use Policy (no direct exposure, substantial added value), and is it outside the "competing product" restriction?
> 2. Is charging our users a margin on top of your prices allowed?
> 3. Do you have a reseller, partner or volume pricing arrangement for this use?
> 4. Can rate limits be raised or separated per project for this traffic?
> 5. Are there models we must not offer to third parties (voice cloning, avatars, lip sync)?
>
> Thank you.

## 九、程式進度（2026-12-24）

已完成：

- `shared/modelRelay.ts`：計價、毛利試算、模型排除規則、開發者條款文字。
- `shared/schema.ts`：三張新表 `relay_accounts`（開通狀態與積分零頭）、`relay_jobs`（每次生成）、`relay_model_overrides`（後台對單一模型的開關）。沒有改動既有的表。
- `server/modelRelay.ts`、`server/modelRelayStore.ts`：目錄同步與快取、參數檢查、報價、扣款、送出、背景輪詢、轉存到本站 CDN、結算與退款、開通、後台端點。
- `server/routes.ts` 接上路由；`server/costs.ts` 把上游成本記進後台「成本」帳。
- `server/agentMcp.ts`、`server/agentMcpStore.ts`：MCP 多五個工具 `relay_list_models`、`relay_get_model`、`relay_quote`、`relay_generate`、`relay_get_result`。
- `client/src/pages/developer.tsx`：開發者 STUDIO 外框（模型、用量、API 文件、金鑰四個分頁，`/developer/*`）。導覽在「我的」選單。英、日、越、簡中翻譯已補。
- `client/src/components/studio/`：`Market.tsx`（精選、搜尋、依功能與系列分類、排序）、`ModelPage.tsx`（單一模型：試用、API、紀錄）、`params.ts`（把上游參數說明變成表單）、`shared.tsx`。登入就能逛模型，生成、用量、金鑰要先開通。
- 試用時停手 0.9 秒自動報價，報價和目前內容一致才能按生成；送出時帶 `max_credits`（畫面上的價格）與 `request_id`（防重複扣款）。
- 模型封面是直接連 Atlas 的圖（static.atlascloud.ai），沒有轉存。模型卡上是參考單價，沒有顯示 Atlas 的折扣。
- `scripts/test-model-relay.ts`：28 項測試（`npx tsx scripts/test-model-relay.ts`），用假資料，不連 Atlas、不花錢。表單轉換另有 `scripts/test-studio-form.ts`。

### AI+ 對話直接用這裡的模型（2026-12-30）

老闆：「AI+ 直接調用 Atlas 的模型，直接幫他選。有開通的話，他那個帳號調用的成本都跟開發者專區一樣；沒有開通的話，售價就跟我們網站的標準售價一樣。」

- `server/aiChatModels.ts`：從目錄挑最多 40 個圖片與影片模型給對話的 AI（使用者提到的排最前面；同一家同一類最多兩個系列；要兩張圖、要影片素材的不放）。AI 只給代號、提示詞、比例、秒數、要不要用目前那張圖；這裡依模型的參數規格組出請求。組不出來或報不出價，對話退回內建模型。
- 價格：有開通開發者 STUDIO 的帳號和這裡同價（含大量級距、指定加價）；沒開通的用 `RELAY_SITE_MARKUP`（預設 2 倍）並進位到整數積分。沒開通的帳號沒有零頭帳，扣和退都是整數積分。
- 不用開通就能用，但總開關關掉、帳號被停用、嵌入模式都不行。每日上限、單次上限、同時任務數、全站每日成本上限照舊。內容規則一律用一般區（不走黃金專區）。
- 卡片上的積分是伺服器報的價；按「開始製作」時帶 `max_credits`（卡片上的數字）與 `request_id`（那張卡片的代號），價格變貴就不做、連點只做一次。
- 成品轉存 CDN 後寫一筆到作品庫（`image_generations`／`video_generations`，`status=completed`）。開發者專區自己送的任務不會進作品庫。
- 用真實目錄掃過（只讀目錄、規格、公開試算價，沒有生成）：開放的圖片與影片模型 361 個裡 321 個組得出請求；給 AI 的 40 個全部報得出價。**還沒有用真的積分實際生成過。**
- 測試在 `scripts/test-model-relay.ts`（兩種價格、扣退款、作品庫、組請求、清單）與 `scripts/test-ai-chat.ts`（卡片、路由）。

端點：

| 用途 | 端點 | 身分 |
|---|---|---|
| 模型列表、詳情 | `GET /api/v1/relay/models`、`GET /api/v1/relay/models/{id}` | 金鑰 |
| 報價（不扣款） | `POST /api/v1/relay/quote` | 金鑰 |
| 生成 | `POST /api/v1/relay/generations`（可帶 `max_credits`、`Idempotency-Key`） | 金鑰 |
| 查結果 | `GET /api/v1/relay/generations/{id}` | 金鑰 |
| 用量 | `GET /api/v1/relay/usage` | 金鑰 |
| 開通狀態、開通、目錄、用量 | `/api/developer/status`、`/enable`、`/models`、`/usage` | 網站登入 |
| STUDIO 目錄 | `GET /api/developer/catalog` | 網站登入 |
| STUDIO 試用：報價、生成、查結果、上傳參考圖 | `/api/developer/quote`、`/generations`（`max_credits` 與 `request_id` 必填）、`/generations/{id}`、`/uploads` | 網站登入＋已開通 |
| 後台總覽、模型開關、帳號停用與個別加價 | `/api/admin/relay`、`/api/admin/relay/models`、`/api/admin/relay/accounts/{userId}` | 管理員 |

後台目前只有端點，還沒有畫面。

上線前要做：

1. 建資料表（`npm run db:push`；之前這個指令在開發環境提議過破壞性變更，建議改用手動 `CREATE TABLE` 三張新表）。
2. 用真的金鑰做一次小額生成（例如一張最便宜的圖），確認兩件事：試算介面帶金鑰時正常回價格；任務完成的回應裡有沒有實際金額。這兩件這次都沒辦法驗，因為規定不做付費測試，本機也沒有金鑰。讀不到實際金額時程式會照報價結算。
3. 確認正式環境的 Bunny 儲存已設定（沒設定時不接單、不扣款）。

沒有做任何付費生成、沒有提交、沒有部署、沒有推送。

## 3D 模型（2026-12-31 開放）

- 上游把 3D 模型歸在 Image，所以用 `relayIs3d()`／`relayKindOf()`（`shared/modelRelay.ts`）另外分成 `3d` 一類；功能標籤是 `t3d`（文字生 3D）、`i3d`（圖片生 3D）。原本的 `three_d` 排除規則拿掉了，管理員仍可在後台逐一關閉。
- 送出時走上游的 `generateImage`；成品網址照原副檔名轉存到本站 CDN（glb、gltf、obj、fbx、usdz、usd、stl、ply、3mf、zip），通常第一個是模型檔、最後一個是預覽圖。
- `GET /api/v1/relay/models?type=3d` 與 MCP 的 `relay_list_models`（type 給 `3d`）只列 3D 模型；任務的 `type` 會是 `3d`。
- 網頁上用 `client/src/components/Model3D.tsx` 顯示：GLB／glTF 可以旋轉預覽（Google 的 `<model-viewer>`，看到 3D 成品時才從 CDN 載入，不是 npm 套件），其他格式只給下載按鈕。開發者 STUDIO、AI+ 卡片、作品庫共用這個元件。
- 作品庫不另外存一份：直接列出 `relay_jobs` 裡 `kind = '3d'`、做成功的任務（開發者專區、AI+、MCP 做的都算）。目前不能從作品庫刪除或公開到作品牆。
- AI+：模型清單固定留 4 個 3D 模型的位置，使用者說「3D、立體、建模、公仔」時排到最前面。照片變 3D 的模型可以沒有提示詞欄位，但一定要有照片；3D 沒有內建模型可以代替，組不出請求就老實說做不了。
- 還沒做過真的付費生成（2026-12-31）：免費掃過真實目錄，14 個 3D 模型都開放、13 個組得出請求（`meta/sam-3d-body/mesh-alignment` 需要額外素材，AI+ 不會挑它）。
