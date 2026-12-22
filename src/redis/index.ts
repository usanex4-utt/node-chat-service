// src/redis/index.ts
import { Redis } from "ioredis";
import { ENV } from "../config/env.js";

export type RedisClient = Redis;

export const redis = new Redis(ENV.REDIS_URL, {
  maxRetriesPerRequest: 3,
  lazyConnect: false,
});

export const redisSub = new Redis(ENV.REDIS_URL, {
  maxRetriesPerRequest: 3,
});

export const keys = {
  session: (token: string) => `usanex:session:${token}`,
  presence: (userId: number | string) => `usanex:presence:${userId}`,
  unread: (userId: number | string) => `usanex:unread:${userId}`,
  rateLimit: (action: string, userId: number | string) =>
    `usanex:rl:${action}:${userId}`,
  wsBroadcast: "usanex:ws:broadcast",
};

export const idemLockKey = (base: string) => `usanex:idem:lock:${base}`;
export const idemResKey = (base: string) => `usanex:idem:result:${base}`;
export const userRoom = (userId: number | string) => `user:${userId}`;