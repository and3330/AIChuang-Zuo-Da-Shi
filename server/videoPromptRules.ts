// 影片提示詞優化（首頁影片的「①AI優化」「②Seed優化」）給 AI 的寫法。
// 舊版叫 AI 加上 cinematic、4K、high quality 這類空話，影片模型看不懂也不會變好。
// 新寫法整理自公司的文生影片、圖生影片提示詞方法：寫看得見的東西和一個清楚的動作。

export type VideoEnhanceStep = "ai" | "claude";
export type VideoEnhanceMode = "text-to-video" | "image-to-video";

/** 不可以出現在優化結果裡的空話（測試也用這份名單檢查提示詞沒有叫 AI 加這些字）。 */
export const VIDEO_BUZZWORDS = ["cinematic", "4K", "8K", "masterpiece", "high quality", "highly detailed", "ultra realistic", "award-winning"];

const SHARED_ZH = `寫法：
1. 只寫看得見的東西。不用「美麗」「震撼」「夢幻」「唯美」這類形容詞，改寫具體的物件、材質、顏色與光從哪裡來（例如「雨後柏油路映著紅色招牌的光」）。
2. 一個鏡頭只做一件事：一個主要動作，加一種運鏡（緩慢推近、跟拍、固定、手持微晃、環繞、拉遠，擇一）。動作要小、要合理，幾秒內做得完。
3. 加一個隨時間發生的變化：光線、風、霧、倒影或背景裡的動靜。
4. 保留原文的主體、人物、場景與意圖，不換掉、不刪掉；原文沒寫的規格、品牌、名人不要加。
5. 不要寫畫質與風格的空話，也不要寫字幕、文字、浮水印。
6. 只回覆優化後的提示詞，一整段，不要條列、引號或說明。`;

const SHARED_EN = `Rules:
1. Concrete nouns only: name the objects, materials, colours and where the light comes from. No subjective adjectives (beautiful, stunning, dreamy) and no quality or style filler such as ${VIDEO_BUZZWORDS.map(w => `"${w}"`).join(", ")}.
2. One shot does one thing: one main action plus one camera move (slow push-in, tracking, locked-off, handheld sway, orbit or pull-back). Keep the action small and physically plausible for a few seconds of footage.
3. Add one change over time: light, wind, mist, reflections or background movement.
4. Keep every subject, person, place and intention from the original. Do not add brands, real people, specs or on-screen text.
5. Sound, if any, is only what would be heard in the scene. No dialogue, narration, music or subtitles.
6. Return only the English prompt as one paragraph, nothing else.`;

/** 依步驟與模式組出給 AI 的指示。 */
export function videoEnhanceInstruction(step: VideoEnhanceStep, mode: VideoEnhanceMode): string {
  const photo = mode === "image-to-video";
  if (step === "ai") {
    return photo
      ? `你是影片動態提示詞設計師。使用者要讓一張照片動起來，下面是他寫的描述。影片模型已經看得到那張照片，所以不要重新描述畫面裡有什麼，只用半句話點出主體，其餘都寫「接下來幾秒發生什麼變化」。照片裡沒有的東西不要編。\n${SHARED_ZH}\n7. 用和原文相同的語言，中文 50 到 90 字。`
      : `你是影片提示詞設計師。下面是使用者寫的影片描述，請補成一段可以直接拍的畫面。原文沒交代的時間、光線、地點、服裝，由你決定一個合理的設定。\n${SHARED_ZH}\n7. 用和原文相同的語言，中文 60 到 110 字。先交代景別（特寫、半身、全身、遠景）。`;
  }
  return photo
    ? `You are an image-to-video prompt writer. Turn the description below into an English motion prompt for a model that already sees the still image as its first frame. Anchor the subject in half a sentence, then spend the words on what changes over time: subject motion, camera move, light and atmosphere. Do not invent anything that is not in the image.\n${SHARED_EN}\n7. 40 to 70 words.`
    : `You are a text-to-video prompt writer. Turn the description below into an English prompt for one continuous shot. Open with the shot size (close-up, medium, full, wide), then the subject and its single action, the camera move, the light and the setting.\n${SHARED_EN}\n7. 50 to 80 words.`;
}
