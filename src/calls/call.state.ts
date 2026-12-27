// src/calls/call.state.ts
import { redis } from "../redis/index.js";
import {
  CALL_STATE_TTL,
  CALL_TIMEOUTS_KEY,
  callPairKey,
  callUserKey,
} from "../config/constants.js";
import type { CallState } from "../chat/chat.types.js";

/** Refresh TTL on accepted call; returns true if active. */
export async function refreshCall(
  userId: number,
  peerId: number
): Promise<boolean> {
  const result = await redis.eval(
    `
    local raw = redis.call("GET", KEYS[3])
    if not raw then return 0 end
    local ok, call = pcall(cjson.decode, raw)
    if not ok or not call or call.status ~= "accepted" then return 0 end
    local a = redis.call("GET", KEYS[1])
    local b = redis.call("GET", KEYS[2])
    if a ~= ARGV[1] or b ~= ARGV[2] then return 0 end
    if not (
      (tonumber(call.callerId) == tonumber(ARGV[1])
        and tonumber(call.calleeId) == tonumber(ARGV[2]))
      or
      (tonumber(call.callerId) == tonumber(ARGV[2])
        and tonumber(call.calleeId) == tonumber(ARGV[1]))
    ) then return 0 end
    redis.call("EXPIRE", KEYS[1], ARGV[3])
    redis.call("EXPIRE", KEYS[2], ARGV[3])
    redis.call("EXPIRE", KEYS[3], ARGV[3])
    return 1
    `,
    3,
    callUserKey(userId),
    callUserKey(peerId),
    callPairKey(userId, peerId),
    String(peerId),
    String(userId),
    String(CALL_STATE_TTL)
  );
  return Number(result) === 1;
}

/** Atomically take (and delete) call state. */
export async function takeCall(
  userId: number,
  peerId: number
): Promise<CallState | null> {
  const result = await redis.eval(
    `
    local raw = redis.call("GET", KEYS[3])
    if not raw then return nil end
    local ok, call = pcall(cjson.decode, raw)
    if not ok or not call then return nil end
    local a = redis.call("GET", KEYS[1])
    local b = redis.call("GET", KEYS[2])
    if a ~= ARGV[1] or b ~= ARGV[2] then return nil end
    local caller = tonumber(call.callerId)
    local callee = tonumber(call.calleeId)
    if not (
      (caller == tonumber(ARGV[2]) and callee == tonumber(ARGV[1]))
      or (caller == tonumber(ARGV[1]) and callee == tonumber(ARGV[2]))
    ) then return nil end
    redis.call("DEL", KEYS[1])
    redis.call("DEL", KEYS[2])
    redis.call("DEL", KEYS[3])
    redis.call("ZREM", KEYS[4], KEYS[3])
    return raw
    `,
    4,
    callUserKey(userId),
    callUserKey(peerId),
    callPairKey(userId, peerId),
    CALL_TIMEOUTS_KEY,
    String(peerId),
    String(userId)
  );

  if (!result || typeof result !== "string") return null;
  try {
    return JSON.parse(result) as CallState;
  } catch {
    return null;
  }
}

/** Best-effort cleanup of orphaned call state. */
export async function clearCall(
  userId: number,
  peerId: number
): Promise<boolean> {
  const result = await redis.eval(
    `
    local removed = 0
    if redis.call("DEL", KEYS[1]) > 0 then removed = 1 end
    if redis.call("DEL", KEYS[2]) > 0 then removed = 1 end
    if redis.call("DEL", KEYS[3]) > 0 then removed = 1 end
    redis.call("ZREM", KEYS[4], KEYS[3])
    return removed
    `,
    4,
    callUserKey(userId),
    callUserKey(peerId),
    callPairKey(userId, peerId),
    CALL_TIMEOUTS_KEY
  );
  return Number(result) === 1;
}
