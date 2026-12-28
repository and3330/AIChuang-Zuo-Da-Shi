// 漫劇「AI 寫腳本」的導演模式：一次寫出導演意圖、資產清單（鎖定錨點）與十欄分鏡。
//
// 做法取自公司的「AI 短劇導演」分鏡方法，改寫成適合這裡的流程：
//   每一幕 = 一張 Seedream 分鏡圖 + 一段 WAN 3.0 圖生影片（一個鏡頭，不切鏡）→ 合成一集。
//   - 導演意圖：鉤子公式、敘事模板、故事節拍、資訊差、情緒曲線與反轉、視覺與聲音基調。
//   - 資產清單：角色 S1…、道具 P1…、場景 L1…，每項一條「鎖定錨點」（關鍵詞堆疊）。
//     每一幕記下自己畫面裡有哪些資產，伺服器把錨點原文抄進那一幕（scene.locks），
//     生圖與動態提示詞都一字不改地重複，角色、道具、場景才不會每幕長得不一樣。
//   - 分鏡欄位：景別、角度、運鏡、畫面、聲音、敘事目的、秒數、動態提示詞。
// 這裡只組文字與整理 AI 的回覆，不呼叫任何服務。

import { DRAMA_SECONDS, DIALOGUE_MAX_CHARS, dialogueChars, dialogueSeconds, finishMotionPrompt } from "@shared/dramaMotion";
import { dramaVoiceMenu, guessDramaVoice, isDramaVoice, upgradeVoice } from "@shared/dramaVoices";
import type { DramaLock } from "@shared/schema";

export const DRAMA_CAMERAS = ["push_in", "pull_out", "pan_left", "pan_right", "tilt_up", "tilt_down", "orbit", "zoom_in", "zoom_out", "static"] as const;
const FRAMINGS = ["大遠景", "遠景", "全景", "中景", "近景", "特寫", "大特寫"];
const ANGLES = ["平視", "俯拍", "仰拍", "頂拍", "微俯", "微仰"];
const PURPOSES = ["建立", "推進", "揭示", "強調", "轉場", "情緒", "內省"];

export type DramaCast = {
  /** True when the 角色 A / 角色 B reference images are attached to the request (in that order). */
  aImages: number; bImages: number; styleImages: number;
  aNotes?: string; bNotes?: string;
};

/** 漫畫模式最少要有幾幕有台詞：一半（4 格 2 句、6 格 3 句、8 格 4 句）。 */
export const comicMinLines = (count: number) => Math.ceil(count / 2);

