import type { Namespace, Socket } from "socket.io";
import type { AuthedUser } from "../auth/session.js";
import { handleSend } from "../chat/chat.send.js";
import { handleEdit } from "../chat/chat.edit.js";
import { handleDelivered, handleRead } from "../chat/chat.receipts.js";
import { handleHistory } from "../chat/chat.history.js";
import type { TypingManager } from "../chat/chat.typing.js";
import {
  handleReaction,
  handleReactionDelete,
} from "../reactions/reaction.service.js";
import {
  getReactionNotifications,
  markReactionNotificationRead,
} from "../reactions/reaction.notifications.js";
import { toAck } from "../utils/ack.js";

/** Registers an event that answers through an acknowledgement. */
function onRequest(
  socket: Socket,
  event: string,
  label: string,
  run: (payload: any) => Promise<unknown>
): void {
  socket.on(event, (payload, ack) => {
    const reply = toAck(ack);
    run(payload)
      .then((result) => reply?.(result))
      .catch((error) => {
        console.error(`[chat] ${label} error:`, error);
        reply?.({ error: "server_error" });
      });
  });
}

/** Registers a fire-and-forget event. */
function onEvent(
  socket: Socket,
  event: string,
  label: string,
  run: (payload: any) => Promise<unknown>
): void {
  socket.on(event, (payload) => {
    run(payload).catch((error) =>
      console.error(`[chat] ${label} error:`, error)
    );
  });
}

export function registerChatEvents(
  nsp: Namespace,
  socket: Socket,
  user: AuthedUser,
  typing: TypingManager
): void {
  socket.on("chat:send", (payload, ack) => {
    const reply = toAck(ack);
    handleSend(nsp, user, socket, payload)
      .then((result) => reply?.(result))
      .catch((error) => {
        console.error("[chat] send error:", error);
        socket.emit("chat:error", {
          client_message_id: payload?.clientMessageId,
          code: 500,
          message: "Message could not be processed.",
        });
        reply?.({ error: "server_error" });
      });
  });

  onRequest(socket, "chat:edit", "edit", (p) => handleEdit(nsp, user, p));
  onRequest(socket, "chat:reaction", "reaction", (p) =>
    handleReaction(nsp, user, p)
  );
  onRequest(socket, "chat:reaction:delete", "reaction delete", (p) =>
    handleReactionDelete(nsp, user, p)
  );

  onEvent(socket, "chat:delivered", "delivered", (p) =>
    handleDelivered(nsp, user, p)
  );
  onEvent(socket, "chat:read", "read", (p) => handleRead(nsp, user, p));
  onEvent(socket, "chat:typing", "typing", (p) => typing.handle(user, p));
  onEvent(socket, "chat:history", "history", (p) =>
    handleHistory(socket, user, p)
  );
  onEvent(socket, "chat:reaction:read", "notification read", (p) =>
    markReactionNotificationRead(user.id, Number(p?.notificationId))
  );

  socket.on("chat:reaction:notifications", (ack) => {
    const reply = toAck(ack);
    getReactionNotifications(user.id)
      .then((items) => reply?.({ status: "ok", items }))
      .catch((error) => {
        console.error("[chat] reaction notifications error:", error);
        reply?.({ status: "error", items: [] });
      });
  });
}
