import express, { type Request, Response, NextFunction } from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { registerRoutes } from "./routes";
import { setupVite, serveStatic, log } from "./vite";
import { storage } from "./storage";
import { agentSiteBridge } from "./agentSiteBridge";
import { startStuckJobSweep } from "./stuckJobs";
import { IMAGE_COST } from "@shared/pricing";
// Telegram bot disabled — was causing 409 polling conflicts when prod and
// dev both polled the same bot token. Re-enable by restoring this import
// and the startTelegramBot() call in server.listen below.
// import { startTelegramBot } from "./telegramBot";

const app = express();
app.set("trust proxy", 1);
app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));
// Airwallex signs the exact bytes it sent, so its webhook also needs the raw body.
app.use("/api/airwallex/webhook", express.raw({ type: "*/*" }));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

const PgSession = connectPgSimple(session);

// MCP → website loopback (server/agentSiteBridge.ts): must run before express-session.
app.use(agentSiteBridge);

app.use(session({
  store: new PgSession({
    conString: process.env.DATABASE_URL,
    tableName: "session",
    createTableIfMissing: true,
  }),
  secret: process.env.SESSION_SECRET || "ai-image-generator-secret-key-2024",
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === "production",
    httpOnly: true,
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      // Service tokens and partner job data must never reach the logs.
      const sensitive = path.startsWith("/api/v1/partner") || path.startsWith("/api/admin/partner-tokens") || path.startsWith("/api/mcp") || path === "/api/auth/line/url";
      if (capturedJsonResponse && !sensitive) {
        logLine += ` :: ${JSON.stringify(capturedJsonResponse)}`;
      }

      if (logLine.length > 80) {
        logLine = logLine.slice(0, 79) + "…";
      }

      log(logLine);
    }
  });

  next();
});

(async () => {
  const server = await registerRoutes(app);

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";

    res.status(status).json({ message });
    throw err;
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (app.get("env") === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || '5000', 10);

  // 卡住的工作（重啟、當機後沒人接手）：啟動時與之後每 10 分鐘，把太久沒動靜的標成失敗並退款。
  // 只看時間：正式站有多台機器，不能在啟動時把別台正在做的工作標成失敗。
  startStuckJobSweep({
    listStuckImages: (before) => storage.listStuckImageGenerations(before),
    listStuckVideos: (before) => storage.listStuckVideoGenerations(before),
    listStuckStories: (before) => storage.listStuckStoryGenerations(before),
    failImage: (id, message) => storage.failImageGenerationAndRefund(id, message, 0),
    failVideo: (id, message) => storage.failVideoGenerationAndRefund(id, message, 0),
    failStory: (id, message) => storage.failStoryGenerationAndRefund(id, message),
    saveStoryScenes: (id, before, scenes) => storage.saveStuckStoryScenes(id, before, scenes),
    addCredits: (userId, amount, description) => storage.atomicAddCredits(userId, amount, description),
    sceneCost: IMAGE_COST,
    releaseStalledDramas: async (before) => (await import("./dramaSimple")).releaseStalledEpisodes(before),
  }, log);

  storage.fixStripeTransactionTypes().then(fixed => {
    if (fixed > 0) {
      log(`Fixed ${fixed} Stripe transaction(s) from 'refund' to 'topup'`);
    }
  }).catch(err => console.error("Error fixing Stripe transactions:", err));

  server.listen({
    port,
    host: "0.0.0.0",
    reusePort: true,
  }, () => {
    log(`serving on port ${port}`);
    import("./mediaTools").then(m => m.mediaToolsReady()).catch(console.error);
    // startTelegramBot();
  });
})();