export function dramaScriptPrompt(input: {
  pitch: string; genre: string; charA: string; charB: string; count: number; seriesAssets?: DramaLock[];
  cast?: DramaCast; storySoFar?: string; direction?: string;
  /** 長鏡頭模式：一幕 12–30 秒、2–4 個連續鏡頭，幕數少、影片模型一次拍完一整段。 */
  longTakes?: boolean;
  /** 使用者選好的畫風：G1 照抄這一段。 */
  styleLock?: string;
  /** 漫畫（簡單模式）：靠對白看懂故事，至少一半的幕要有台詞。 */
  comic?: boolean;
}): string {
  const { pitch, genre, charA, charB, count } = input;
  const series = (input.seriesAssets ?? []).slice(0, 16);
  const cast = input.cast;
  const castLines: string[] = [];
  if (cast) {
    let n = 1;
    const range = (k: number) => { const r = k > 1 ? `第 ${n}–${n + k - 1} 張` : `第 ${n} 張`; n += k; return r; };
    if (cast.aImages) castLines.push(`附圖${range(cast.aImages)}是角色 A「${charA}」的參考圖。`);
    if (cast.bImages) castLines.push(`附圖${range(cast.bImages)}是角色 B「${charB}」的參考圖。`);
    if (cast.styleImages) castLines.push(`附圖${range(cast.styleImages)}是畫風參考（只看畫風、色調、光線，不看內容）。`);
    if (cast.aNotes?.trim()) castLines.push(`角色 A 補充：${cast.aNotes.trim().slice(0, 300)}`);
    if (cast.bNotes?.trim()) castLines.push(`角色 B 補充：${cast.bNotes.trim().slice(0, 300)}`);
  }
  const castBlock = castLines.length
    ? `\n【角色與畫風參考】\n${castLines.join("\n")}\n角色的長相以參考圖為準：S1 一定是角色 A，S2 一定是角色 B，它們的 lock 照參考圖裡看得到的臉、髮型、髮色、體型與服裝寫，不能自己改。畫風參考要寫進 G1。\n`
    : `\nS1 是角色 A，S2 是角色 B。\n`;
  const storyBlock = input.storySoFar?.trim()
    ? `\n【前情】\n${input.storySoFar.trim().slice(0, 2500)}\n這一集接在前情後面：不要重演已經發生的事，延續角色的處境、關係與未解的懸念；開場鉤子可以承接上一集留下的懸念。\n`
    : "";
  const directionBlock = input.direction?.trim()
    ? `\n【已選定的方向】\n${input.direction.trim().slice(0, 600)}\n導演意圖的鉤子與敘事模板照這個方向寫。\n`
    : "";
  const seriesBlock = series.length
    ? `\n【前幾集已經定好的資產】\n${series.map(a => `${a.id}｜${a.name}｜${a.lock}`).join("\n")}\n這是同一部劇：同一個角色、道具、場景再出現時，沿用上面的 id、name 與 lock 原文，一個字都不要改，也要列進 assets；新的資產用上面沒用過的編號。\n`
    : "";
  // 還沒取名字的角色請 AI 取，畫面上才不會出現「角色A」
  const unnamed = [charA === "角色A" ? "S1" : "", charB === "角色B" ? "S2" : ""].filter(Boolean);
  const nameBlock = unnamed.length ? `\n${unnamed.join("、")} 還沒有名字：劇情概念裡有名字就用那個，沒有就取一個符合故事的名字（2 到 3 個字），寫在它的 name。\n` : "";
  const styleBlock = input.styleLock?.trim() ? `\n【指定畫風】${input.styleLock.trim()}\nG1 的 lock 照抄這一段，視聽基調也配合它。\n` : "";
  return `你是短劇導演兼分鏡師。你不是劇本的執行者，而是資訊的組織者：決定觀眾看到什麼、什麼時候看到、什麼永遠不讓他看到。
這一集是直式短劇（漫劇）：每一幕先用 Seedream 5.5 生成一張分鏡圖，再用 WAN 3.0 圖生影片把這張圖變成「一個鏡頭」的動畫（一幕不切鏡），最後各幕接成一集。

【劇情概念】${pitch}
【類型】${genre}
【角色 A 名稱】${charA}
【角色 B 名稱】${charB}
【總幕數】${count}
${seriesBlock}${castBlock}${nameBlock}${styleBlock}${storyBlock}${directionBlock}
一、導演意圖 intent（繁體中文，6 行以內，每行「項目｜內容」）
- 鉤子｜從「誤會／資訊差、身分反差、時間壓力、情緒累積、規則禁忌、冷開場倒敘」選一種，寫出前 3 秒讓觀眾心裡冒出的疑問
- 敘事模板｜從「克制悲劇、釋放場景、懸疑公式、遮蔽敘事、循環敘事、受限空間、童話變奏」選一到兩種
- 故事節拍｜3 到 6 個節拍，只寫因果與轉折（① … → ② … → ③ …）
- 資訊差｜觀眾知道什麼、角色不知道什麼
- 情緒與反轉｜情緒曲線；反轉在第幾幕。三分之一處前建立衝突，四分之三處前到高潮，最後留一拍餘韻；這麼短的片反轉最多兩次
- 視聽基調｜色調與主光源、要避免的畫面；環境音；配樂方向（配樂在後製加，不寫進畫面）

二、資產清單 assets
找出所有角色、關鍵道具與場景。每項給 id（角色 S1、S2…，道具 P1、P2…，場景 L1、L2…）、name（簡短名稱）、lock（鎖定錨點）。
另外一定要有一項 G1「畫風」：整集共用的畫風、媒材、色調、主光源與質感（15 個詞以內），伺服器會把它加進每一幕。
角色另外給 voice（配音聲線），從這些挑一個符合性別與年齡的：${dramaVoiceMenu()}。不同角色用不同聲線。
角色要一眼分得出來：每個角色的年齡感、身形輪廓、髮型、服裝主色至少有兩項明顯不同；服裝要看得出這個人的身分與性格（職業、家境、習慣），不要每個人都穿一樣的款式。沒有給名字的角色由你取名：符合故事的年代、地區與身分，兩到三個字，好唸，角色之間的名字不要同音或同一個字開頭。
lock 是用逗號分隔的關鍵詞堆疊，不寫句子，只寫鏡頭看得到的東西：
- 角色：年齡感、臉部特徵、髮型髮色、體型、核心服裝與配色、明顯標記（20 個詞以內）
- 道具：形狀、材質、顏色、特徵（10 個詞以內）
- 場景：建築或空間、陳設、光線、色調（15 個詞以內）
有反轉或隱藏身分時，lock 只寫中性的外觀，不能洩漏反轉。

三、分鏡 scenes（共 ${count} 幕，${input.longTakes ? "長鏡頭模式：每一幕是一整段戲，見下方說明" : "每一幕就是一個鏡頭"}）
1. purpose：每一幕都要有存在的理由。從「${PURPOSES.join("、")}」選一個標籤，加一句理由，格式「標籤｜理由」（例：「揭示｜照片背面寫著她的名字」）。說不出理由的幕就和別的幕合併。
2. 第 1 幕是鉤子：第一格畫面本身就要拋出疑問。
3. description：繁體中文 60 到 120 字，只寫看得見的東西，用肯定句（不要寫「沒有人」「沒有文字」這類否定句，模型反而會畫出來）：地點、角色的動作與表情（用「他／她」或稱謂，不寫角色名）、光線、構圖，關鍵道具要點名。用動作句，不寫心理狀態（✔「她把燈舉高」✘「她很害怕」）。情緒越重，表達越輕；整集至少一幕用遮蔽手法（遮擋、畫外音、剪影、延遲揭示）。
   會讓 AI 出錯的畫面要避開：招牌、螢幕、紙張寫成空白的；不要寫鏡子、玻璃倒影（會多出第二張臉）；兩人同框時寫明「畫面裡只有他們兩人」；一隻手只做一件事；精細手勢與精確的道具操作做不出來，改用前後兩幕交代（動作前、結果）。
4. framing（景別）從「${FRAMINGS.join("、")}」選一個；angle（角度）從「${ANGLES.join("、")}」選一個；相鄰兩幕的景別要有變化。
5. cameraMovement 從以下選一個：${DRAMA_CAMERAS.join(" / ")}
6. assetIds：這一幕畫面裡會出現的資產 id（角色、道具、場景都要列）；有台詞時，說話的角色放第一個。
6.1 speaker：有台詞時，填說這句話的角色 id（例如 "S2"），配音和漫畫上的名字都照這個；沒有台詞就空字串。
7. dialogue：${input.comic
    ? `這一集也會當漫畫看，讀者靠對白看懂故事：${count} 幕裡至少 ${comicMinLines(count)} 幕要有台詞，兩個角色都要開口，看完台詞就知道他們是誰、發生什麼事、結局是什麼。台詞口語、簡短、像真人說話，不要旁白；劇情概念裡有給的台詞優先照用。其餘的幕填空字串。`
    : "台詞要少而精，最多一半的幕有台詞，能用動作表達的就不要說出口；劇情概念裡有給的台詞優先照用。沒有就空字串。"}一幕只有一個人說話，兩人對話就拆成兩幕輪流拍（正反打），中間可以插一幕聽的人的反應。
   台詞的寫法：先問「這句需要說出口嗎？」畫面已經交代的事不說，沉默也是一句台詞。台詞是用說的不是寫的：短句、口語、可以有語助詞與說到一半的停頓。每個角色的口氣要不同（用詞、句子長短、會不會把話說完），遮住名字也分得出是誰說的。角色不說自己的心情（✘「我好難過」），不向對方解釋兩人都知道的事（✘「你也知道，我們結婚三年了」），改用具體的事帶出來。
   寫完全部台詞後，當成第一次看、沒看過劇情概念的觀眾，只看畫面和台詞從頭讀一遍：看不懂誰是誰、為什麼吵、最後怎麼了，就回頭改畫面或補一句台詞；多餘的台詞刪掉。台詞每秒約 4 個字，一幕最多 ${DIALOGUE_MAX_CHARS} 字。
7.1 emotion：有台詞時，這句怎麼說（4 到 10 字，例如「壓低聲音、帶著怒氣」「哽咽、斷斷續續」）；沒有台詞就空字串。
8. sound：這一幕的聲音（環境音、動作音效、呼吸或嘆氣等人聲），20 字以內，不寫配樂。
9. useCharA、useCharB：這一幕是否需要該角色出現（boolean）。
10. seconds：這一幕動畫的秒數，${DRAMA_SECONDS.planMin} 到 ${DRAMA_SECONDS.planMax} 的整數，依內容決定，不要每幕都一樣：鉤子、反應鏡頭、特寫 3 到 4 秒；有台詞的幕至少要「台詞字數 ÷ 4 再加 1」秒，不然會講不完；建立場景、動作戲、高潮與收尾 6 到 10 秒。
    整集各幕的 seconds 加總盡量不超過 ${DRAMA_SECONDS.max}：這樣整集可以一次拍完，人物和畫面最連貫。台詞多、真的需要才超過，不要為了湊長度把秒數加大。相鄰兩幕會接在同一支影片裡，角色的位置、手上的東西、時間與天氣要接得上。
11. title：4 到 8 字的幕名。
13. transition：這一幕的動作要不要剛好收在下一幕的畫面（例如走進門、鏡頭推向下一個地點）。是就填 true，整集最多兩幕，最後一幕不能是 true；其他填 false。
12. videoPrompt：這一幕的動態提示詞，繁體中文、120 字以內、不分點。影片模型已經看得到分鏡圖（它就是第一格），不要重述畫面，只寫接下來 seconds 秒發生的變化，依序是：
    - 首幀錨點：從主角的 lock 挑 3 到 6 個不會變的特徵（臉、髮型、體型、核心服裝），一字不改地照抄，點出主體
    - 主體動態：一個主要動作加一個微動作（眼神、呼吸、髮絲、手指），幅度要能在 seconds 秒內自然做完
    - 背景動態：環境裡一個會動的東西；沒有就寫背景保持穩定
    - 運鏡：只用一種，和 cameraMovement 一致，並寫出速度
    - 氛圍變化：光線或情緒從什麼走向什麼
    對話與情緒戲用細微動態；追逐、打鬥、衝突才用大動態。有台詞時讓說話的人有開口說話的口型，但不寫出台詞文字。開場承接上一幕的結尾，收尾朝下一幕過渡。不切鏡頭、不新增人物或物件。
${input.longTakes ? `
【長鏡頭模式（覆蓋上面第 7、10、12 條）】影片模型一次可以拍 30 秒，所以一幕是一整段戲，不是一個鏡頭：
- 同一個地點、同一批角色、時間連續的戲放在同一幕；換地點或跳時間才換幕。整集 ${count} 幕。
- seconds：${DRAMA_SECONDS.longPlanMin} 到 ${DRAMA_SECONDS.longPlanMax} 的整數。
- description 寫這一段開場第一個畫面（它會畫成分鏡圖，當影片的第一格）。
- dialogue 仍然只放一個人的一句台詞（會配音），${DIALOGUE_MAX_CHARS} 字以內；其他角色的反應用動作表達。
- videoPrompt：繁體中文、400 字以內，分成 2 到 4 個鏡頭，格式「鏡頭1（0-6秒）景別，畫面與動作，運鏡。鏡頭2（6-12秒）…」，秒數加總等於 seconds。鏡頭之間要有景別變化（遠→中→近或正反打），動作接得上；每個鏡頭都照抄角色 lock 的 3 到 6 個特徵。可以切鏡頭，但不新增沒列在 assetIds 的人物。
` : ""}
全部規則：畫面裡不出現任何文字、字幕或招牌字；不寫真人、導演或藝術家的名字；恐怖與暴力只用暗示，不呈現血腥；角色一律是成年人。

請只回傳 JSON，不要任何其他說明文字：
{
  "intent": "鉤子｜…\\n敘事模板｜…\\n故事節拍｜…\\n資訊差｜…\\n情緒與反轉｜…\\n視聽基調｜…",
  "assets": [
    { "id": "S1", "name": "名稱", "lock": "關鍵詞, 關鍵詞, …", "voice": "Leda" },
    { "id": "L1", "name": "名稱", "lock": "關鍵詞, 關鍵詞, …" },
    { "id": "G1", "name": "畫風", "lock": "關鍵詞, 關鍵詞, …" }
  ],
  "scenes": [
    {
      "title": "幕名稱",
      "purpose": "建立｜理由",
      "framing": "中景",
      "angle": "平視",
      "cameraMovement": "push_in",
      "description": "畫面描述…",
      "assetIds": ["S1", "L1"],
      "speaker": "S1",
      "dialogue": "一句台詞或空字串",
      "emotion": "台詞的語氣或空字串",
      "sound": "雨聲、遠處車聲",
      "useCharA": true,
      "useCharB": false,
      "seconds": 5,
      "transition": false,
      "videoPrompt": "動態提示詞…"
    }
  ]
}`;
}

