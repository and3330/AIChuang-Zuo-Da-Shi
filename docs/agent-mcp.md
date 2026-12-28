# AI 創意工坊 MCP（給經營社群的 AI Agent）

讓 Claude、Codex 等 AI Agent 直接取用網站上的角色、服裝、人像與場景，生成一系列套圖，再寫好貼文文案。發文由 Agent 用它自己的社群工具完成，網站不代發。

- 網址：`https://你的網域/api/mcp`
- 協定：MCP Streamable HTTP（無狀態，只用 POST，回 JSON）
- 驗證：OAuth 2.1 授權連線（一般人用），或 `Authorization: Bearer ptk_…` 權杖（進階用戶在帳號頁自己建立，或管理員在後台「對外 API 權杖」建立）
- 扣的是授權帳號的積分；價格和網站完全相同（文字生圖每張 3 積分起、帶參考圖每張 5、不要浮水印 +1，詳見 `quote` 與 `docs/partner-api.md` 的 `/pricing`）

## 一般人：授權連線（OAuth）

1. 在 Claude（設定 → 連接器 → 新增自訂連接器）、ChatGPT（設定 → 連接器 → 建立）或其他支援 MCP 的 Agent，貼上 `https://你的網域/api/mcp`。
2. Agent 會打開本站的授權頁（`/oauth/consent`），登入後選「每次最多花多少積分」「每天最多幾張圖」，按「允許」。
3. 完成。之後在帳號頁「AI Agent 連線」可以看到並隨時取消。

技術細節（`server/oauth.ts`）：
- 說明文件：`/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server`；MCP 沒帶權杖時回 401，`WWW-Authenticate` 帶 `resource_metadata`。
- 動態登記 `POST /oauth/register`（公開用戶端，`token_endpoint_auth_method=none`）；回呼網址只收 https、本機 http、App 專用網址。
- `GET /oauth/authorize` → 授權頁；必須 PKCE S256。授權碼 10 分鐘、只能用一次。
- `POST /oauth/token`：存取權杖 1 小時（就是 `ptk_…` 權杖），更新權杖 60 天、每次換發都換新，舊的立刻失效。`POST /oauth/revoke` 撤銷。
- 只有已認證 Email 或 Google 登入的帳號能授權；授權頁只接受本站送出（檢查 Origin）。
- 資料庫只存 SHA-256；權杖明文只在換發時回給 Agent 一次。

## 進階：用權杖連線

權杖只放在環境變數，不要寫進設定檔。帳號頁「AI Agent 連線 → 進階：自己建立權杖」可以建立（最多 5 組，明文只顯示一次）。

Claude Code：

```bash
claude mcp add --transport http aichuang https://你的網域/api/mcp --header "Authorization: Bearer ${AICHUANG_MCP_TOKEN}"
```

Codex（`~/.codex/config.toml`）：

```toml
[mcp_servers.aichuang]
url = "https://你的網域/api/mcp"
bearer_token_env_var = "AICHUANG_MCP_TOKEN"
```

## 工具

| 工具 | 扣積分 | 用途 |
|---|---|---|
| `list_characters` | 否 | 這個帳號角色庫裡的角色（四視圖當參考圖）；同名的用 `created_at`、`description`、`preview` 分辨 |
| `list_scenes` | 否 | 這個帳號場景庫裡的場景 |
| `search_library` | 否 | 搜服裝（`costume`）或人像（`portrait`）圖庫；不含成人向素材 |
| `list_options` | 否 | 姿勢 id、拍攝風格、尺寸 |
| `get_balance` | 否 | 積分餘額 |
| `quote` | 否 | 先算要花多少積分、夠不夠。`kind`：`photoset`、`image`、`ugc_keyframes`、`ugc_video`、`ugc_finish` |
| `create_photoset` | 是 | 2–10 張風格一致的套圖（角色或人像＋服裝＋場景＋姿勢＋風格） |
| `create_image` | 是 | 依提示詞生成 1–4 張，可帶角色、人像、服裝、場景；純文字時可選 `model: "gpt"`（GPT Image） |
| `get_job` | 否 | 查進度；`status` 為 `succeeded` 時回傳每張圖的永久 CDN 網址 |
| `write_post` | 否 | 依平台寫文案與 hashtag，可看圖寫（只接受本站圖片網址） |

