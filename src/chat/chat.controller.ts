// src/chat/chat.controller.ts
import type { Server, Namespace, Socket } from "socket.io";
import type { Pool } from "pg"; 
import axios from "axios";

// ✅ FIX: RedisClient type import kiya
import { RedisClient } from "../redis.js";

// =========================================================
// Config
// =========================================================

const SESSION_TTL       = 30 * 24 * 3600;
const PRESENCE_TTL      = 60;
const IDEM_LOCK_TTL     = 300;
const IDEM_RESULT_TTL   = 600;
const RATE_LIMIT_PER_10S = 10;
const RATE_LIMIT_WINDOW  = 10;

const FASTAPI_INTERNAL_PUSH_URL = process.env.FASTAPI_INTERNAL_PUSH_URL || "";
const FASTAPI_INTERNAL_PUSH_SECRET = process.env.FASTAPI_INTERNAL_PUSH_SECRET || "";

// =========================================================
// Types
// =========================================================

export interface AuthedUser {
  id: number;
  user_id: string;
  username: string;
  name: string;
  profile_photo: string | null;
}

interface SocketData {
  user?: AuthedUser;
  sessionToken?: string;
}

interface ChatSendPayload {
  receiverId: number;
  content?: string;
  clientMessageId: string;
  mediaUrl?: string | null;
  mediaType?: string | null;
  replyToMessageId?: number | null;
  messageType?: "text" | "image" | "video" | "audio" | "document";
}
interface ChatEditPayload {
  peerId: number;
  messageId: number | string;
  content: string;
}

interface ChatReadPayload {
  peerId: number;
  messageId: number | string;
}
interface ChatDeliveredPayload {
  peerId: number;
  messageId: number | string;
}

interface ChatTypingPayload {
  peerId: number;
  isTyping: boolean;
}

interface ChatHistoryPayload {
  peerId: number;
  requestId?: string;
  limit?: number;
  offset?: number;
}

interface InsertedRow {
  id: number;
  created_at: string;
}

import {
  keys,
  idemLockKey,
  idemResKey,
  userRoom,
} from "../redis.js";

const sessionKey  = keys.session;
const presenceKey = keys.presence;
const unreadKey   = keys.unread;
const rlKey       = keys.rateLimit;

// =========================================================
// Presence counter
// =========================================================

class PresenceCounter {
  private counts = new Map<number, number>();

  async add(userId: number, redis: RedisClient): Promise<boolean> {
    const prev = this.counts.get(userId) ?? 0;
    this.counts.set(userId, prev + 1);

    if (prev === 0) {
      await this.refreshTTL(userId, redis);
      return true;
    }

    return false;
  }

  async remove(userId: number, redis: RedisClient): Promise<boolean> {
    const prev = this.counts.get(userId) ?? 0;
    if (prev <= 0) return false;

    const next = prev - 1;

    if (next === 0) {
      this.counts.delete(userId);

      const lastSeenKey = `${presenceKey(userId)}:last_seen`;

      await redis.set(
        lastSeenKey,
        new Date().toISOString(),
        "EX",
        30 * 24 * 60 * 60
      ).catch(() => {});

      await redis.del(presenceKey(userId)).catch(() => {});
      return true;
    }

    this.counts.set(userId, next);
    return false;
  }

  async getLastSeen(
    userId: number,
    redis: RedisClient
  ): Promise<string | null> {
    return redis
      .get(`${presenceKey(userId)}:last_seen`)
      .catch(() => null);
  }

  async heartbeat(userId: number, redis: RedisClient): Promise<void> {
    if ((this.counts.get(userId) ?? 0) > 0) {
      await this.refreshTTL(userId, redis);
    }
  }

  private async refreshTTL(userId: number, redis: RedisClient): Promise<void> {
    await redis.set(presenceKey(userId), "1", "EX", PRESENCE_TTL).catch(() => {});
  }