export type DramaScriptScene = {
  title: string; description: string; dialogue: string; cameraMovement: string;
  useCharA: boolean; useCharB: boolean;
  plannedSeconds?: number; videoPrompt?: string; endOnNext?: boolean;
  framing?: string; angle?: string; sound?: string; purpose?: string; locks?: DramaLock[];
  dialogueEmotion?: string;
};
export type DramaScript = { intent: string; assets: DramaLock[]; scenes: DramaScriptScene[]; warnings: string[] };

const str = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

/** Tidy the model's JSON: clamp every field, keep only known assets, copy each scene's locks word for word. */
/**
 * 把說話的角色排到資產清單最前面。配音聲線與漫畫對白框上的名字都取「第一個角色」，
 * 模型有時會忘記照順序列，所以另外讓它寫明 speaker，再由這裡排好。
 * speaker 不是已知的角色（S…）就照原本的順序；說話的人沒被列進畫面時補進去（這一幕要拍他開口）。
 */
export function speakerFirst(ids: string[], speaker: string, known: (id: string) => boolean): string[] {
  if (!/^S\d{1,2}$/.test(speaker) || !known(speaker)) return ids;
  return [speaker, ...ids.filter(id => id !== speaker)];
}

export function parseDramaScript(raw: any, count: number, seriesAssets: DramaLock[] = [], opts: { castMapped?: boolean; longTakes?: boolean } = {}): DramaScript {
  const assets: DramaLock[] = [];
  const seen = new Set<string>();
  const series = new Map(seriesAssets.map(a => [a.id, a]));
  for (const a of Array.isArray(raw?.assets) ? raw.assets : []) {
    const id = str(a?.id, 4).toUpperCase();
    const lock = str(a?.lock, 240);
    if (!/^[SPLG]\d{1,2}$/.test(id) || !lock || seen.has(id)) continue;
    seen.add(id);
    const asset: DramaLock = { id, name: str(a?.name, 30) || id, lock };
    if (id[0] === "S") {
      const prior = series.get(id)?.voice;
      asset.voice = isDramaVoice(a?.voice) ? upgradeVoice(a.voice, lock) : prior && isDramaVoice(prior) ? upgradeVoice(prior, lock) : guessDramaVoice(lock, assets.filter(x => x.id[0] === "S").length);
    }
    assets.push(asset);
    if (assets.length >= 16) break;
  }
  // 沿用前幾集的資產：模型只寫了 id 沒寫進 assets 也補回來
  const usedIds = new Set<string>((Array.isArray(raw?.scenes) ? raw.scenes : []).flatMap((sc: any) => Array.isArray(sc?.assetIds) ? sc.assetIds.map((x: unknown) => str(x, 4).toUpperCase()) : []));
  for (const id of Array.from(usedIds)) {
    const a = series.get(id);
    if (a && !seen.has(id) && assets.length < 16) { seen.add(id); assets.push(a); }
  }
  // 畫風（G1）每一幕都要帶：模型漏寫了，沿用前幾集的
  if (!seen.has("G1") && series.get("G1") && assets.length < 16) { seen.add("G1"); assets.push(series.get("G1")!); }
  const style = assets.find(a => a.id === "G1");
  const byId = new Map(assets.map(a => [a.id, a]));
  const cameras = new Set<string>(DRAMA_CAMERAS);

  const scenes = (Array.isArray(raw?.scenes) ? raw.scenes : []).slice(0, count).map((s: any, i: number): DramaScriptScene => {
    const cm = str(s?.cameraMovement, 40);
    const dialogue = str(s?.dialogue, 100);
    const sec = Math.max(Math.round(Number(s?.seconds)) || 0, dialogueSeconds(dialogue));
    const [lo, hi] = opts.longTakes ? [DRAMA_SECONDS.longPlanMin, DRAMA_SECONDS.longPlanMax] : [DRAMA_SECONDS.planMin, DRAMA_SECONDS.planMax];
    const plannedSeconds = sec > 0 ? Math.max(lo, Math.min(hi, sec)) : undefined;
    const videoPrompt = finishMotionPrompt(str(s?.videoPrompt, opts.longTakes ? 900 : 400));
    const listed: string[] = Array.isArray(s?.assetIds) ? s.assetIds.map((x: unknown) => str(x, 4).toUpperCase()) : [];
    // 模型另外寫明誰在說話時，把那個角色排到最前面：配音的聲線和漫畫上的名字都看第一個角色。
    const ids = speakerFirst(listed, dialogue ? str(s?.speaker, 4).toUpperCase() : "", id => byId.has(id));
    // 角色 → 道具 → 場景，各只出現一次；同類保留原本順序，說話的角色才會排第一
    const order = (id: string) => "SPGL".indexOf(id[0]);
    if (style && !ids.includes("G1")) ids.push("G1");
    const locks = Array.from(new Set(ids)).filter(id => byId.has(id)).sort((a, b) => order(a) - order(b)).map(id => byId.get(id)!);
    // 有角色參考圖時 S1＝角色 A、S2＝角色 B：出場與否以這一幕列出的資產為準
    const castFlags = opts.castMapped && ids.some(x => x[0] === "S")
      ? { useCharA: ids.includes("S1"), useCharB: ids.includes("S2") }
      : { useCharA: s?.useCharA !== false, useCharB: s?.useCharB !== false };
    const emotion = dialogue ? str(s?.emotion, 30) : "";
    return {
      title: str(s?.title, 30) || `第 ${i + 1} 幕`,
      description: str(s?.description, 500),
      dialogue,
      cameraMovement: cameras.has(cm) ? cm : "",
      ...castFlags,
      ...(emotion ? { dialogueEmotion: emotion } : {}),
      ...(plannedSeconds ? { plannedSeconds } : {}),
      ...(videoPrompt ? { videoPrompt } : {}),
      ...(str(s?.framing, 10) ? { framing: str(s?.framing, 10) } : {}),
      ...(str(s?.angle, 10) ? { angle: str(s?.angle, 10) } : {}),
      ...(str(s?.sound, 60) ? { sound: str(s?.sound, 60) } : {}),
      ...(str(s?.purpose, 60) ? { purpose: str(s?.purpose, 60) } : {}),
      ...(locks.length ? { locks } : {}),
      ...(s?.transition === true ? { endOnNext: true } : {}),
    };
  }).filter((s: DramaScriptScene) => s.description);
  // 轉場最多兩幕，最後一幕沒有下一幕可以接
  let transitions = 0;
  scenes.forEach((sc: DramaScriptScene, i: number) => {
    if (!sc.endOnNext) return;
    if (i === scenes.length - 1 || transitions >= 2) delete sc.endOnNext; else transitions++;
  });

  const intent = str(raw?.intent, 1500);
  return { intent, assets, scenes, warnings: dramaScriptWarnings({ intent, assets, scenes }, count) };
}

