// Call setup: initiate and accept.
import { randomUUID } from "node:crypto";
import type { Namespace } from "socket.io";
import type { AuthedUser } from "../auth/session.js";
import { pushCallCancelled, pushIncomingCall } from "../push/push.service.js";
import { redis, userRoom } from "../redis/index.js";
import {
  CALL_HEARTBEAT_INTERVAL,
  CALL_INITIATE_LIMIT,
  CALL_INITIATE_WINDOW,
  CALL_RING_TIMEOUT,
  CALL_RING_KEY_TTL,
  CALL_STATE_TTL,
  CALL_TIMEOUTS_KEY,
  callPairKey,
  callUserKey,
} from "../config/constants.js";
import { rateLimit } from "../chat/chat.validation.js";
import { requireConnected } from "../chat/chat.access.js";
import type { CallState } from "../chat/chat.types.js";
import { isValidPeer } from "../utils/validate.js";
import type { Ack } from "../utils/ack.js";

/** Returns 0 when either user (or the pair) already has a call. */
const CREATE_CALL_SCRIPT = `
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
`;

/** Moves a ringing call to accepted, only for its real callee. */
const ACCEPT_CALL_SCRIPT = `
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
`;

export async function handleCallInitiate(
  nsp: Namespace,
  caller: AuthedUser,
  payload: { to?: number; callType?: "audio" | "video" },
  ack?: Ack
): Promise<void> {
  try {
    const userId = Number(caller.id);
    const peerId = Number(payload?.to);
    const callType = payload?.callType;

    if (!isValidPeer(peerId, userId)) {
      ack?.({ error: "invalid_peer" });
      return;
    }
    if (callType !== "audio" && callType !== "video") {
      ack?.({ error: "invalid_call_type" });
      return;
    }
    if (!(await requireConnected(userId, peerId))) {
      ack?.({ error: "not_connected" });
      return;
    }
    const allowed = await rateLimit(
      "call_initiate",
      userId,
      CALL_INITIATE_LIMIT,
      CALL_INITIATE_WINDOW
    );
    if (!allowed) {
      ack?.({ error: "rate_limited" });
      return;
    }

    const callId = randomUUID();
    const startedAt = Date.now();
    const callerName = caller.name || caller.username || "USANEX user";
    const callerPhoto = caller.profile_photo ?? null;
    const call: CallState = {
      callerId: userId,
      calleeId: peerId,
      callType,
      status: "ringing",
      callId,
      startedAt,
      callerName,
      callerPhoto,
    };

    const created = await redis.eval(
      CREATE_CALL_SCRIPT,
      4,
      callUserKey(userId),
      callUserKey(peerId),
      callPairKey(userId, peerId),
      CALL_TIMEOUTS_KEY,
      String(peerId),
      String(userId),
      JSON.stringify(call),
      String(CALL_RING_KEY_TTL),
      String(startedAt + CALL_RING_TIMEOUT * 1000)
    );

    if (Number(created) !== 1) {
      ack?.({ error: "user_busy" });
      return;
    }

    nsp.to(userRoom(peerId)).emit("call:incoming", {
      from: userId,
      fromName: callerName,
      fromPhoto: callerPhoto,
      callType,
      callId,
      ringTimeout: CALL_RING_TIMEOUT,
    });

    // FCM is best-effort. Always sent: a locked phone can look "online" for a
    // while after Android has stopped delivering socket events to the app.
    void pushIncomingCall(caller, peerId, callType, callId).catch((error) =>
      console.warn("[call] incoming push failed:", error?.message)
    );

    ack?.({ status: "ringing", callId, ringTimeout: CALL_RING_TIMEOUT });
  } catch (error) {
    console.error("[call:initiate]", error);
    ack?.({ error: "server_error" });
  }
}

export async function handleCallAccept(
  nsp: Namespace,
  userId: number,
  payload: { to?: number },
  ack?: Ack
): Promise<void> {
  try {
    const peerId = Number(payload?.to);
    if (!isValidPeer(peerId, userId)) {
      ack?.({ error: "invalid_peer" });
      return;
    }
    if (!(await requireConnected(userId, peerId))) {
      ack?.({ error: "not_connected" });
      return;
    }

    const result = await redis.eval(
      ACCEPT_CALL_SCRIPT,
      4,
      callUserKey(userId),
      callUserKey(peerId),
      callPairKey(userId, peerId),
      CALL_TIMEOUTS_KEY,
      String(peerId),
      String(userId),
      String(CALL_STATE_TTL),
      String(Date.now()),
      randomUUID()
    );

    if (!result || typeof result !== "string") {
      ack?.({ error: "call_not_found_or_expired" });
      return;
    }

    let call: CallState;
    try {
      call = JSON.parse(result) as CallState;
    } catch {
      ack?.({ error: "invalid_call_state" });
      return;
    }

    // Stop the ringing notification on the callee's other devices.
    void pushCallCancelled(userId, call.callId);

    const accepted = {
      callId: call.callId,
      callType: call.callType,
      acceptedAt: call.acceptedAt,
    };
    nsp.to(userRoom(peerId)).emit("call:accepted", {
      from: userId,
      ...accepted,
    });
    ack?.({
      status: "accepted",
      ...accepted,
      heartbeatInterval: CALL_HEARTBEAT_INTERVAL,
    });
  } catch (error) {
    console.error("[call:accept]", error);
    ack?.({ error: "server_error" });
  }
}
