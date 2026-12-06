
// src/server.ts
import http from "node:http";
import express, { Request, Response } from "express";
import cors from "cors";
import { Server as IOServer } from "socket.io";

import { config } from "./config.js";
import { db } from "./db.js";
import { redis } from "./redis.js";
import { attachChatController } from "./chat/chat.controller.js";
import { startRedisBridge } from "./bridge/redis_bridge.js";
import { extractToken, validateSessionToken } from "./auth.js";
import { userRoom } from "./redis.js";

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
startRedisBridge(io);

// HEALTH CHECK
app.get("/health", (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: "node-chat-service",
    ts: Date.now(),
  });
});

// PUSH MESSAGE DELIVERY ACKNOWLEDGEMENT
app.post(
  "/api/chat/message/:messageId/delivered",
  async (req: Request, res: Response) => {
    try {
      const token = extractToken(
        req.headers.cookie,
        req.headers.authorization
      );

      if (!token) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const receiver = await validateSessionToken(token);

      if (!receiver) {
        return res.status(401).json({
          success: false,
          message: "Invalid session",
        });
      }

      const messageId = Number(req.params.messageId);

      if (!Number.isSafeInteger(messageId) || messageId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid message ID",
        });
      }

      const { rows } = await db.query(
        `UPDATE chat_messages
         SET is_delivered = 1,
             updated_at = NOW()
         WHERE id = $1
           AND receiver_id = $2
           AND is_deleted = 0
         RETURNING id, sender_id`,
        [messageId, receiver.id]
      );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Message not found",
        });
      }

      const message = rows[0];

      io.of("/chat")
        .to(userRoom(Number(message.sender_id)))
        .emit("chat:receipt", {
          message_id: Number(message.id),
          status: "delivered",
        });

      return res.json({
        success: true,
        message_id: Number(message.id),
        is_delivered: true,
      });
    } catch (error) {
      console.error("[node-chat] delivery ACK failed:", error);

      return res.status(500).json({
        success: false,
        message: "Delivery acknowledgement failed",
      });
    }
  }
);

const PORT = Number(process.env.PORT ?? 8080);

httpServer.listen(PORT, () => {
  console.log(`[node-chat] listening on :${PORT} (${config.env})`);
});

// GRACEFUL SHUTDOWN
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