  isOnline(userId: number): boolean {
    return (this.counts.get(userId) ?? 0) > 0;
  }
}



// =========================================================
// Chat Controller
// =========================================================

export class ChatController {
  private nsp: Namespace;
  private db: Pool;
  private redis: RedisClient; // ✅ FIX
  private presence = new PresenceCounter();
  private typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(opts: { io: Server; db: Pool; redis: RedisClient }) { // ✅ FIX
    this.db = opts.db;
    this.redis = opts.redis;
    this.nsp = opts.io.of("/chat");
    this._attachMiddleware();
    this._attachHandlers();
  }

  private _attachMiddleware() {
    this.nsp.use(async (socket, next) => {
      try {
        const token: string | undefined =
          (socket.handshake.auth?.token as string | undefined) ||
          (socket.handshake.headers.authorization as string | undefined)
            ?.replace(/^Bearer\s+/i, "").trim() ||
          (socket.handshake.query?.token as string | undefined);

        if (!token) return next(new Error("unauthorized"));

        const user = await this._resolveUserFromSession(token);
        if (!user) return next(new Error("unauthorized"));

        const data = socket.data as SocketData;
        data.user = user;
        data.sessionToken = token;

        next();
      } catch (err) {
        console.error("[chat] handshake error:", err);
        next(new Error("auth_failed"));
      }
    });
  }

  private async _resolveUserFromSession(token: string): Promise<AuthedUser | null> {
    try {
      const raw = await this.redis.get(sessionKey(token));
      if (raw) {
        const data = JSON.parse(raw) as { user_id: number; exp: number };
        const now = Math.floor(Date.now() / 1000);
        if (data.exp > now) {
          const user = await this._loadUser(data.user_id);
          if (user) return user;
        } else {
          await this.redis.del(sessionKey(token)).catch(() => {});
        }
      }
    } catch (err) {
      console.warn("[chat] redis session read failed:", err);
    }

    try {
      const { rows } = await this.db.query(
        `SELECT user_id FROM user_sessions
         WHERE session_token = $1 AND is_active = TRUE AND expires_at > NOW()
         LIMIT 1`,
        [token]
      );
      if (rows.length === 0) return null;

      const user = await this._loadUser(rows[0].user_id);
      if (!user) return null;

      const exp = Math.floor(Date.now() / 1000) + SESSION_TTL;
      await this.redis.set(
        sessionKey(token),
        JSON.stringify({ user_id: user.id, exp }),
        "EX",
        SESSION_TTL
      ).catch(() => {});

      return user;
    } catch (err) {
      console.warn("[chat] db session read failed:", err);
      return null;
    }
  }