/** 寫完腳本的品質關卡（對照公司「AI 短劇導演」的第 8 步）。只回報，不擋。 */
export function dramaScriptWarnings(script: { intent: string; assets: DramaLock[]; scenes: DramaScriptScene[] }, count: number): string[] {
  const w: string[] = [];
  const { scenes } = script;
  if (scenes.length < count) w.push(`要 ${count} 幕，AI 只寫出 ${scenes.length} 幕。`);
  if (!/鉤子｜/.test(script.intent)) w.push("導演意圖沒有寫鉤子。");
  if (!script.assets.some(a => a.id === "G1")) w.push("沒有畫風鎖定（G1），各幕畫風可能不一致。");
  const noPurpose = scenes.map((s, i) => (s.purpose?.includes("｜") ? 0 : i + 1)).filter(Boolean);
  if (noPurpose.length) w.push(`第 ${noPurpose.join("、")} 幕沒有寫敘事目的。`);
  const long = scenes.map((s, i) => (dialogueChars(s.dialogue) > DIALOGUE_MAX_CHARS ? i + 1 : 0)).filter(Boolean);
  if (long.length) w.push(`第 ${long.join("、")} 幕台詞超過 ${DIALOGUE_MAX_CHARS} 字，可能講不完，建議拆成兩幕。`);
  const talky = scenes.filter(s => s.dialogue).length;
  if (scenes.length >= 4 && talky > Math.ceil(scenes.length * 0.6)) w.push(`${talky} 幕都有台詞，偏多；能用動作表達的可以拿掉。`);
  const veil = /遮|背影|剪影|畫外|門縫|模糊|陰影|逆光|只露|延遲/;
  if (scenes.length >= 3 && !scenes.some(s => veil.test(s.description))) w.push("整集沒有用到遮蔽手法（遮擋、剪影、畫外音、延遲揭示）。");
  for (let i = 1; i < scenes.length; i++) {
    if (scenes[i].framing && scenes[i].framing === scenes[i - 1].framing) { w.push(`第 ${i}、${i + 1} 幕景別相同，畫面會單調。`); break; }
  }
  if (/字|招牌寫著|螢幕上顯示/.test(scenes.map(s => s.description).join(""))) w.push("有幕的畫面描述提到文字，生圖可能出現亂碼字。");
  return w;
}

