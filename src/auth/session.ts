// src/auth/session.ts
import { redis, keys } from "../redis/index.js";
import { db } from "../db/index.js";
import { SESSION_TTL } from "../config/constants.js";

export interface AuthedUser {
  id: number;
  user_id: string;
  username: string;
  name: string;
  profile_photo: string | null;
}

function nowTs(): number {
  return Math.floor(Date.now() / 1000);
}

export async function loadUserById(
  id: number
): Promise<AuthedUser | null> {
  const { rows } = await db.query(
    `SELECT id, user_id, username, name, profile_photo, is_active
     FROM users WHERE id = $1 LIMIT 1`,
    [id]
  );
  if (!rows.length || !rows[0].is_active) return null;
  const u = rows[0];
  return {
    id: Number(u.id),
    user_id: u.user_id,
    username: u.username,
    name: u.name,
    profile_photo: u.profile_photo ?? null,
  };
}

/** Validate a session token: Redis fast path -> DB fallback. */
export async function validateSessionToken(
  token: string
): Promise<AuthedUser | null> {
  if (!token) return null;

  // Redis fast path
  try {
    const raw = await redis.get(keys.session(token));
    if (raw) {
      const data = JSON.parse(raw) as { user_id: number; exp: number };
      if (data.exp > nowTs()) {
        const user = await loadUserById(data.user_id);
        if (user) return user;
      } else {
        await redis.del(keys.session(token)).catch(() => {});
      }
    }
  } catch (e) {
    console.warn("[auth] redis session read failed", e);
  }

  // DB fallback
  const { rows } = await db.query(
    `SELECT user_id FROM user_sessions
     WHERE session_token = $1 AND is_active = TRUE
       AND expires_at > NOW()
     LIMIT 1`,
    [token]
  );
  if (rows.length === 0) return null;

  const user = await loadUserById(Number(rows[0].user_id));
  if (!user) return null;

  const exp = nowTs() + SESSION_TTL;
  await redis
    .set(
      keys.session(token),
      JSON.stringify({ user_id: user.id, exp }),
      "EX",
      SESSION_TTL
    )
    .catch(() => {});

  return user;
}
