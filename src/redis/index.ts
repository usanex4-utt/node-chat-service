import { Redis } from "ioredis";
import { ENV } from "../config/env.js";

export const redis = new Redis(ENV.REDIS_URL, { maxRetriesPerRequest: 3 });
export const redisSub = new Redis(ENV.REDIS_URL, { maxRetriesPerRequest: 3 });

redis.on("error", (error) => console.error("[redis]", error.message));
redisSub.on("error", (error) => console.error("[redis:sub]", error.message));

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

/** Delete a lock only if this process still owns it. */
export async function releaseLock(key: string, token: string): Promise<void> {
  await redis.eval(
    `if redis.call("GET", KEYS[1]) == ARGV[1] then
       return redis.call("DEL", KEYS[1])
     end
     return 0`,
    1,
    key,
    token
  );
}
