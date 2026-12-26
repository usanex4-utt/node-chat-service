// src/chat/chat.media.ts
// Chat media lives in a private Supabase bucket behind links that expire after
// one hour. The DB holds the link from upload time, so sign a new one on read.
import { ENV } from "../config/env.js";

const BUCKET = "chat-media";
const EXPIRES_IN = 3600;
// Reused for half the lifetime, so clients always get at least 30 minutes.
const REUSE_MS = 1_800_000;
const CACHE_MAX = 5000;

const cache = new Map<string, { url: string; until: number }>();

/** Storage path of a sender's own chat file, from a signed link or raw path. */
export function chatStoragePath(value: string, senderId: number): string | null {
  let path = value;

  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const prefix = `/storage/v1/object/sign/${BUCKET}/`;
      if (
        url.host !== new URL(ENV.SUPABASE_URL).host ||
        !url.pathname.startsWith(prefix)
      ) return null;
      path = decodeURIComponent(url.pathname.slice(prefix.length));
    } catch {
      return null;
    }
  }

  // Never sign a file outside the sender's own folder.
  if (!path.startsWith(`chats/${senderId}/`) || path.includes("..")) return null;
  return path;
}

async function signPaths(paths: string[]): Promise<void> {
  const response = await fetch(
    `${ENV.SUPABASE_URL}/storage/v1/object/sign/${BUCKET}`,
    {
      method: "POST",
      headers: {
        apikey: ENV.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expiresIn: EXPIRES_IN, paths }),
      signal: AbortSignal.timeout(5000),
    }
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const items = (await response.json()) as Array<{
    path?: string | null;
    signedURL?: string | null;
  }>;
  const until = Date.now() + REUSE_MS;
  if (cache.size + items.length > CACHE_MAX) cache.clear();
  for (const item of items) {
    if (!item.path || !item.signedURL) continue;
    cache.set(item.path, {
      url: encodeURI(`${ENV.SUPABASE_URL}/storage/v1${item.signedURL}`),
      until,
    });
  }
}

/** Replaces media_url in place. On any problem the stored value is kept. */
export async function refreshMediaUrls(
  rows: Array<{ sender_id: number; media_url: string | null }>
): Promise<void> {
  if (!ENV.SUPABASE_URL || !ENV.SUPABASE_SERVICE_ROLE_KEY) return;

  const targets = rows.flatMap((row) => {
    const path = row.media_url
      ? chatStoragePath(row.media_url, Number(row.sender_id))
      : null;
    return path ? [{ row, path }] : [];
  });
  if (!targets.length) return;

  const now = Date.now();
  const missing = [
    ...new Set(
      targets
        .filter(({ path }) => (cache.get(path)?.until ?? 0) <= now)
        .map(({ path }) => path)
    ),
  ];

  try {
    if (missing.length) await signPaths(missing);
  } catch (error) {
    console.warn("[chat] media link refresh failed:", error);
  }

  for (const { row, path } of targets) {
    const fresh = cache.get(path);
    if (fresh && fresh.until > Date.now()) row.media_url = fresh.url;
  }
}
