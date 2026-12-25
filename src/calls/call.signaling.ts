// src/calls/call.signaling.ts
import { randomUUID } from "node:crypto";
import type { Namespace } from "socket.io";
import type { AuthedUser } from "../auth/session.js";
import {
  pushCallCancelled,
  pushIncomingCall,
} from "../push/push.service.js";
import { redis, userRoom } from "../redis/index.js";
import {
  CALL_HEARTBEAT_INTERVAL,
  CALL_INITIATE_LIMIT,
  CALL_INITIATE_WINDOW,
  CALL_RING_TIMEOUT,
  CALL_RING_KEY_TTL,
  CALL_SIGNAL_LIMIT,
  CALL_SIGNAL_WINDOW,
  CALL_STATE_TTL,
  CALL_TIMEOUTS_KEY,
  MAX_WEBRTC_SIGNAL_BYTES,
  callPairKey,
  callUserKey,
} from "../config/constants.js";
import { rateLimit } from "../chat/chat.validation.js";
import { requireConnected } from "../chat/chat.history.js";
import { refreshCall } from "./call.state.js";
import { terminateCall } from "./call.history.js";
import type { CallState } from "../chat/chat.types.js";

export async function handleCallInitiate(
  nsp: Namespace,
  caller: AuthedUser,
  payload: { to?: number; callType?: "audio" | "video" },
  ack?: (result: any) => void
) {
  try {
    const userId = Number(caller.id);
    const peerId = Number(payload?.to);
    const callType = payload?.callType === "video" ? "video" : payload?.callType === "audio" ? "audio" : null;

    if (!Number.isSafeInteger(peerId) || peerId <= 0 || peerId === userId) {
      ack?.({ error: "invalid_peer" });
      return;
    }
    if (!callType) {
      ack?.({ error: "invalid_call_type" });
      return;
    }
    if (!(await requireConnected(userId, peerId))) {
      ack?.({ error: "not_connected" });
      return;
    }
    if (!(await rateLimit("call_initiate", userId, CALL_INITIATE_LIMIT, CALL_INITIATE_WINDOW))) {
      ack?.({ error: "rate_limited" });
      return;
    }

    const callId = randomUUID();
    const startedAt = Date.now();
    const call: CallState = {
      callerId: userId,
      calleeId: peerId,
      callType,
      status: "ringing",
      callId,
      startedAt,
      callerName: caller.name || caller.username || "USANEX user",
      callerPhoto: caller.profile_photo ?? null,
    };
    const pairKey = callPairKey(userId, peerId);
    const deadline = startedAt + CALL_RING_TIMEOUT * 1000;

    const created = await redis.eval(
      `
      if redis.call("EXISTS", KEYS[1]) == 1
        or redis.call("EXISTS", KEYS[2]) == 1
        or redis.call("EXISTS", KEYS[3]) == 1 then
        return 0
      end
      redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[4])
      redis.call("SET", KEYS[2], ARGV[2], "EX", ARGV[4])
      redis.call("SET", KEYS[3], ARGV[3], "EX", ARGV[4])
      redis.call("ZADD", KEYS[4], ARGV[5], KEYS[3])
      return 1
      `,
      4,
      callUserKey(userId),
      callUserKey(peerId),
      pairKey,
      CALL_TIMEOUTS_KEY,
      String(peerId),
      String(userId),
      JSON.stringify(call),
      String(CALL_RING_KEY_TTL),
      String(deadline)
    );

    if (Number(created) !== 1) {
      ack?.({ error: "user_busy" });
      return;
    }

    nsp.to(userRoom(peerId)).emit("call:incoming", {
      from: userId,
      fromName: caller.name || caller.username || "USANEX user",
      fromPhoto: caller.profile_photo ?? null,
      callType,
      callId,
      ringTimeout: CALL_RING_TIMEOUT,
    });

    // FCM is best-effort. Always sent: a locked phone can look "online" for a
    // while after Android has stopped delivering socket events to the app.
    void pushIncomingCall(caller, peerId, callType, callId).catch(
      (error) => console.warn("[call] incoming push failed:", error)
    );

    ack?.({
      status: "ringing",
      callId,
      ringTimeout: CALL_RING_TIMEOUT,
    });
  } catch (error) {
    console.error("[call:initiate]", error);
    ack?.({ error: "server_error" });
  }
}

