
import "dotenv/config";

import http from "node:http";
import process from "node:process";

import express, { type Request, type Response } from "express";
import cors from "cors";
import { Server } from "socket.io";

import { ENV } from "./config/env.js";
import { registerChatNamespace } from "./socket/register.js";
import {
  startRedisBridge,
  stopRedisBridge,
} from "./bridge/redis_bridge.js";

// ------------------------------------
// 1. Express application
// ------------------------------------

const app = express();

app.use(
  cors({
    origin: true,
    credentials: true,
  }),
);

app.use(express.json());

// Health check endpoint
app.get(
  "/health",
  (_req: Request, res: Response): void => {
    res.status(200).json({
      status: "ok",
      service: "utanexa-node-chat-service",
      timestamp: new Date().toISOString(),
    });
  },
);

// ------------------------------------
// 2. HTTP server
// ------------------------------------

const server = http.createServer(app);

// ------------------------------------
// 3. Socket.IO server
// ------------------------------------

const io = new Server(server, {
  cors: {
    origin: true,
    credentials: true,
  },
});

// ------------------------------------
// 4. Register chat namespace
// ------------------------------------

const timeoutWorker = registerChatNamespace(io);

// ------------------------------------
// 5. Start Redis bridge
// ------------------------------------

startRedisBridge(io);

// ------------------------------------
// 6. Graceful shutdown
// ------------------------------------

let isShuttingDown = false;

const shutdown = (): void => {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;

  console.log("[server] shutting down...");

  // Stop call timeout worker
  timeoutWorker.stop();

  // Stop Redis bridge
  stopRedisBridge();

  // Close Socket.IO and HTTP server
  io.close(() => {
    console.log("[server] Socket.IO closed");

    if (server.listening) {
      server.close((err?: Error) => {
        if (err) {
          console.error("[server] HTTP shutdown error:", err);
          process.exitCode = 1;
          return;
        }

        console.log("[server] HTTP server closed");
      });
    }
  });
};

// ------------------------------------
// 7. Process signal handlers
// ------------------------------------

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// ------------------------------------
// 8. Start server
// ------------------------------------

server.listen(ENV.PORT, () => {
  console.log(`[server] listening on :${ENV.PORT}`);
  console.log(`[server] health endpoint: /health`);
});
