// src/redis.ts
import Redis from "ioredis";
import type { Redis as RedisType } from "ioredis"; // Type import alag se
import { config } from "./config.js";

if (!config.redisUrl) {
  throw new Error("REDIS_URL is not configured");
}

// Command client
export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  // ✅ FIX: 'times' ka type number set kiya
  retryStrategy(times: number) {
    const delay = Math.min(times * 50, 2000);
    return delay;
  },
});

// Dedicated subscriber
export const redisSub = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
});

// Event Listeners
redis.on("error", (e: any) => console.error("[redis] error", e?.message || e));
redis.on("connect", () => console.log("[redis] connected"));

redisSub.on("error", (e: any) => console.error("[redisSub] error", e?.message || e));
redisSub.on("connect", () => console.log("[redisSub] connected"));

const PREFIX = "usanex";

export const keys = {
  session: (token: string) => `${PREFIX}:session:${token}`,
  userSessions: (id: number) => `${PREFIX}:user_sessions:${id}`,
  presence: (id: number) => `${PREFIX}:presence:${id}`,
  roomPair: (a: number, b: number) => {
    const [x, y] = a < b ? [a, b] : [b, a];
    return `${PREFIX}:room:pair:${x}:${y}`;
  },
  recentMessages: (roomId: number) => `${PREFIX}:msg:recent:${roomId}`,
  unread: (id: number) => `${PREFIX}:unread:${id}`,
  otp: (purpose: string, identifier: string) =>
    `${PREFIX}:otp:${purpose}:${identifier}`,
  otpAttempts: (purpose: string, identifier: string) =>
    `${PREFIX}:otp:attempts:${purpose}:${identifier}`,
  rateLimit: (action: string, identifier: string | number) =>
    `${PREFIX}:rl:${action}:${identifier}`,
  idempotency: (key: string) => `${PREFIX}:idem:${key}`,
  wsBroadcast: `${PREFIX}:ws:broadcast`,
};

export const idemLockKey = (k: string) => keys.idempotency(`lock:${k}`);
export const idemResKey = (k: string) => keys.idempotency(`result:${k}`);
export const userRoom = (userId: number) => `user:${userId}`;

// ✅ FIX: Type export taaki chat.controller.ts ise use kar sake
export type RedisClient = RedisType;