/* ───────────── 方向三選一、前情、下一集、故事匯入 ───────────── */

export type DramaDirection = { title: string; hook: string; template: string; logline: string };

export function dramaDirectionsPrompt(input: { pitch: string; genre: string; charA: string; charB: string; storySoFar?: string }): string {
  return `你是短劇導演。依下面的劇情概念，提出 3 個明顯不同的拍法，讓使用者挑一個。
【劇情概念】${input.pitch}
【類型】${input.genre}
【角色】A：${input.charA}；B：${input.charB}
${input.storySoFar?.trim() ? `【前情】${input.storySoFar.trim().slice(0, 1500)}\n` : ""}
每個方向用不同的鉤子（誤會／資訊差、身分反差、時間壓力、情緒累積、規則禁忌、冷開場倒敘）與敘事模板（克制悲劇、釋放場景、懸疑公式、遮蔽敘事、循環敘事、受限空間、童話變奏）。
title 8 字以內；hook 寫前 3 秒觀眾看到什麼、心裡冒出什麼疑問（40 字以內）；template 寫用了哪個敘事模板；logline 一句話講完整集（60 字以內）。角色一律是成年人，不寫血腥與性暗示。
只回傳 JSON：{"directions":[{"title":"","hook":"","template":"","logline":""}]}`;
}

