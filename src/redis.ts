// src/redis.ts
import Redis from "ioredis";
import { config } from "./config.js";

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
});

export const redisSub = new Redis(config.redisUrl);

redis.on("error", (e) => console.error("[redis] error", e));
redis.on("connect", () => console.log("[redis] connected"));
redisSub.on("error", (e) => console.error("[redisSub] error", e));

// =========================================================
// KEY BUILDERS
// Same as backend/services/redis/keys.py
// =========================================================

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

// Convenience helpers (jo chat.controller.ts use karta hai)
export const idemLockKey = (k: string) => keys.idempotency(`lock:${k}`);
export const idemResKey  = (k: string) => keys.idempotency(`result:${k}`);
export const userRoom    = (userId: number) => `user:${userId}`;