### 作品庫、改圖、數位人、成片（`server/agentMcpStudio.ts`）

這些工具走網站自己的路由（`server/agentSiteBridge.ts`），扣款、退款、內容檢查都和網站同一套。

| 工具 | 扣積分 | 用途 |
|---|---|---|
| `list_works` | 否 | 這個帳號做好的圖片與影片（每頁 30 件）；不含成人向作品 |
| `edit_image` | 是 | 拿本站的一張圖照提示詞改成新的一張，可帶其他參考圖 |
| `avatar_create` | 是 | 數位人：人像照＋一段話（200 字內）＋聲音。每秒 4 積分，照實際秒數結算。`consent` 必須是 `true` |
| `finish_video` | 是 | 成片：作品庫的影片加大標題、字幕、0–3 張穿插畫面。成品停在待人工驗收 |
| `check_progress` | 否 | `images`、`avatar`、`finished_video`（以及原本的 `keyframes`、`video`、`ugc_finish`、`drama_episode`） |

### UGC 短片與漫劇

- UGC：`import_image`、`ugc_write_script`、`ugc_make_reference_sheet`、`ugc_make_keyframes`、`ugc_make_video`、`ugc_finish`
- 漫劇：`drama_list_projects`、`drama_create_project`、`drama_list_episodes`、`drama_get_episode`、`drama_write_episode`、`drama_plan_next_episode`、`drama_generate_images`、`drama_animate`、`drama_voice_lines`、`drama_add_sound`、`drama_compile`、`drama_finish_draft`
- 漫劇演員：`drama_cast_ideas`（免費，三個不一樣的版本，只給建議）、`drama_update_cast`（免費，改名字、長相、聲音）
- 漫劇配樂：`drama_add_music`（12 積分，一集只收一次，之後重新接片都帶著；做不出來自動退）

#### UGC 的限制與流程

1. `ugc_write_script`（免費）。`language`：`zh-TW`（預設）、`zh-CN`、`en`、`ja`、`vi`。回傳 `shots`（`title`、`start`、`seconds`、`keyframe`、`prompt`、`subtitle`、`narration`）與 `clips`（`seconds`、`motion`）。
2. `ugc_make_reference_sheet`（建議）：替角色做一張人物參考表（淺灰棚拍背景、平光、三個角度對齊加幾個表情），一張圖的價格。可以給 `anchors`（3–4 個全程不變的特徵，例如痣、瀏海、眼鏡），之後每段影片帶同一串。每段影片只寫一個動作加一種運鏡，所有起始幀用同一個長寬比。同一個角色同一套服裝做一次就能重複用。
2. `ugc_make_keyframes`：先做第一張，再帶 `anchor_url` 做其餘。
3. `ugc_make_video`：每個 clip 一次。只有 Kling 會用全部關鍵幀；WAN、Seedance 只用第一張，多張關鍵幀要一張一段分開呼叫。一次的秒數：WAN 2–30、Kling 3–30、Seedance 4–30。WAN、Seedance 給多張會回錯誤（不扣積分）。台詞放 `dialogue`（會接在 `motion` 後面並要求口型對上）；Kling 做的片沒有聲音，沒給 `dialogue` 時回傳的 `note` 會提醒。
   用 Seedance 時每段都帶 `reference_sheet_url`：這一段走 Seedance 2.5 的參考圖生影片（價格和首幀模式一樣），關鍵幀是 0 秒起始幀（`@Image1`），外貌與服裝照參考表（`@Image2`）。WAN、Kling 帶這個參數會回錯誤。提示詞由伺服器組好：起始幀與參考表的分工、`motion`、台詞與口型、共通禁止詞（不要新增人物、換臉、換裝、浮水印、文字）。
4. `ugc_finish`：一次最多 8 支影片、整支 60 秒以內；一個帳號同時只能跑一支，還在跑時再送回 `busy`（不扣積分，`retryable: true`）。影片裡已經有人物台詞時設 `clips_have_dialogue: true` 且不給 `voice`（給了會回錯誤），只上字幕與配樂。

