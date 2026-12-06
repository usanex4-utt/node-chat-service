// src/server.ts
import http from "node:http";
import express, { Request, Response } from "express"; // ✅ Types add kiye
import cors from "cors";
import { Server as IOServer } from "socket.io";

import { config } from "./config.js";
import { db } from "./db.js";
import { redis } from "./redis.js";
import { attachChatController } from "./chat/chat.controller.js";
import { startRedisBridge } from "./bridge/redis_bridge.js";

const app = express();

app.use(
  cors({
    origin: config.corsOrigins.length ? config.corsOrigins : true,
    credentials: true,
  })
);
app.use(express.json({ limit: "2mb" }));

const httpServer = http.createServer(app);

const io = new IOServer(httpServer, {
  cors: {
    origin: config.corsOrigins.length ? config.corsOrigins : true,
    credentials: true,
  },
  transports: ["websocket", "polling"],
  pingTimeout: 30000,
  pingInterval: 25000,
});

attachChatController({ io, db, redis });
startRedisBridge(io); // optional

// ✅ FIX: _req aur res ko explicit types diye
app.get("/health", (_req: Request, res: Response) => {
  res.json({ ok: true, service: "node-chat-service", ts: Date.now() });
});

const PORT = Number(process.env.PORT ?? 8080);

httpServer.listen(PORT, () => {
  console.log(`[node-chat] listening on :${PORT} (${config.env})`);
});

// Graceful shutdown
let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`\n[node-chat] ${signal} received, shutting down...`);

  io.close();
  httpServer.close();

  await redis.quit().catch(() => {});
  await db.end().catch(() => {});

  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));