export function parseDramaDirections(raw: any): DramaDirection[] {
  return (Array.isArray(raw?.directions) ? raw.directions : []).slice(0, 3).map((d: any) => ({
    title: str(d?.title, 20), hook: str(d?.hook, 120), template: str(d?.template, 40), logline: str(d?.logline, 200),
  })).filter((d: DramaDirection) => d.logline || d.hook);
}

/** 把前幾集壓成一段「前情」：每集的導演意圖節拍與各幕的目的、台詞，給寫下一集的 AI 看。 */
export function storySoFarText(episodes: Array<{ episodeNumber: number; title: string; scenes: any[] }>, maxChars = 2500): string {
  const parts = episodes
    .slice()
    .sort((a, b) => a.episodeNumber - b.episodeNumber)
    .map(ep => {
      const intent = String(ep.scenes.find((s: any) => s?.directorIntent)?.directorIntent ?? "");
      const beats = intent.split("\n").find(l => l.startsWith("故事節拍｜"))?.replace("故事節拍｜", "") ?? "";
      const lines = ep.scenes.map((s: any, i: number) => {
        const bits = [s?.title, s?.purpose?.split("｜")[1], s?.dialogue ? `「${String(s.dialogue).slice(0, 40)}」` : ""].filter(Boolean);
        return bits.length ? `${i + 1}. ${bits.join("，")}` : "";
      }).filter(Boolean);
      return `第 ${ep.episodeNumber} 集「${ep.title}」${beats ? `\n節拍：${beats}` : ""}\n${lines.join("\n")}`;
    });
  // 太長時保留最近的集數
  let out = parts.join("\n\n");
  while (out.length > maxChars && parts.length > 1) { parts.shift(); out = `（更早的集數省略）\n${parts.join("\n\n")}`; }
  return out.slice(-maxChars);
}