品質最穩的做法：參考表 → 一段一鏡、每段 4–6 秒、Seedance、每段帶參考表＋自己的關鍵幀＋`dialogue` → 完片不加旁白。
5. `check_progress kind=ugc_finish`：`step`、`progress`（大約百分比）、做完後的 `credits`（實際花費）。一般 2–8 分鐘，「混音與燒字幕」最久。

完片的收費：先預收「旁白每句 1 ＋ 配樂 12 ＋ 音效上限（片長 × 1.5）」，做完後已經有聲音的段落與沒成功的部分退回。所以 `quote kind=ugc_finish` 與 `ugc_finish` 都回兩個數字：`credits`／`credits_held`（預收，`max_credits` 要不小於它）與 `credits_min`（最少會收的）；實際花費以 `check_progress` 的 `credits` 為準。例：12 秒、沒有旁白、有配樂與音效 → 預收 30，影片本來有聲音時實收 12。

串接的例子：`create_image` 做一張人像 → `avatar_create` 讓他開口說話 → `list_works` 找到那支影片的 id → `finish_video` 加標題字幕 → `write_post` 寫貼文。

#### 少問幾次、少送幾次

- `check_progress`、`get_job`、`relay_get_result` 都可以帶 `wait_seconds`（0–25）：伺服器每 5 秒看一次，做完或時間到才回覆。還在跑時回 `poll_after_seconds`（建議多久後再查）。
- `ugc_make_videos`：一段一鏡時一次送多段（最多 8 段，每段 1 張起始幀，共用模型、解析度與人物參考表）。全部先檢查，有一段不合格就整批不送；中途有一段送不出去時，回傳 `failed` 說明是第幾段，前面已送的照常進行。
- `ugc_write_script` 另回 `single_shot_clips`（一鏡一段的秒數、motion、台詞，補上 `frame_url` 就能給 `ugc_make_videos`）；每個鏡頭多一個 `dialogue_suggestion`（有旁白用旁白，沒有就用字幕），讓人物自己開口時直接拿去當 `dialogue`。

### 開發者 STUDIO（`relay_*`）

帳號本人先在網站的「開發者 STUDIO」開通（要讀條款，Agent 不能代按）。還沒開通時工具回 `relay_not_enabled`，並帶 `next` 說明去哪裡開通。

| 工具 | 扣積分 | 說明 |
|---|---|---|
| `relay_list_models` | 否 | 列出可調用的圖片、影片、聲音模型與參考價 |
| `relay_get_model` | 否 | 一個模型的參數與參考價 |
| `relay_quote` | 否 | 用實際參數報價 |
| `relay_generate` | 是 | 生成，要帶 `max_credits`；失敗全額退回 |
| `relay_get_result` | 否 | 查結果，可帶 `wait_seconds` |
| `relay_usage` | 否 | 今天與近 30 天花費、每日上限、進行中任務數、最近任務 |

模型目錄每 6 小時和上游（AtlasCloud）同步一次，上游有新模型會自動出現，價格照上游報價加成計算；所以串接端每次先查目錄與參數，不要寫死模型清單。網站固定功能（套圖、UGC、漫劇）用的模型是程式裡指定的，不會跟著自動更換。

## 一般流程

1. `list_characters`、`search_library`（服裝）、`list_scenes`、`list_options` 選素材
2. `quote` 確認花費
3. `create_photoset`，帶 `max_credits`（這次最多花多少）與 `request_id`（重送不重複扣款）
4. 每 10–20 秒 `get_job`，直到 `succeeded`
5. `write_post` 寫文案，再用 Agent 自己的工具發到 IG、Threads 等

## 規則

