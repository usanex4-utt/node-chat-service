import type { Server, Socket } from "socket.io";
import { extractToken, validateSessionToken, type AuthedUser } from "../auth.js";
import { sendMessage, markMessagesRead } from "./chat.service.js";
import {
  setOnline,
  setOffline,
  heartbeat,
  isOnline,
} from "../presence/presence.service.js";

interface SocketAuth {
  user: AuthedUser;
}

/**
 * Socket.IO namespace: /chat
 *
 * Events (client -> server):
 *   chat:send     { receiverId, content, clientMessageId?, replyToMessageId?, mediaUrl?, mediaType? }
 *   chat:read     { peerId }
 *   typing        { peerId, isTyping }
 *   presence:ping
 *
 * Events (server -> client):
 *   chat:message  { message }
 *   chat:read    { readerId, peerId, count }
 *   typing       { userId, isTyping }
 *   presence     { userId, online, lastSeen }
 *   ws:event     { ...forwarded FastAPI payload }
 *   error        { code, message }
 */
export function registerChatNamespace(io: Server): void {
  const chat = io.of("/chat");

  // ---- Handshake auth ----
  chat.use(async (socket, next) => {
    try {
      const token =
        (socket.handshake.auth?.token as string | undefined) ??
        extractToken(
          socket.handshake.headers.cookie,
          socket.handshake.headers.authorization
        );

      if (!token) return next(new Error("unauthorized"));

      const user = await validateSessionToken(token);
      if (!user) return next(new Error("unauthorized"));

      (socket.data as SocketAuth).user = user;
      next();
    } catch (e) {
      console.error("[chat] handshake error", e);
      next(new Error("auth_failed"));
    }
  });

  chat.on("connection", async (socket: Socket) => {
    const { user } = socket.data as SocketAuth;

    // Join personal room — bridge publishes here
    await socket.join(`user:${user.id}`);

    await setOnline(user.id);

    // Broadcast presence to everyone in /chat (or a specific peer's room)
    socket.broadcast.emit("presence", {
      userId: user.id,
      online: true,
      lastSeen: null,
    });

    console.log(`[chat] ${user.username} (${user.id}) connected`);

    // --- Heartbeat to keep presence alive ---
    const hb = setInterval(() => {
      heartbeat(user.id).catch(() => {});
    }, 30_000);

    // ------------------- Events -------------------

    socket.on(
      "chat:send",
      async (
        payload: {
          receiverId: number;
          content: string;
          clientMessageId?: string;
          replyToMessageId?: number;
          mediaUrl?: string;
          mediaType?: string;
        },
        ack?: (res: any) => void
      ) => {
        try {
          if (typeof payload?.receiverId !== "number") {
            throw Object.assign(new Error("receiverId required"), { status: 400 });
          }

          const message = await sendMessage(user, {
            receiverId: payload.receiverId,
            content: payload.content ?? "",
            mediaUrl: payload.mediaUrl,
            mediaType: payload.mediaType,
            replyToMessageId: payload.replyToMessageId ?? null,
            clientMessageId: payload.clientMessageId ?? null,
          });

          // Deliver to receiver (local room)
          chat.to(`user:${payload.receiverId}`).emit("chat:message", { message });

          // Also echo back to sender's other tabs
          socket.to(`user:${user.id}`).emit("chat:message", { message });

          ack?.({ success: true, message });
        } catch (e: any) {
          socket.emit("error", {
            code: e.status ?? 500,
            message: e.message ?? "send failed",
          });
          ack?.({ success: false, error: e.message });
        }
      }
    );

    socket.on(
      "chat:read",
      async (payload: { peerId: number }, ack?: (res: any) => void) => {
        try {
          if (typeof payload?.peerId !== "number") {
            throw Object.assign(new Error("peerId required"), { status: 400 });
          }
          const count = await markMessagesRead(user.id, payload.peerId);

          chat.to(`user:${payload.peerId}`).emit("chat:read", {
            readerId: user.id,
            peerId: payload.peerId,
            count,
          });

          ack?.({ success: true, count });
        } catch (e: any) {
          socket.emit("error", { code: e.status ?? 500, message: e.message });
        }
      }
    );

    socket.on("typing", (payload: { peerId: number; isTyping: boolean }) => {
      if (typeof payload?.peerId !== "number") return;
      chat.to(`user:${payload.peerId}`).emit("typing", {
        userId: user.id,
        isTyping: !!payload.isTyping,
      });
    });

    socket.on("presence:ping", async () => {
      await heartbeat(user.id);
    });

    // --- Disconnect ---
    socket.on("disconnect", async () => {
      clearInterval(hb);

      const remaining = await chat.in(`user:${user.id}`).fetchSockets();
      if (remaining.length === 0) {
        await setOffline(user.id);
        socket.broadcast.emit("presence", {
          userId: user.id,
          online: false,
          lastSeen: new Date().toISOString(),
        });
      }

      console.log(`[chat] ${user.username} (${user.id}) disconnected`);
    });
  });
}