  private async _loadUser(userId: number): Promise<AuthedUser | null> {
    const { rows } = await this.db.query(
      `SELECT id, user_id, username, name, profile_photo, is_active
       FROM users WHERE id = $1 LIMIT 1`,
      [userId]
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

  private _attachHandlers() {
    this.nsp.on("connection", async (socket: Socket) => {
      const data = socket.data as SocketData;
      const user = data.user!;

      console.log(`[chat] user ${user.username} (${user.id}) connected`);

      await socket.join(userRoom(user.id));

const becameOnline = await this.presence.add(user.id, this.redis);

socket.emit("connected", { userId: user.id });

if (becameOnline) {
  await this._broadcastPresence(user.id, true, null);
}
      const heartbeat = setInterval(() => {
        this.presence.heartbeat(user.id, this.redis).catch(() => {});
      }, 30_000);

      socket.on("ping", () => {
        this.presence.heartbeat(user.id, this.redis).catch(() => {});
        socket.emit("pong");
      });

      socket.on("chat:send", (payload: ChatSendPayload, ack?: Function) => {
        this._handleSend(socket, user, payload)
          .then((result) => ack?.(result))
          .catch((err) => {
            console.error("[chat] send error:", err);
            socket.emit("chat:error", {
              client_message_id: payload?.clientMessageId,
              code: 500,
              message: "Message could not be processed.",
            });
            ack?.({ error: "server_error" });
          });
      });
      socket.on("chat:edit", (payload: ChatEditPayload, ack?: Function) => {
        this._handleEdit(user, payload)
          .then((result) => ack?.(result))
          .catch((err) => {
            console.error("[chat] edit error:", err);
            ack?.({ error: "server_error" });
          });
      });
      socket.on("chat:delivered", (payload: ChatDeliveredPayload) => {
        this._handleDelivered(socket, user, payload).catch((err) =>
          console.error("[chat] delivered error:", err)
        );
      });

      socket.on("chat:read", (payload: ChatReadPayload) => {
        this._handleRead(socket, user, payload).catch((err) =>
          console.error("[chat] read error:", err)
        );
      });

      socket.on("chat:typing", (payload: ChatTypingPayload) => {
        this._handleTyping(socket, user, payload).catch((err) =>
          console.error("[chat] typing error:", err)
        );
      });

      socket.on("chat:history", (payload: ChatHistoryPayload) => {
        this._handleHistory(socket, user, payload).catch((err) =>
          console.error("[chat] history error:", err)
        );
      });

      socket.on("disconnect", async () => {
  clearInterval(heartbeat);

  console.log(`[chat] user ${user.username} (${user.id}) disconnected`);

  const wentOffline = await this.presence.remove(user.id, this.redis);
  const socketsLeft = await this.nsp.in(userRoom(user.id)).fetchSockets();

  if (socketsLeft.length === 0) {
    for (const [key, timer] of this.typingTimers.entries()) {
      if (key.startsWith(`${user.id}:`)) {
        clearTimeout(timer);
        this.typingTimers.delete(key);

        const peerId = Number(key.split(":")[1]);

        this.nsp.to(userRoom(peerId)).emit("chat:typing", {
          userId: user.id,
          isTyping: false,
        });
      }
    }

    if (wentOffline) {
      const lastSeen = await this.presence.getLastSeen(user.id, this.redis);
      await this._broadcastPresence(user.id, false, lastSeen);
    }
  }
});
    });
  }

  private async _handleSend(socket: Socket, sender: AuthedUser, payload: ChatSendPayload) {
    const receiverId = Number(payload?.receiverId);
    const content = (payload?.content ?? "").toString().slice(0, 10_000);
    const clientMessageId = (payload?.clientMessageId ?? "").toString();
    const mediaUrl = payload?.mediaUrl ?? null;
    const mediaType = payload?.mediaType ?? null;
    const replyToMessageId = payload?.replyToMessageId ?? null;

    if (!receiverId || isNaN(receiverId)) return { error: "invalid_receiver" };
    if (!clientMessageId) return { error: "missing_client_message_id" };
    if (sender.id === receiverId) return { error: "cannot_message_self" };
    if (!content && !mediaUrl) return { error: "empty_message" };

    const rl = await this._rateLimit("chat_send", sender.id);
    if (!rl) return { error: "rate_limited" };

    const idemBase = `${sender.id}:${receiverId}:${clientMessageId}`;
    const cached = await this.redis.get(idemResKey(idemBase)).catch(() => null);

    if (cached) {
      try {
        const parsed = JSON.parse(cached) as { message_id: number; created_at: string };
        return {
          client_message_id: clientMessageId,
          message_id: parsed.message_id,
          created_at: parsed.created_at,
          status: "sent",
          duplicate: true,
        };
      } catch { /* ignore */ }
    }

    const connected = await this._requireConnected(sender.id, receiverId);
    if (!connected) return { error: "not_connected" };

    if (replyToMessageId) {
      const { rows } = await this.db.query(
        `SELECT id FROM chat_messages
         WHERE id = $1 AND is_deleted = 0
           AND ((sender_id = $2 AND receiver_id = $3) OR (sender_id = $3 AND receiver_id = $2))
         LIMIT 1`,
        [replyToMessageId, sender.id, receiverId]
      );
      if (rows.length === 0) return { error: "invalid_reply" };
    }

    const lockKey = idemLockKey(idemBase);
    const locked = await this.redis.set(lockKey, "1", "EX", IDEM_LOCK_TTL, "NX").catch(() => "OK");
    if (locked !== "OK") return { error: "already_processing" };

    try {
      const { rows } = await this.db.query<InsertedRow>(
        `INSERT INTO chat_messages
           (sender_id, receiver_id, content, media_url, media_type,
            reply_to_message_id, is_read, is_delivered, is_deleted, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,0,0,0, NOW(), NOW())
         RETURNING id, created_at`,
        [sender.id, receiverId, content || null, mediaUrl, mediaType, replyToMessageId]
      );

      const inserted = rows[0];
      if (!inserted) {
        socket.emit("chat:error", { client_message_id: clientMessageId, code: 500, message: "Message insert returned no row." });
        return { error: "db_error" };
      }

      const wireMessage = {
        id: inserted.id,
        sender_id: sender.id,
        receiver_id: receiverId,
        content: content || null,
        media_url: mediaUrl,
        media_type: mediaType,
        reply_to_message_id: replyToMessageId,
        is_read: 0,
        is_delivered: 0,
        is_deleted: 0,
        is_edited: 0,
        created_at: inserted.created_at,
        updated_at: inserted.created_at,
        client_message_id: clientMessageId,
      };

      await this.redis.set(
        idemResKey(idemBase),
        JSON.stringify({ message_id: inserted.id, created_at: inserted.created_at }),
        "EX",
        IDEM_RESULT_TTL
      ).catch(() => {});

this.nsp.to(userRoom(receiverId)).emit("chat:message", { message: wireMessage });
this.nsp.to(userRoom(sender.id)).emit("chat:message", { message: wireMessage });

      socket.emit("chat:ack", {
        client_message_id: clientMessageId,
        message_id: inserted.id,
        created_at: inserted.created_at,
        status: "sent",
      });

      await this.redis.hincrby(unreadKey(receiverId), String(sender.id), 1).catch(() => {});

      this._pushIfOffline(sender, receiverId, content, mediaType, inserted.id)
        .catch((err) => console.warn("[chat] push failed:", err));

      return {
        client_message_id: clientMessageId,
        message_id: inserted.id,
        created_at: inserted.created_at,
        status: "sent",
      };
    } catch (err) {
      console.error("[chat] send db error:", err);
      socket.emit("chat:error", { client_message_id: clientMessageId, code: 500, message: "Message could not be saved." });
      return { error: "db_error" };
    } finally {
      await this.redis.del(lockKey).catch(() => {});
    }
  }

  
  private async _handleEdit(editor: AuthedUser, payload: ChatEditPayload) {
    const peerId = Number(payload?.peerId);
    const messageId = Number(payload?.messageId);
    const content = (payload?.content ?? "").toString().trim();

    if (!Number.isSafeInteger(peerId) || peerId <= 0) {
      return { error: "invalid_peer" };
    }

    if (!Number.isSafeInteger(messageId) || messageId <= 0) {
      return { error: "invalid_message" };
    }

    if (editor.id === peerId) {
      return { error: "invalid_peer" };
    }

    if (!content || content.length > 10_000) {
      return { error: "invalid_content" };
    }

    const connected = await this._requireConnected(editor.id, peerId);
    if (!connected) return { error: "not_connected" };

    const allowed = await this._rateLimit("chat_edit", editor.id);
    if (!allowed) return { error: "rate_limited" };

    const { rows } = await this.db.query(
      `UPDATE chat_messages
       SET content = $1,
           is_edited = 1,
           updated_at = NOW()
       WHERE id = $2
         AND sender_id = $3
         AND receiver_id = $4
         AND is_deleted = 0
         AND media_url IS NULL
       RETURNING id, sender_id, receiver_id, content,
                 media_url, media_type, reply_to_message_id,
                 is_read, is_delivered, is_deleted, is_edited,
                 created_at, updated_at`,
      [content, messageId, editor.id, peerId]
    );

    if (rows.length === 0) {
      return { error: "message_not_editable" };
    }

    const message = rows[0];

    this.nsp.to(userRoom(editor.id)).emit("chat:message:edited", {
      message,
    });

    this.nsp.to(userRoom(peerId)).emit("chat:message:edited", {
      message,
    });

    return {
      status: "edited",
      message,
    };
  }
  


  private async _handleDelivered(
  socket: Socket,
  receiver: AuthedUser,
  payload: ChatDeliveredPayload
) {
  const peerId = Number(payload?.peerId);
  const messageId = Number(payload?.messageId);

  if (!peerId || !messageId) return;

  const { rowCount } = await this.db.query(
    `UPDATE chat_messages
     SET is_delivered = 1, updated_at = NOW()
     WHERE id = $1
       AND sender_id = $2
       AND receiver_id = $3
       AND is_deleted = 0
       AND is_delivered = 0`,
    [messageId, peerId, receiver.id]
  );

  if ((rowCount ?? 0) > 0) {
    this.nsp.to(userRoom(peerId)).emit("chat:receipt", {
      message_id: messageId,
      status: "delivered",
    });
  }
  }
  
private async _handleRead(socket: Socket, reader: AuthedUser, payload: ChatReadPayload) {
  const peerId = Number(payload?.peerId);
  const messageId = Number(payload?.messageId);

  if (!Number.isSafeInteger(peerId) || peerId <= 0) return;
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return;

  const { rows } = await this.db.query<{ id: number }>(
    `UPDATE chat_messages
     SET is_read = 1, is_delivered = 1, updated_at = NOW()
     WHERE sender_id = $1
       AND receiver_id = $2
       AND id <= $3
       AND is_read = 0
       AND is_deleted = 0
     RETURNING id`,
    [peerId, reader.id, messageId]
  );

  // Only reduce the unread count for messages actually marked read.
  if (rows.length > 0) {
    await this.redis.eval(
      `local count = redis.call('HINCRBY', KEYS[1], ARGV[1], -tonumber(ARGV[2]))
       if count <= 0 then
         redis.call('HDEL', KEYS[1], ARGV[1])
         return 0
       end
       return count`,
      1,
      unreadKey(reader.id),
      String(peerId),
      String(rows.length)
    ).catch(() => {});
  }

  for (const row of rows) {
    this.nsp.to(userRoom(peerId)).emit("chat:receipt", {
      message_id: row.id,
      status: "read",
    });
  }
}
  

  
  

  private async _handleTyping(
  _socket: Socket,
  sender: AuthedUser,
  payload: ChatTypingPayload
) {
  const peerId = Number(payload?.peerId);
  if (!peerId || peerId === sender.id) return;

  const key = `${sender.id}:${peerId}`;
  const isTyping = !!payload.isTyping;

  const existingTimer = this.typingTimers.get(key);

  if (existingTimer) {
    clearTimeout(existingTimer);
    this.typingTimers.delete(key);
  }

  this.nsp.to(userRoom(peerId)).emit("chat:typing", {
    userId: sender.id,
    isTyping,
  });

  if (isTyping) {
    const timer = setTimeout(() => {
      this.typingTimers.delete(key);

      this.nsp.to(userRoom(peerId)).emit("chat:typing", {
        userId: sender.id,
        isTyping: false,
      });
    }, 5000);

    this.typingTimers.set(key, timer);
  }
  }

  
  private async _broadcastPresence(
    userId: number,
    online: boolean,
    lastSeen: string | null
  ) {
    try {
      const { rows } = await this.db.query(
        `SELECT DISTINCT
           CASE
             WHEN user_one_id = $1 THEN user_two_id
             ELSE user_one_id
           END AS peer_id
         FROM user_connections
         WHERE status IN ('connected', 'accepted')
           AND (user_one_id = $1 OR user_two_id = $1)`,
        [userId]
      );

      for (const row of rows) {
        const peerId = Number(row.peer_id);
        if (!peerId) continue;

        this.nsp.to(userRoom(peerId)).emit("chat:presence", {
          userId,
          online,
          lastSeen: online ? null : lastSeen,
        });
      }
    } catch (err) {
      console.error("[chat] presence broadcast error:", err);
    }
  }
  

  private async _handleHistory(socket: Socket, user: AuthedUser, payload: ChatHistoryPayload) {
    const peerId = Number(payload?.peerId);
    if (!peerId) return;

    const limit = Math.min(Math.max(Number(payload.limit) || 100, 1), 200);
    const offset = Math.max(Number(payload.offset) || 0, 0);

    try {
      const { rows } = await this.db.query(
        `SELECT id, sender_id, receiver_id, content, media_url, media_type,
                        reply_to_message_id, is_read, is_delivered, is_deleted,
        is_edited, created_at, updated_at
         FROM chat_messages
         WHERE is_deleted = 0
           AND ((sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1))
         ORDER BY created_at ASC, id ASC
         LIMIT $3 OFFSET $4`,
        [user.id, peerId, limit, offset]
      );

      socket.emit("chat:history", {
        peerId,
        requestId: payload.requestId ?? null,
        messages: rows,
      });

      const peerOnline = this.presence.isOnline(peerId);
const lastSeen = peerOnline
  ? null
  : await this.presence.getLastSeen(peerId, this.redis);

socket.emit("chat:presence", {
  userId: peerId,
  online: peerOnline,
  lastSeen,
});
    } catch (err) {
      console.error("[chat] history error:", err);
      socket.emit("chat:error", { code: 500, message: "Could not load history." });
    }
  }

  private async _requireConnected(a: number, b: number): Promise<boolean> {
    if (a === b) return true;
    const { rows } = await this.db.query(
      `SELECT id FROM user_connections
       WHERE status IN ('connected','accepted')
         AND ((user_one_id = $1 AND user_two_id = $2) OR (user_one_id = $2 AND user_two_id = $1))
       LIMIT 1`,
      [a, b]
    );
    return rows.length > 0;
  }

  private async _rateLimit(action: string, userId: number | string): Promise<boolean> {
    const key = rlKey(action, userId);
    try {
      const count = await this.redis.incr(key);
      if (count === 1) {
        await this.redis.expire(key, RATE_LIMIT_WINDOW);
      }
      return count <= RATE_LIMIT_PER_10S;
    } catch {
      return true;
    }
  }

  private async _pushIfOffline(
    sender: AuthedUser, receiverId: number, content: string, mediaType: string | null | undefined, messageId: number
  ) {
    if (this.presence.isOnline(receiverId)) return;
    if (!FASTAPI_INTERNAL_PUSH_URL) return;

    const body = (content && content.trim()) || (mediaType ? `Sent a ${mediaType}` : "New message");

    await axios.post(
      FASTAPI_INTERNAL_PUSH_URL,
      {
        user_id: receiverId,
        title: `New message from ${sender.name}`,
        body: body.slice(0, 100),
        data: {
          type: "chat",
          message_id: String(messageId),
          sender_id: String(sender.id),
          sender_user_id: sender.user_id,
        },
      },
      {
        timeout: 8000,
        headers: {
          "x-internal-secret": FASTAPI_INTERNAL_PUSH_SECRET,
          "content-type": "application/json",
        },
      }
    );
  }
}

export function attachChatController(opts: { io: Server; db: Pool; redis: RedisClient }): ChatController {
  return new ChatController(opts);
}
