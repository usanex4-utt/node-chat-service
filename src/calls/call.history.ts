// src/calls/call.history.ts
import { randomUUID } from "node:crypto";
import type { Namespace } from "socket.io";
import { db } from "../db/index.js";
import { redis, keys, userRoom } from "../redis/index.js";
import type { CallHistoryStatus, CallState } from "../chat/chat.types.js";
import { clearCall, takeCall } from "./call.state.js";
import { isValidId } from "../chat/chat.validation.js";
import { pushCallCancelled } from "../push/push.service.js";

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

  // Caller hung up / timed out / declined: stop the callee's ringing screen.
  if (call.status !== "accepted") {
    void pushCallCancelled(Number(call.calleeId), call.callId);
  }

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
// Fetch call history for the logged-in user.
export async function getCallHistory(
  userId: number,
  requestedLimit?: number
) {
  if (!isValidId(userId)) {
    throw new Error("Invalid user ID.");
  }

  const limit = Math.min(
    Math.max(Number(requestedLimit) || 100, 1),
    200
  );

  const { rows } = await db.query(
    `SELECT
       cm.id,
       cm.sender_id,
       cm.receiver_id,
       cm.content,
       cm.created_at,
       CASE
         WHEN cm.sender_id = $1 THEN cm.receiver_id
         ELSE cm.sender_id
       END AS peer_id,
       u.name AS peer_name,
       u.username AS peer_username,
       u.profile_photo AS peer_photo
     FROM chat_messages cm
     LEFT JOIN users u
       ON u.id = CASE
         WHEN cm.sender_id = $1 THEN cm.receiver_id
         ELSE cm.sender_id
       END
     WHERE cm.is_deleted = 0
       AND (cm.sender_id = $1 OR cm.receiver_id = $1)
       AND cm.content LIKE '{"type":"call_event"%'
     ORDER BY cm.created_at DESC, cm.id DESC
     LIMIT $2`,
    [userId, limit]
  );

  return rows.flatMap((row: any) => {
    try {
      const event =
        typeof row.content === "string"
          ? JSON.parse(row.content)
          : row.content;

      if (event?.type !== "call_event") {
        return [];
      }

      return [{
        id: row.id,
        peer_id: Number(row.peer_id),
        peer_name:
          row.peer_name ||
          row.peer_username ||
          `User ${row.peer_id}`,
        peer_username: row.peer_username,
        peer_photo: row.peer_photo,
        direction:
          Number(row.sender_id) === userId
            ? "outgoing"
            : "incoming",
        call_id: event.call_id,
        call_type: event.call_type || "audio",
        status: event.status,
        duration: Number(event.duration) || 0,
        started_at: event.started_at,
        accepted_at: event.accepted_at,
        created_at: row.created_at,
      }];
    } catch {
      return [];
    }
  });
}