export type NextEpisodePlan = { title: string; pitch: string; recap: string };

export function nextEpisodePrompt(input: { projectTitle: string; genre: string; description?: string; charA: string; charB: string; storySoFar: string; nextNumber: number }): string {
  return `你是短劇的編劇統籌。這部劇「${input.projectTitle}」（${input.genre}）已經拍到第 ${input.nextNumber - 1} 集，請規劃第 ${input.nextNumber} 集。
${input.description?.trim() ? `【這部劇的設定】${input.description.trim().slice(0, 600)}\n` : ""}【角色】A：${input.charA}；B：${input.charB}
【前情】
${input.storySoFar}

先整理劇情進度，再提出下一集：
- recap：到目前為止的劇情狀態，100 到 200 字，寫清楚角色現在在哪、彼此關係、誰知道了什麼、還沒解開的懸念。
- title：第 ${input.nextNumber} 集的集名，4 到 10 字。
- pitch：第 ${input.nextNumber} 集的劇情概念，80 到 200 字：開場要接上一集留下的懸念，這集要推進一個新的衝突或揭示一件事，結尾再留一個讓人想看下一集的懸念。不要重演已經發生的事。
角色一律是成年人，不寫血腥與性暗示。只回傳 JSON：{"recap":"","title":"","pitch":""}`;
}

