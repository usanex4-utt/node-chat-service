// src/socket/register.ts
import type { Server } from "socket.io";
import { authMiddleware } from "../auth/middleware.js";
import { attachSocketHandlers } from "./handlers.js";
import { CallTimeoutWorker } from "../calls/call.timeout.js";

export function registerChatNamespace(io: Server): CallTimeoutWorker {
  const nsp = io.of("/chat");
  nsp.use(authMiddleware());
  attachSocketHandlers(nsp);

  const timeoutWorker = new CallTimeoutWorker(nsp);
  timeoutWorker.start();
  return timeoutWorker;
}