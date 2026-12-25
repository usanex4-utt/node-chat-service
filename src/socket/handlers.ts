
// src/socket/handlers.ts
// Wires every socket event to its module function. Kept thin on purpose.

import type { Namespace, Socket } from "socket.io";
import type { SocketData } from "../auth/middleware.js";
import { presence } from "../presence/presence.service.js";
import { userRoom } from "../redis/index.js";
import { handleSend } from "../chat/chat.send.js";
import { handleEdit } from "../chat/chat.edit.js";
import { handleDelivered, handleRead } from "../chat/chat.receipts.js";
import { handleHistory, broadcastPresence } from "../chat/chat.history.js";
import { TypingManager } from "../chat/chat.typing.js";
import {
  handleReaction,
  handleReactionDelete,
} from "../reactions/reaction.service.js";
import {
  getReactionNotifications,
  markReactionNotificationRead,
} from "../reactions/reaction.notifications.js";
import {
  handleCallAccept,
  handleCallInitiate,
  handleCallEnd,
  handleCallHeartbeat,
  handleCallReject,
  handleCallSync,
  relayCallSignal,
} from "../calls/call.signaling.js";
import { terminateCall, getCallHistory } from "../calls/call.history.js";
import { callPairKey, callUserKey } from "../config/constants.js";
import { redis } from "../redis/index.js";

