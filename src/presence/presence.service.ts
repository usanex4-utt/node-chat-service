// src/presence/presence.service.ts
// Socket-counted presence backed by Redis.
import { redis } from "../redis/index.js";
import { keys } from "../redis/index.js";
import { PRESENCE_TTL } from "../config/constants.js";

const SOCKET_PREFIX = "usanex:presence:sockets:";
const LAST_SEEN_SUFFIX = ":last_seen";
const LAST_SEEN_TTL = 30 * 24 * 60 * 60;

const socketKey = (userId: number) => `${SOCKET_PREFIX}${userId}`;

export class PresenceCounter {
  async add(userId: number): Promise<boolean> {
    const result = await redis.eval(
      `
      local count = redis.call("INCR", KEYS[1])
      redis.call("EXPIRE", KEYS[1], ARGV[1])
      redis.call("SET", KEYS[2], "1", "EX", ARGV[2])
      if count == 1 then return 1 end
      return 0
      `,
      2,
      socketKey(userId),
      keys.presence(userId),
      String(24 * 60 * 60),
      String(PRESENCE_TTL)
    );
    return Number(result) === 1;
  }

  async remove(userId: number): Promise<boolean> {
    const result = await redis.eval(
      `
      local count = tonumber(redis.call("GET", KEYS[1]) or "0")
      if count <= 0 then
        redis.call("DEL", KEYS[1])
        return 0
      end
      count = redis.call("DECR", KEYS[1])
      if count <= 0 then
        redis.call("DEL", KEYS[1])
        redis.call("DEL", KEYS[2])
        return 1
      end
      redis.call("EXPIRE", KEYS[1], ARGV[1])
      return 0
      `,
      2,
      socketKey(userId),
      keys.presence(userId),
      String(24 * 60 * 60)
    );

    if (Number(result) === 1) {
      await redis
        .set(
          `${keys.presence(userId)}${LAST_SEEN_SUFFIX}`,
          new Date().toISOString(),
          "EX",
          LAST_SEEN_TTL
        )
        .catch(() => {});
      return true;
    }
    return false;
  }

  async heartbeat(userId: number): Promise<void> {
    await redis.eval(
      `
      local count = tonumber(redis.call("GET", KEYS[1]) or "0")
      if count <= 0 then
        redis.call("DEL", KEYS[1])
        redis.call("DEL", KEYS[2])
        return 0
      end
      redis.call("EXPIRE", KEYS[1], ARGV[1])
      redis.call("SET", KEYS[2], "1", "EX", ARGV[2])
      return 1
      `,
      2,
      socketKey(userId),
      keys.presence(userId),
      String(24 * 60 * 60),
      String(PRESENCE_TTL)
    );
  }

  async isOnline(userId: number): Promise<boolean> {
    return (await redis.exists(keys.presence(userId))) === 1;
  }

  async getLastSeen(userId: number): Promise<string | null> {
    return redis
      .get(`${keys.presence(userId)}${LAST_SEEN_SUFFIX}`)
      .catch(() => null);
  }
}

export const presence = new PresenceCounter();
