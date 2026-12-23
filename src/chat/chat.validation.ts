// src/chat/chat.validation.ts
import { redis, keys } from "../redis/index.js";
import {
  ALLOWED_MEDIA_TYPES,
  MAX_MEDIA_URL_LENGTH,
  RATE_LIMIT_PER_10S,
  RATE_LIMIT_WINDOW,
} from "../config/constants.js";

export function isValidId(value: unknown): boolean {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0;
}

export function normalizeMediaUrl(
  value: unknown
): string | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return undefined;

  const url = value.trim();
  if (!url || url.length > MAX_MEDIA_URL_LENGTH) return undefined;

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return undefined;
    return url;
  } catch {
    return undefined;
  }
}

export function normalizeMediaType(
  value: unknown
): string | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return undefined;

  const normalized = value.trim().toLowerCase();
  if (
    !ALLOWED_MEDIA_TYPES.includes(
      normalized as (typeof ALLOWED_MEDIA_TYPES)[number]
    )
  ) {
    return undefined;
  }
  return normalized;
}

export async function rateLimit(
  action: string,
  userId: number | string,
  limit: number = RATE_LIMIT_PER_10S,
  windowSeconds: number = RATE_LIMIT_WINDOW
): Promise<boolean> {
  const key = keys.rateLimit(action, userId);
  try {
    const result = await redis.eval(
      `
      local count = redis.call("INCR", KEYS[1])
      if count == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end
      if count <= tonumber(ARGV[2]) then return 1 end
      return 0
      `,
      1,
      key,
      String(windowSeconds),
      String(limit)
    );
    return Number(result) === 1;
  } catch (error) {
    console.error("[rate-limit] Redis unavailable:", {
      action,
      userId,
      key,
      error,
    });
    throw error;
  }
}