export function attachSocketHandlers(nsp: Namespace) {
  const typing = new TypingManager(nsp);

  nsp.on("connection", async (socket: Socket) => {
    const data = socket.data as SocketData;
    const user = data.user!;

    console.log(`[chat] user ${user.username} (${user.id}) connected`);

    // Join the user's room first.
    await socket.join(userRoom(user.id));

    // ---------------------------------------------------------
    // CALL EVENTS
    // Register immediately so presence operations cannot block calls.
    // ---------------------------------------------------------

    socket.on("call:initiate", (p, ack) => {
      void handleCallInitiate(nsp, user, p, ack);
    });

    socket.on("call:sync", () => {
      void handleCallSync(user.id, (event, payload) => {
        socket.emit(event, payload);
      });
    });

    socket.on("call:accept", (p, ack) => {
      void handleCallAccept(nsp, user.id, p, ack);
    });

    socket.on("call:heartbeat", (p) => {
      void handleCallHeartbeat(nsp, user.id, p);
    });

    socket.on("call:reject", (p) => {
      void handleCallReject(nsp, user.id, p);
    });

    socket.on("call:end", (p) => {
      void handleCallEnd(nsp, user.id, p);
    });

    // CALL HISTORY
    socket.on("call:history", async (payload = {}, ack) => {
      try {
        const items = await getCallHistory(user.id, payload?.limit);
        ack?.({ status: "ok", items });
      } catch (error) {
        console.error("[call] history fetch failed:", error);
        ack?.({
          status: "error",
          message: "Could not load call history.",
          items: [],
        });
      }
    });


    socket.on("webrtc:offer", (p) => {
      void relayCallSignal(nsp, user.id, p, "webrtc:offer", "offer");
    });

    socket.on("webrtc:answer", (p) => {
      void relayCallSignal(nsp, user.id, p, "webrtc:answer", "answer");
    });

    socket.on("webrtc:ice-candidate", (p) => {
      void relayCallSignal(
        nsp,
        user.id,
        p,
        "webrtc:ice-candidate",
        "candidate"
      );
    });

    // Notify client that socket handlers are registered.
    socket.emit("connected", { userId: user.id });

    // ---------------------------------------------------------
    // PRESENCE
    // Run independently so Redis/DB delays do not block events.
    // ---------------------------------------------------------

    const heartbeat = setInterval(() => {
      presence.heartbeat(user.id).catch((error) => {
        console.warn("[presence] heartbeat failed:", error);
      });
    }, 30_000);

    socket.on("ping", () => {
      presence.heartbeat(user.id).catch(() => {});
      socket.emit("pong");
    });

    void (async () => {
      try {
        const becameOnline = await presence.add(user.id);

        if (becameOnline) {
          await broadcastPresence(nsp, user.id, true, null);
        }
      } catch (error) {
        console.error(
          `[presence] initialization failed for user ${user.id}:`,
          error
        );
      }
    })();

    // ---------------------------------------------------------
    // CHAT EVENTS
    // ---------------------------------------------------------

    socket.on("chat:send", (payload, ack) => {
      handleSend(nsp, user, socket, payload)
        .then((r) => ack?.(r))
        .catch((err) => {
          console.error("[chat] send error:", err);

          socket.emit("chat:error", {
            client_message_id: payload?.clientMessageId,
            code: 500,
            message: "Message could not be processed.",
          });

          ack?.({ error: "server_error" });
        });
    });

    socket.on("chat:edit", (payload, ack) => {
      handleEdit(nsp, user, payload)
        .then((r) => ack?.(r))
        .catch((err) => {
          console.error("[chat] edit error:", err);
          ack?.({ error: "server_error" });
        });
    });

    socket.on("chat:delivered", (payload) => {
      handleDelivered(nsp, socket, user, payload).catch((err) =>
        console.error("[chat] delivered error:", err)
      );
    });

    socket.on("chat:read", (payload) => {
      handleRead(nsp, socket, user, payload).catch((err) =>
        console.error("[chat] read error:", err)
      );
    });

    socket.on("chat:typing", (payload) => {
      typing.handle(user, payload).catch((err) =>
        console.error("[chat] typing error:", err)
      );
    });

    socket.on("chat:history", (payload) => {
      handleHistory(nsp, socket, user, payload).catch((err) =>
        console.error("[chat] history error:", err)
      );
    });

    // ---------------------------------------------------------
    // REACTION EVENTS
    // ---------------------------------------------------------

    socket.on("chat:reaction", (payload, ack) => {
      handleReaction(nsp, user, payload)
        .then((r) => ack?.(r))
        .catch((err) => {
          console.error("[chat] reaction error:", err);
          ack?.({ error: "server_error" });
        });
    });

    socket.on("chat:reaction:delete", (payload, ack) => {
      handleReactionDelete(nsp, user, payload)
        .then((r) => ack?.(r))
        .catch((err) => {
          console.error("[chat] reaction delete error:", err);
          ack?.({ error: "server_error" });
        });
    });

    socket.on("chat:reaction:notifications", (ack) => {
      getReactionNotifications(user.id)
        .then((items) => ack?.({ status: "ok", items }))
        .catch((err) => {
          console.error("[chat] reaction notifications error:", err);
          ack?.({ status: "error", items: [] });
        });
    });

    socket.on("chat:reaction:read", (payload) => {
      markReactionNotificationRead(
        user.id,
        Number(payload?.notificationId)
      ).catch((err) =>
        console.warn("[chat] reaction notification read failed:", err)
      );
    });

    // ---------------------------------------------------------
    // DISCONNECT
    // ---------------------------------------------------------

    socket.on("disconnect", async () => {
      clearInterval(heartbeat);

      console.log(`[chat] user ${user.username} (${user.id}) disconnected`);

      const wentOffline = await presence.remove(user.id);
      const socketsLeft = await nsp.in(userRoom(user.id)).fetchSockets();

      if (socketsLeft.length > 0) return;

      const activePeer = Number(
        await redis.get(callUserKey(user.id)).catch(() => null)
      );

      // A locked/backgrounded callee often loses its socket while still being
      // rung through FCM, so a ringing call must survive the callee dropping.
      const ringingForMe =
        activePeer > 0 &&
        (await redis
          .get(callPairKey(user.id, activePeer))
          .then((raw) => {
            const state = raw ? JSON.parse(raw) : null;
            return (
              state?.status === "ringing" &&
              Number(state.calleeId) === Number(user.id)
            );
          })
          .catch(() => false));

      if (activePeer > 0 && !ringingForMe) {
        const call = await terminateCall(
          nsp,
          user.id,
          activePeer,
          "cancelled"
        ).catch(() => null);

        if (call) {
          nsp.to(userRoom(activePeer)).emit("call:ended", {
            from: user.id,
          });
        }
      }

      typing.clearForUser(user.id, nsp);

      if (wentOffline) {
        const stillOnline = await presence.isOnline(user.id);

        if (!stillOnline) {
          const lastSeen = await presence.getLastSeen(user.id);

          await broadcastPresence(
            nsp,
            user.id,
            false,
            lastSeen
          );
        }
      }
    });
  });
}


