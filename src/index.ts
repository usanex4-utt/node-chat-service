import "dotenv/config";

import http from "node:http";
import express from "express";
import cors from "cors";
import { Server } from "socket.io";

import { ENV } from "./config/env.js";
import { db } from "./db/index.js";
import { redis, redisSub } from "./redis/index.js";
import { registerChatNamespace } from "./socket/register.js";
import { startRedisBridge, stopRedisBridge } from "./bridge/redis_bridge.js";
import { startSelfPing } from "./server/self-ping.js";

/** Time given to disconnect handlers before Redis and Postgres are closed. */
const DRAIN_MS = 3000;

const corsOptions = { origin: true, credentials: true };

const app = express();
app.use(cors(corsOptions));
app.use(express.json());

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "utanexa-node-chat-service",
    timestamp: new Date().toISOString(),
  });
});

const server = http.createServer(app);
const io = new Server(server, { cors: corsOptions });
const timeoutWorker = registerChatNamespace(io, app);
startRedisBridge(io);

let stopSelfPing = (): void => {};
let isShuttingDown = false;

async function closeConnections(): Promise<void> {
  const results = await Promise.allSettled([
    redis.quit(),
    redisSub.quit(),
    db.end(),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("[server] close failed:", result.reason);
      process.exitCode = 1;
    }
  }
}

function shutdown(): void {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log("[server] shutting down...");

  stopSelfPing();
  timeoutWorker.stop();
  stopRedisBridge();

  // Also closes the underlying HTTP server.
  io.close(() => {
    console.log("[server] Socket.IO and HTTP server closed");
    setTimeout(() => void closeConnections(), DRAIN_MS);
  });
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

server.listen(ENV.PORT, () => {
  console.log(`[server] listening on :${ENV.PORT}`);
  console.log(`[server] health endpoint: /health`);
  stopSelfPing = startSelfPing();
});
