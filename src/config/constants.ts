// src/config/constants.ts
// TTLs, rate limits, key prefixes, size limits.

export const SESSION_TTL = 30 * 24 * 3600;
export const PRESENCE_TTL = 60;

export const CALL_TIMEOUT_EVENT = "call:timeout";
export const IDEM_LOCK_TTL = 300;
export const IDEM_RESULT_TTL = 600;

export const RATE_LIMIT_PER_10S = 10;
export const RATE_LIMIT_WINDOW = 10;

export const CALL_INITIATE_LIMIT = 5;
export const CALL_INITIATE_WINDOW = 10;

export const CALL_SIGNAL_LIMIT = 120;
export const CALL_SIGNAL_WINDOW = 10;

export const CALL_RING_TIMEOUT = 45;
export const CALL_STATE_TTL = 90;
export const CALL_HEARTBEAT_INTERVAL = 15;

export const CALL_KEY_PREFIX = "usanex:call:user:";
export const CALL_PAIR_PREFIX = "usanex:call:pair:";

export const CALL_TIMEOUTS_KEY = "usanex:call:ringing:timeouts";
export const CALL_TIMEOUT_LOCK_PREFIX = "usanex:call:timeout:lock:";
export const CALL_TIMEOUT_POLL_INTERVAL = 1000;
export const CALL_TIMEOUT_LOCK_TTL = 15;
export const CALL_TIMEOUT_BATCH_SIZE = 50;

// Ringing state must outlive its timeout deadline.
export const CALL_RING_KEY_TTL = CALL_RING_TIMEOUT + 120;

export const MAX_MESSAGE_LENGTH = 10_000;
export const MAX_MEDIA_URL_LENGTH = 2048;
export const MAX_CLIENT_MESSAGE_ID_LENGTH = 128;
export const MAX_WEBRTC_SIGNAL_BYTES = 128 * 1024;

export const ALLOWED_MEDIA_TYPES = [
  "image",
  "video",
  "audio",
  "document",
] as const;

export const callUserKey = (userId: number) =>
  `${CALL_KEY_PREFIX}${userId}`;

export const callPairKey = (userId: number, peerId: number) => {
  const first = Math.min(userId, peerId);
  const second = Math.max(userId, peerId);
  return `${CALL_PAIR_PREFIX}${first}:${second}`;
};
