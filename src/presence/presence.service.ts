// src/presence/presence.service.ts
import { redis, keys } from "../redis.js";

const PRESENCE_TTL = 60;

export async function setOnline(userId: number): Promise<void> {
  try {
    await redis.set(keys.presence(userId), "1", "EX", PRESENCE_TTL);
  } catch (e) {
    console.warn("[presence] setOnline failed", e);
  }
}

export async function setOffline(userId: number): Promise<void> {
  try {
    await redis.del(keys.presence(userId));
  } catch (e) {
    console.warn("[presence] setOffline failed", e);
  }
}

export async function isOnline(userId: number): Promise<boolean> {
  try {
    return (await redis.exists(keys.presence(userId))) === 1;
  } catch {
    return false;
  }
}

export async function heartbeat(userId: number): Promise<void> {
  await setOnline(userId);
}