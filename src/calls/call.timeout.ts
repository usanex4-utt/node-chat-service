// src/calls/call.timeout.ts
import { randomUUID } from "node:crypto";
import type { Namespace } from "socket.io";
import { redis, userRoom } from "../redis/index.js";
import {
  CALL_PAIR_PREFIX,
  CALL_STATE_TTL,
  CALL_TIMEOUTS_KEY,
  CALL_TIMEOUT_BATCH_SIZE,
  CALL_TIMEOUT_EVENT,
  CALL_TIMEOUT_LOCK_PREFIX,
  CALL_TIMEOUT_LOCK_TTL,
  CALL_TIMEOUT_POLL_INTERVAL,
} from "../config/constants.js";
import { isValidId } from "../chat/chat.validation.js";
import { terminateCall } from "./call.history.js";

export class CallTimeoutWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(private readonly nsp: Namespace) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.process()
        .catch((error) => console.error("[call:timeout-worker]", error))
        .finally(() => {
          this.running = false;
        });
    }, CALL_TIMEOUT_POLL_INTERVAL);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async process(): Promise<void> {
    const dueCalls = await redis.zrangebyscore(
      CALL_TIMEOUTS_KEY,
      "-inf",
      String(Date.now()),
      "LIMIT",
      0,
      CALL_TIMEOUT_BATCH_SIZE
    );
    for (const pairKey of dueCalls) {
      try {
        await this.processSingle(pairKey);
      } catch (error) {
        console.error("[call:timeout-worker] failed:", pairKey, error);
      }
    }
  }

  private async processSingle(pairKey: string): Promise<void> {
    if (!pairKey.startsWith(CALL_PAIR_PREFIX)) {
      await redis.zrem(CALL_TIMEOUTS_KEY, pairKey);
      return;
    }

    const lockKey = `${CALL_TIMEOUT_LOCK_PREFIX}${pairKey}`;
    const lockToken = randomUUID();

    const locked = await redis.set(
      lockKey,
      lockToken,
      "PX",
      CALL_TIMEOUT_LOCK_TTL * 1000,
      "NX"
    );
    if (locked !== "OK") return;

    try {
      const claimed = await redis.eval(
        `
        local score = redis.call("ZSCORE", KEYS[2], KEYS[1])
        if not score or tonumber(score) > tonumber(ARGV[1]) then return nil end
        local raw = redis.call("GET", KEYS[1])
        if not raw then redis.call("ZREM", KEYS[2], KEYS[1]); return nil end
        local ok, call = pcall(cjson.decode, raw)
        if not ok or not call then
          redis.call("ZREM", KEYS[2], KEYS[1]); return nil
        end
        if call.status ~= "ringing" then
          redis.call("ZREM", KEYS[2], KEYS[1]); return nil
        end
        call.status = "timing_out"
        redis.call("SET", KEYS[1], cjson.encode(call), "EX", ARGV[2])
        return cjson.encode(call)
        `,
        2,
        pairKey,
        CALL_TIMEOUTS_KEY,
        String(Date.now()),
        String(CALL_STATE_TTL)
      );

      if (!claimed || typeof claimed !== "string") return;

      let call: { callerId: number; calleeId: number };
      try {
        call = JSON.parse(claimed);
      } catch {
        await redis.zrem(CALL_TIMEOUTS_KEY, pairKey);
        return;
      }

      if (!isValidId(call.callerId) || !isValidId(call.calleeId)) {
        await redis.zrem(CALL_TIMEOUTS_KEY, pairKey);
        return;
      }
      const callerId = Number(call.callerId);
      const calleeId = Number(call.calleeId);
      if (callerId === calleeId) {
        await redis.zrem(CALL_TIMEOUTS_KEY, pairKey);
        return;
      }

      const terminated = await terminateCall(
        this.nsp,
        callerId,
        calleeId,
        "missed"
      );
      if (!terminated) {
        console.warn("[call:timeout-worker] call state already gone:", pairKey);
        return;
      }

      this.nsp.to(userRoom(callerId)).emit(CALL_TIMEOUT_EVENT, {
        from: calleeId,
        reason: "timeout",
      });
      this.nsp.to(userRoom(calleeId)).emit(CALL_TIMEOUT_EVENT, {
        from: callerId,
        reason: "timeout",
      });
    } finally {
      await redis
        .eval(
          `if redis.call("GET", KEYS[1]) == ARGV[1] then
             return redis.call("DEL", KEYS[1])
           end
           return 0`,
          1,
          lockKey,
          lockToken
        )
        .catch((err) =>
          console.warn("[call:timeout-worker] lock cleanup failed:", err)
        );
    }
  }
}