// src/socket/register.ts
import type { Express, Request, Response } from "express";
import type { Server } from "socket.io";
import { declineCall } from "../calls/call.decline.js";
import { authMiddleware } from "../auth/middleware.js";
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

  const timeoutWorker = new CallTimeoutWorker(nsp);
  timeoutWorker.start();
  return timeoutWorker;
}
