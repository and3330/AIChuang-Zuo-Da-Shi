# 我的聲音（聲音複製）

使用者在「帳戶設定 → 我的聲音」錄一段 10 到 60 秒的話，存成自己的聲音；做數位人時可以選它。

## 為什麼直連 ElevenLabs

AtlasCloud 上的 ElevenLabs 配音只收預設聲線或公開聲音庫，私人複製的聲音用不了。
所以這一塊例外直連 ElevenLabs（老闆 2026-12-27 同意），其他生成照舊只走 AtlasCloud。

## 設定

| 環境變數 | 說明 |
|---|---|
| `ELEVENLABS_API_KEY` | 必填。沒設就整個功能顯示「還沒開通」，其他功能不受影響。開發與正式環境各設一個。 |
| `ELEVENLABS_VOICE_SLOTS` | 選填，預設 8。ElevenLabs 方案能放幾個複製聲音；請設得比方案上限少一兩個。 |
| `ELEVENLABS_TTS_MODEL` | 選填，預設 `eleven_multilingual_v2`。 |

另外需要 Bunny CDN 與 ffmpeg（錄音一律轉成單聲道 mp3）。

## 建表（不要用 db:push）

```sql
CREATE TABLE IF NOT EXISTS custom_voices (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL,
  name text NOT NULL,
  sample_url text NOT NULL,
  sample_seconds real,
  provider_voice_id text,
  consent_phrase text NOT NULL,
  consent_at timestamp NOT NULL DEFAULT now(),
  last_used_at timestamp,
  created_at timestamp DEFAULT now()
);
CREATE INDEX IF NOT EXISTS custom_voices_user_idx ON custom_voices (user_id);
```

## 怎麼運作

- `POST /api/voices`：驗證（名字、錄音、畫面上的句子、同意、最多 3 個）→ ffmpeg 轉檔量秒數 → 樣本存 Bunny → 建到 ElevenLabs。建不起來就整筆收掉。
- `DELETE /api/voices/:id`：ElevenLabs 上的聲音、Bunny 上的樣本、資料列三個都刪。ElevenLabs 沒刪成功就回錯誤，不會假裝刪好。
- 名額輪替：ElevenLabs 帳號的聲音名額有限。要用一個不在 ElevenLabs 上的聲音時，如果名額滿了，先把最久沒用的那個從 ElevenLabs 刪掉（樣本還在我們這邊），再把要用的建上去。
- ElevenLabs 上的聲音名稱只放我們的 id 前八碼，不放使用者名稱或帳號。
- 數位人：`voice` 填 `my:<id>`。只能用自己的聲音。每支多收 `CUSTOM_VOICE_SURCHARGE`（2）積分，失敗全額退。

## 沒開放的地方

- MCP 的 `avatar_create` 只收內建聲線，Agent 不能用「我的聲音」。
- 開發者 STUDIO 的中轉站照舊排除聲音複製類模型。
- 漫劇與 UGC 旁白還沒接。

## 還沒做的

- 畫面上的句子有記錄，但沒有自動比對錄音內容是不是真的唸了那句話。
- 沒有「直接上傳一段錄音讓數位人對嘴」的模式（要先解決錄音內容的檢查）。

程式：`shared/customVoice.ts`、`server/customVoice.ts`、`server/customVoiceStore.ts`、`server/elevenLabs.ts`、`client/src/components/MyVoicesPanel.tsx`。測試：`scripts/test-custom-voice.ts`。
