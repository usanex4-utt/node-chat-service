// src/index.ts
import "dotenv/config";
import http from "node:http";
import express from "express";
import cors from "cors";
import { Server } from "socket.io";

import { ENV } from "./config/env.js";
import { registerChatNamespace } from "./socket/register.js";
import { startRedisBridge, stopRedisBridge } from "./bridge/redis_bridge.js";

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: true, credentials: true },
});

// 1. Mount /chat namespace ONCE + start call timeout worker
const timeoutWorker = registerChatNamespace(io);

// 2. Forward FastAPI-published Redis events -> user rooms
startRedisBridge(io);

// 3. Start HTTP server
server.listen(ENV.PORT, () => {
  console.log(`[server] listening on :${ENV.PORT}`);
});

// 4. Graceful shutdown
const shutdown = () => {
  console.log("[server] shutting down...");
  timeoutWorker.stop();
  stopRedisBridge();
  io.close(() => {
    server.close(() => process.exit(0));
  });
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);