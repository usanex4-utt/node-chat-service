// src/socket/register.ts
import type { Express, Request, Response } from "express";
import type { Server } from "socket.io";
import { declineCall } from "../calls/call.decline.js";
import { authMiddleware, resolveUser } from "../auth/middleware.js";
import { handleDelivered } from "../chat/chat.receipts.js";
import { db } from "../db/index.js";
import { isValidId } from "../utils/validate.js";
import { attachSocketHandlers } from "./handlers.js";
import { CallTimeoutWorker } from "../calls/call.timeout.js";

export function registerChatNamespace(
  io: Server,
  app: Express
): CallTimeoutWorker {
  const nsp = io.of("/chat");
  nsp.use(authMiddleware());
  attachSocketHandlers(nsp);

  app.post("/calls/decline", async (req: Request, res: Response) => {
    try {
      res.sendStatus(await declineCall(nsp, req.body));
    } catch (error) {
      console.error("[call:decline]", error);
      res.sendStatus(500);
    }
  });

  // Lets a phone confirm delivery from a push, without opening a socket.
  app.post(
    "/api/chat/message/:messageId/delivered",
    async (req: Request, res: Response) => {
      try {
        const token = req.headers.authorization?.replace(/^Bearer\s+/i, "").trim();
        const user =
          token && token.length <= 8192 ? await resolveUser(token) : null;
        if (!user) return void res.sendStatus(401);

        const messageId = Number(req.params.messageId);
        if (!isValidId(messageId)) return void res.sendStatus(400);

        const { rows } = await db.query<{ sender_id: number }>(
          `SELECT sender_id FROM chat_messages
           WHERE id = $1 AND receiver_id = $2 AND is_deleted = 0`,
          [messageId, user.id]
        );
        if (!rows[0]) return void res.sendStatus(404);

        await handleDelivered(nsp, user, {
          peerId: Number(rows[0].sender_id),
          messageId,
        });
        res.sendStatus(204);
      } catch (error) {
        console.error("[chat:delivered:http]", error);
        res.sendStatus(500);
      }
    }
  );

  const timeoutWorker = new CallTimeoutWorker(nsp);
  timeoutWorker.start();
  return timeoutWorker;
}