- 積分預設不設上限（2026-12-28 起）：`max_credits` 是選填，有給而且實際花費超過才不送出；不給就照實際價格扣，餘額不足會回錯誤。想限制的話有兩個地方：授權或建立權杖時選「每次最多花多少積分」（預設「不限」），或設環境變數 `MCP_MAX_CREDITS_PER_CALL` 當全站單次上限（預設沒有）。開發者 STUDIO 另有自己的每日上限，見該頁。
- 每日張數上限、每分鐘次數上限沿用權杖在後台的設定。
- 成人內容一律關閉；角色與場景只能用權杖帳號自己的；真人樣貌只用已取得同意的角色。
- 生成失敗自動退回積分；結果網址都是已轉存的 CDN https 網址。
- 帶 `Origin` 標頭的瀏覽器請求一律拒絕；權杖不會出現在紀錄或回應中。
- 工具失敗時回 `isError: true`，內容一律是 `{ "error": "中文說明", "code": "英文代碼", "retryable": true 或 false }`。`retryable` 是 true 才值得等一下重送（`busy` 另帶 `retry_after_seconds`）；價格相關的錯誤（`over_budget`、`over_call_limit`）另帶 `credits`。代碼和對外 API 相同，另有 `invalid_arguments`、`not_found`、`busy`、`over_budget`、`over_call_limit`、`character_not_ready`、`scene_not_ready`、`write_failed`、`internal_error`，以及網站路由直接回的 `http_狀態碼`。

## 版本與變更

`initialize` 回的 `serverInfo.version` 在工具清單或參數有變動時會調高，`instructions` 最後附最近幾筆變更（`server/agentMcp.ts` 的 `MCP_CHANGELOG`）。串接端可以記住上次的版本，不一樣時再重新檢查工具白名單。

- 1.5.0（2026-12-28）：影片模型新增 `happywan`（HappyWan：一次 2–45 秒、一鏡到底，人物自己開口說話，聲音和嘴型一起生成；720p 每秒 6、1080p 每秒 12 積分；生成較久，45 秒約 25 分鐘）。`ugc_write_script`、`ugc_make_video`、`ugc_make_videos`、`quote` 的 `video_model` 都可以填；`ugc_finish` 的 `clips_have_dialogue=true` 時配樂會自動壓低。
- 1.4.0（2026-12-28）：`drama_animate` 新增 `one_take`（預設 true）：相連的幕合成一段一次拍完（一段最長 30 秒，整集 30 秒內就是一支），拍好自動切回每一幕，積分不變；回傳多了 `takes`。設 false 就一幕一幕各自生成。
- 1.3.0（2026-12-28）：新增 `search_prompt_library`（提示詞模組庫與現成流程；帳號要由管理員在後台開通，或標記為 AI 大學會員，沒開通回 `prompt_library_not_enabled`）、`design_character`（用文字做角色定妝圖，不限真人）、`create_character`（把圖片存成角色）；`check_progress` 新增 `kind=image`；模組庫另有 34 份第三方原文（`doc_id` 讀全文，來源與授權見 `docs/third-party-prompts.md`）；新增 `admin_grant_prompt_library`（只有網站管理員的連線能用）。
- 1.2.0（2026-12-28）：積分不再有單次上限，`max_credits` 改選填；查進度的三個工具新增 `wait_seconds` 與 `poll_after_seconds`；新增 `ugc_make_videos`（一次送多段）；`ugc_write_script` 新增 `dialogue_suggestion`；新增 `relay_usage`；開發者 STUDIO 還沒開通時錯誤帶 `next`。
- 1.1.0（2026-12-27）：`ugc_write_script` 修正語言並新增 `language`；`quote` 新增 UGC 三種；`ugc_finish` 回 `credits_held`／`credits_min`，`check_progress` 回 `progress` 與實際 `credits`；新增 `ugc_make_reference_sheet`；`ugc_make_video` 新增 `reference_sheet_url` 與 `dialogue`、自動補禁止詞，WAN／Seedance 給多張關鍵幀改回錯誤；`ugc_finish` 一次最多 8 支、新增 `clips_have_dialogue`；`create_photoset` 沒選服裝時回 `note`；錯誤一律帶 `retryable`；`list_characters` 新增 `created_at`／`updated_at`；`search_library` 比對標籤的部分字。
- 1.0.0：新增 `relay_*`、`list_works`、`edit_image`、`avatar_create`、`finish_video`、漫劇演員與配樂工具。

測試：`npx tsx --tsconfig tsconfig.json scripts/test-agent-mcp.ts`
