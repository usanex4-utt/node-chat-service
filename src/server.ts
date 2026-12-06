// src/server.ts
import http from "node:http";
import express from "express";
import cors from "cors";
import { Server as IOServer } from "socket.io";

import { config } from "./config.js";
import { db } from "./db.js";
import { redis } from "./redis.js";
import { attachChatController } from "./chat/chat.controller.js";  // ✅ FIX
import { startRedisBridge } from "./bridge/redis_bridge.js";      // optional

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
startRedisBridge(io);   // optional — FastAPI pub/sub forwarding

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "node-chat-service", ts: Date.now() });
});

app.get("/health/db", async (_req, res) => {
  try {
    await db.query("SELECT 1");
    res.json({ ok: true, db: "up" });
  } catch (e: any) {
    res.status(500).json({ ok: false, db: "down", error: e.message });
  }
});

app.get("/health/redis", async (_req, res) => {
  try {
    await redis.ping();
    res.json({ ok: true, redis: "up" });
  } catch (e: any) {
    res.status(500).json({ ok: false, redis: "down", error: e.message });
  }
});

const PORT = Number(process.env.PORT || 8081);

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(
    `[node-chat] listening on :${PORT} (${config.env})`
  );
});

process.on("SIGTERM", async () => {
  console.log("[node-chat] shutting down...");
  io.close();
  httpServer.close();
  await redis.quit().catch(() => {});
  await db.end().catch(() => {});
  process.exit(0);
});