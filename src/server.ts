
import http from "node:http";
import express, {
  type Request,
  type Response,
} from "express";

import cors from "cors";
import { Server as IOServer } from "socket.io";

import { config } from "./config.js";
import { db } from "./db.js";
import { redis } from "./redis.js";

import { attachChatController } from "./chat/chat.controller.js";
import { startRedisBridge } from "./bridge/redis_bridge.js";

const app = express();

// ========================================
// MIDDLEWARE
// ========================================

app.use(
  cors({
    origin: config.corsOrigins.length
      ? config.corsOrigins
      : true,
    credentials: true,
  })
);

app.use(express.json({ limit: "2mb" }));

// ========================================
// HTTP SERVER
// ========================================

const httpServer = http.createServer(app);

// ========================================
// SOCKET.IO SERVER
// ========================================

const io = new IOServer(httpServer, {
  cors: {
    origin: config.corsOrigins.length
      ? config.corsOrigins
      : true,
    credentials: true,
  },

  transports: ["websocket", "polling"],
  pingTimeout: 30_000,
  pingInterval: 25_000,
});

// ========================================
// CHAT CONTROLLER
// ========================================

attachChatController({
  io,
  db,
  redis,
});

// ========================================
// REDIS BRIDGE
// ========================================

startRedisBridge(io);

// ========================================
// HEALTH CHECK
// ========================================

app.get(
  "/health",
  (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      service: "node-chat-service",
      ts: Date.now(),
    });
  }
);

// ========================================
// DATABASE HEALTH CHECK
// ========================================

app.get(
  "/health/db",
  async (_req: Request, res: Response) => {
    try {
      await db.query("SELECT 1");

      res.status(200).json({
        ok: true,
        db: "up",
      });
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Unknown database error";

      console.error("[health/db]", message);

      res.status(500).json({
        ok: false,
        db: "down",
        error: message,
      });
    }
  }
);

// ========================================
// REDIS HEALTH CHECK
// ========================================

app.get(
  "/health/redis",
  async (_req: Request, res: Response) => {
    try {
      await redis.ping();

      res.status(200).json({
        ok: true,
        redis: "up",
      });
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Unknown Redis error";

      console.error("[health/redis]", message);

      res.status(500).json({
        ok: false,
        redis: "down",
        error: message,
      });
    }
  }
);

// ========================================
// SERVER START
// ========================================

const PORT = Number(process.env.PORT || 8081);

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(
    `[node-chat] listening on :${PORT} (${config.env})`
  );
});

// ========================================
// GRACEFUL SHUTDOWN
// ========================================

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;

  isShuttingDown = true;

  console.log(`[node-chat] ${signal} received. Shutting down...`);

  io.close();

  await new Promise<void>((resolve) => {
    if (!httpServer.listening) {
      resolve();
      return;
    }

    httpServer.close(() => resolve());
  });

  await Promise.allSettled([
    redis.quit(),
    db.end(),
  ]);

  console.log("[node-chat] shutdown complete");

  process.exit(0);
}

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
