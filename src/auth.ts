// src/auth.ts
import { redis, keys } from "./redis.js";
import { db } from "./db.js";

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
        const user = await loadUser(data.user_id);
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

  const user = await loadUser(rows[0].user_id);
  if (!user) return null;

  const exp = nowTs() + 30 * 24 * 3600;
  await redis
    .set(
      keys.session(token),
      JSON.stringify({ user_id: user.id, exp }),
      "EX",
      30 * 24 * 3600
    )
    .catch(() => {});

  return user;
}

async function loadUser(id: number): Promise<AuthedUser | null> {
  const { rows } = await db.query(
    `SELECT id, user_id, username, name, profile_photo, is_active
     FROM users WHERE id = $1 LIMIT 1`,
    [id]
  );
  if (rows.length === 0) return null;
  const u = rows[0];
  if (!u.is_active) return null;
  return {
    id: u.id,
    user_id: u.user_id,
    username: u.username,
    name: u.name,
    profile_photo: u.profile_photo ?? null,
  };
}

export function extractToken(
  cookieHeader: string | undefined,
  authHeader: string | undefined
): string | null {
  if (cookieHeader) {
    const cookies = Object.fromEntries(
      cookieHeader.split(";").map((c) => {
        const [k, ...v] = c.trim().split("=");
        return [k, v.join("=")];
      })
    );
    const t = cookies[process.env.SESSION_COOKIE_NAME ?? "usanex_session"];
    if (t) return decodeURIComponent(t);
  }
  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return null;
}