export async function handleCallAccept(
  nsp: Namespace,
  userId: number,
  payload: { to?: number },
  ack?: (result: any) => void
) {
  try {
    const peerId = Number(payload?.to);
    if (!Number.isSafeInteger(peerId) || peerId <= 0 || peerId === userId) {
      ack?.({ error: "invalid_peer" });
      return;
    }
    if (!(await requireConnected(userId, peerId))) {
      ack?.({ error: "not_connected" });
      return;
    }

    const acceptedAt = Date.now();
    const fallbackCallId = randomUUID();

    const result = await redis.eval(
      `
      local raw = redis.call("GET", KEYS[3])
      if not raw then return nil end
      local ok, call = pcall(cjson.decode, raw)
      if not ok or not call then return nil end
      if tonumber(call.callerId) ~= tonumber(ARGV[1])
        or tonumber(call.calleeId) ~= tonumber(ARGV[2])
        or call.status ~= "ringing" then return nil end
      if redis.call("GET", KEYS[1]) ~= ARGV[1]
        or redis.call("GET", KEYS[2]) ~= ARGV[2] then return nil end
      if not call.callId then call.callId = ARGV[5] end
      call.status = "accepted"
      call.acceptedAt = tonumber(ARGV[4])
      redis.call("SET", KEYS[3], cjson.encode(call), "EX", ARGV[3])
      redis.call("EXPIRE", KEYS[1], ARGV[3])
      redis.call("EXPIRE", KEYS[2], ARGV[3])
      redis.call("ZREM", KEYS[4], KEYS[3])
      return cjson.encode(call)
      `,
      4,
      callUserKey(userId),
      callUserKey(peerId),
      callPairKey(userId, peerId),
      CALL_TIMEOUTS_KEY,
      String(peerId),
      String(userId),
      String(CALL_STATE_TTL),
      String(acceptedAt),
      fallbackCallId
    );

    if (!result || typeof result !== "string") {
      ack?.({ error: "call_not_found_or_expired" });
      return;
    }

    let acceptedCall: CallState;
    try {
      acceptedCall = JSON.parse(result) as CallState;
    } catch {
      ack?.({ error: "invalid_call_state" });
      return;
    }

    // Stop the ringing notification on the callee's other devices.
    void pushCallCancelled(userId, acceptedCall.callId);

    nsp.to(userRoom(peerId)).emit("call:accepted", {
      from: userId,
      callId: acceptedCall.callId,
      callType: acceptedCall.callType,
      acceptedAt: acceptedCall.acceptedAt,
    });

    ack?.({
      status: "accepted",
      callId: acceptedCall.callId,
      callType: acceptedCall.callType,
      acceptedAt: acceptedCall.acceptedAt,
      heartbeatInterval: CALL_HEARTBEAT_INTERVAL,
    });
  } catch (error) {
    console.error("[call:accept]", error);
    ack?.({ error: "server_error" });
  }
}

export async function handleCallHeartbeat(
  nsp: Namespace,
  userId: number,
  payload: { to?: number }
) {
  const peerId = Number(payload?.to);
  if (!Number.isSafeInteger(peerId) || peerId <= 0 || peerId === userId) return;

  try {
    const active = await refreshCall(userId, peerId);
    if (!active) {
      const call = await terminateCall(nsp, userId, peerId, "cancelled");
      if (call) {
        nsp.to(userRoom(peerId)).emit("call:ended", { from: userId });
        nsp.to(userRoom(userId)).emit("call:ended", { from: peerId });
      }
    }
  } catch (error) {
    console.error("[call:heartbeat]", error);
  }
}

export async function handleCallReject(
  nsp: Namespace,
  userId: number,
  payload: { to?: number }
) {
  try {
    const peerId = Number(payload?.to);
    if (!Number.isSafeInteger(peerId) || peerId <= 0 || peerId === userId) return;

    const call = await terminateCall(nsp, userId, peerId, "rejected");
    if (call) nsp.to(userRoom(peerId)).emit("call:rejected", { from: userId });
  } catch (error) {
    console.error("[call:reject]", error);
  }
}

export async function handleCallEnd(
  nsp: Namespace,
  userId: number,
  payload: { to?: number }
) {
  try {
    const peerId = Number(payload?.to);
    if (!Number.isSafeInteger(peerId) || peerId <= 0 || peerId === userId) return;

    const call = await terminateCall(nsp, userId, peerId, "cancelled");
    if (call) nsp.to(userRoom(peerId)).emit("call:ended", { from: userId });
  } catch (error) {
    console.error("[call:end]", error);
  }
}

export async function relayCallSignal(
  nsp: Namespace,
  senderId: number,
  payload: any,
  eventName: string,
  dataKey: string
) {
  try {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;

    const peerId = Number(payload.to);
    const signalData = payload[dataKey];
    if (
      !Number.isSafeInteger(peerId) || peerId <= 0 || peerId === senderId ||
      !signalData || typeof signalData !== "object" || Array.isArray(signalData)
    ) return;

    const allowed = await rateLimit(
      "call_signal",
      senderId,
      CALL_SIGNAL_LIMIT,
      CALL_SIGNAL_WINDOW
    );
    if (!allowed) return;

    let serialized: string;
    try {
      serialized = JSON.stringify(signalData);
    } catch {
      return;
    }
    if (!serialized || Buffer.byteLength(serialized, "utf8") > MAX_WEBRTC_SIGNAL_BYTES)
      return;

    const active = await refreshCall(senderId, peerId);
    if (!active) return;

    nsp.to(userRoom(peerId)).emit(eventName, {
      from: senderId,
      [dataKey]: signalData,
    });
  } catch (error) {
    console.error(`[${eventName}] relay failed:`, error);
  }
}

/**
 * Re-deliver a still-ringing call to a callee that connected after
 * `call:initiate` (app opened from the lock screen / push notification).
 */
export async function handleCallSync(
  userId: number,
  emit: (event: string, payload: unknown) => void
) {
  try {
    const peerId = Number(await redis.get(callUserKey(userId)));
    if (!Number.isSafeInteger(peerId) || peerId <= 0) return;

    const raw = await redis.get(callPairKey(userId, peerId));
    if (!raw) return;
    const call = JSON.parse(raw) as CallState;
    if (call.status !== "ringing" || Number(call.calleeId) !== userId) return;

    const elapsed = (Date.now() - Number(call.startedAt)) / 1000;
    const remaining = Math.floor(CALL_RING_TIMEOUT - elapsed);
    if (remaining <= 0) return;

    emit("call:incoming", {
      from: Number(call.callerId),
      fromName: call.callerName || "USANEX user",
      fromPhoto: call.callerPhoto ?? null,
      callType: call.callType,
      callId: call.callId,
      ringTimeout: remaining,
    });
  } catch (error) {
    console.error("[call:sync]", error);
  }
}
