// src/calls/call.history.ts
import { randomUUID } from "node:crypto";
import type { Namespace } from "socket.io";
import { db } from "../db/index.js";
import { redis, keys, userRoom } from "../redis/index.js";
import type { CallHistoryStatus, CallState } from "../chat/chat.types.js";
import { clearCall, takeCall } from "./call.state.js";
import { isValidId } from "../chat/chat.validation.js";

export async function terminateCall(
  nsp: Namespace,
  userId: number,
  peerId: number,
  onRinging: CallHistoryStatus
): Promise<CallState | null> {
  const call = await takeCall(userId, peerId);
  if (!call) {
    await clearCall(userId, peerId).catch(() => {});
    return null;
  }

  const status: CallHistoryStatus =
    call.status === "accepted" ? "completed" : onRinging;

  await saveCallHistory(nsp, call, status);
  return call;
}

export async function saveCallHistory(
  nsp: Namespace,
  call: CallState,
  status: CallHistoryStatus
): Promise<void> {
  const callerId = Number(call.callerId);
  const calleeId = Number(call.calleeId);
  if (!isValidId(callerId) || !isValidId(calleeId) || callerId === calleeId) return;

  const callId = call.callId || randomUUID();
  const startedAt = Number(call.startedAt) || Date.now();
  const acceptedAt = Number(call.acceptedAt) || 0;
  const duration =
    status === "completed" && acceptedAt > 0
      ? Math.max(0, Math.floor((Date.now() - acceptedAt) / 1000))
      : 0;

  const content = JSON.stringify({
    type: "call_event",
    call_id: callId,
    call_type: call.callType || "audio",
    status,
    duration,
    started_at: startedAt,
    accepted_at: acceptedAt || null,
  });

  const clientMessageId = `call:${callId}`;

  try {
    const { rows } = await db.query(
      `INSERT INTO chat_messages
         (sender_id, receiver_id, content, media_url, media_type,
          reply_to_message_id, client_message_id, is_read, is_delivered,
          is_deleted, created_at, updated_at)
       VALUES ($1,$2,$3,NULL,NULL,NULL,$4,0,0,0,NOW(),NOW())
       ON CONFLICT (sender_id, client_message_id)
       WHERE client_message_id IS NOT NULL
       DO NOTHING
       RETURNING id, sender_id, receiver_id, content, media_url, media_type,
         reply_to_message_id, client_message_id, is_read, is_delivered,
         is_deleted, created_at, updated_at`,
      [callerId, calleeId, content, clientMessageId]
    );
    if (!rows.length) return;

    const message = { ...rows[0], is_edited: 0, reactions: [] };
    nsp.to(userRoom(callerId)).emit("chat:message", { message });
    nsp.to(userRoom(calleeId)).emit("chat:message", { message });

    await redis
      .hincrby(keys.unread(calleeId), String(callerId), 1)
      .catch((error) => console.warn("[call] unread update failed:", error));
  } catch (error) {
    console.error("[call] history save failed:", error);
  }
}