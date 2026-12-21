// 本機試跑完片後製（不呼叫任何付費服務）：npx tsx --tsconfig tsconfig.json scripts/trial-ugc-finish.ts <資料夾>
import { promises as fs } from "fs";
import path from "path";
import { finishUgcVideo } from "../server/ugcFinish";

const dir = process.argv[2];
const out: Record<string, string> = {};
const r = await finishUgcVideo({
  videoUrls: ["https://x.b-cdn.net/a.mp4", "https://x.b-cdn.net/b.mp4"],
  shots: [
    { start: 0, seconds: 3, subtitle: "你的保濕其實做錯了" },
    { start: 3, seconds: 3, subtitle: "早上擦完還是乾" },
    { start: 6, seconds: 4, subtitle: "點連結，今天免運" },
  ],
  voice: null, music: null, coverTitle: "你的保濕其實做錯了", userFolder: "trial",
  bunny: { uploadBuffer: async (buf: Buffer, p: string) => { const f = path.join(dir, path.basename(p)); await fs.writeFile(f, buf); out[p] = f; return f; } } as any,
  download: async (url, dest) => fs.copyFile(path.join(dir, path.basename(url)), dest),
  onProgress: s => console.log("step:", s),
});
console.log(JSON.stringify({ ...r, qaMarkdown: undefined }, null, 1));
console.log(r.qaMarkdown);