export function parseNextEpisode(raw: any): NextEpisodePlan | null {
  const plan = { title: str(raw?.title, 40), pitch: str(raw?.pitch, 600), recap: str(raw?.recap, 800) };
  return plan.pitch ? plan : null;
}

export type StoryOutline = { characters: { name: string; description: string }[]; episodes: { title: string; pitch: string }[] };

/** 故事匯入第一步：把長篇故事切成幾集，每集一段劇情概念；之後每集再用導演模式寫腳本。 */
export function storyOutlinePrompt(rawText: string, episodeCount: number): string {
  return `你是短劇的編劇統籌。把下面的故事改編成 ${episodeCount} 集直式短劇（每集約 30 到 60 秒）。
- characters：1 到 3 位主要角色，name 與 description（外型 30 到 60 字：年齡感、臉、髮型髮色、體型、服裝；再加一句個性）。第一位是角色 A，第二位是角色 B。
- episodes：共 ${episodeCount} 集，每集 title（4 到 10 字）與 pitch（80 到 200 字的劇情概念）。每集要有自己的衝突與轉折，結尾留懸念接下一集；照故事順序，不要漏掉關鍵事件，也不要每集重複。
角色一律是成年人，不寫血腥與性暗示。只回傳 JSON：{"characters":[{"name":"","description":""}],"episodes":[{"title":"","pitch":""}]}

【原始故事】
${rawText}`;
}

export function parseStoryOutline(raw: any, episodeCount: number): StoryOutline {
  return {
    characters: (Array.isArray(raw?.characters) ? raw.characters : []).slice(0, 3)
      .map((c: any) => ({ name: str(c?.name, 60), description: str(c?.description, 600) })).filter((c: any) => c.name),
    episodes: (Array.isArray(raw?.episodes) ? raw.episodes : []).slice(0, episodeCount)
      .map((e: any, i: number) => ({ title: str(e?.title, 60) || `第 ${i + 1} 集`, pitch: str(e?.pitch, 800) })).filter((e: any) => e.pitch),
  };
}

/** Pull the first JSON object out of a model reply (fenced or bare). */
export function extractJson(text: string, mustHave?: string): any | null {
  const tryParse = (s: string) => { try { return JSON.parse(s); } catch { return null; } };
  const cands: string[] = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1];
  if (fenced) cands.push(fenced.trim());
  if (mustHave) { const m = text.match(new RegExp(`\\{[\\s\\S]*"${mustHave}"[\\s\\S]*\\}`)); if (m) cands.push(m[0]); }
  const any = text.match(/\{[\s\S]*\}/)?.[0];
  if (any) cands.push(any);
  for (const c of cands) { const v = tryParse(c); if (v && (!mustHave || v[mustHave] !== undefined)) return v; }
  return null;
}
