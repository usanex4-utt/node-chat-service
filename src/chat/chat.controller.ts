// src/chat/chat.controller.ts
import type { Server, Namespace, Socket } from "socket.io";
import type { Pool } from "pg";
import type Redis from "ioredis";
import axios from "axios";

// =========================================================
// Config
// =========================================================

const SESSION_TTL       = 30 * 24 * 3600;
const PRESENCE_TTL      = 60;
const IDEM_LOCK_TTL     = 300;
const IDEM_RESULT_TTL   = 600;
const RATE_LIMIT_PER_10S = 10;
const RATE_LIMIT_WINDOW  = 10;

const FASTAPI_INTERNAL_PUSH_URL =
  process.env.FASTAPI_INTERNAL_PUSH_URL || "";
const FASTAPI_INTERNAL_PUSH_SECRET =
  process.env.FASTAPI_INTERNAL_PUSH_SECRET || "";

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

interface ChatReadPayload {
  peerId: number;
  messageId: number | string;
}

interface ChatTypingPayload {
  peerId: number;
  isTyping: boolean;
}

interface ChatHistoryPayload {
  peerId: number;
  limit?: number;
  offset?: number;
}

// A single inserted row
interface InsertedRow {
  id: number;
  created_at: string;
}

// =========================================================
// Key helpers (import from redis.ts to stay in sync)
// =========================================================

import {
  redis as defaultRedis,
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

  async add(userId: number, redis: Redis): Promise<boolean> {
    const prev = this.counts.get(userId) ?? 0;
    this.counts.set(userId, prev + 1);
    if (prev === 0) {
      await this.refreshTTL(userId, redis);
      return true;
    }
    return false;
  }

  async remove(userId: number, redis: Redis): Promise<boolean> {
    const prev = this.counts.get(userId) ?? 0;
    if (prev <= 0) return false;
    const next = prev - 1;
    if (next === 0) {
      this.counts.delete(userId);
      await redis.del(presenceKey(userId)).catch(() => {});
      return true;
    }
    this.counts.set(userId, next);
    return false;
  }

  async heartbeat(userId: number, redis: Redis): Promise<void> {
    if ((this.counts.get(userId) ?? 0) > 0) {
      await this.refreshTTL(userId, redis);
    }
  }

  private async refreshTTL(userId: number, redis: Redis): Promise<void> {
    await redis
      .set(presenceKey(userId), "1", "EX", PRESENCE_TTL)
      .catch(() => {});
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
  private redis: Redis;
  private presence = new PresenceCounter();

  constructor(opts: { io: Server; db: Pool; redis: Redis }) {
    this.db = opts.db;
    this.redis = opts.redis;
    this.nsp = opts.io.of("/chat");
    this._attachMiddleware();
    this._attachHandlers();
  }

  // -----------------------------------------------------
  // Middleware: session auth
  // -----------------------------------------------------

  private _attachMiddleware() {
    this.nsp.use(async (socket, next) => {
      try {
        const token: string | undefined =
          (socket.handshake.auth?.token as string | undefined) ||
          (socket.handshake.headers.authorization as string | undefined)
            ?.replace(/^Bearer\s+/i, "")
            .trim() ||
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

  private async _resolveUserFromSession(
    token: string
  ): Promise<AuthedUser | null> {
    // Redis fast path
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

    // DB fallback
    try {
      const { rows } = await this.db.query(
        `SELECT user_id FROM user_sessions
         WHERE session_token = $1
           AND is_active = TRUE
           AND expires_at > NOW()
         LIMIT 1`,
        [token]
      );
      if (rows.length === 0) return null;

      const user = await this._loadUser(rows[0].user_id);
      if (!user) return null;

      const exp = Math.floor(Date.now() / 1000) + SESSION_TTL;
      await this.redis
        .set(
          sessionKey(token),
          JSON.stringify({ user_id: user.id, exp }),
          "EX",
          SESSION_TTL
        )
        .catch(() => {});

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

  // -----------------------------------------------------
  // Connection handler
  // -----------------------------------------------------

  private _attachHandlers() {
    this.nsp.on("connection", async (socket: Socket) => {
      const data = socket.data as SocketData;
      const user = data.user!;

      console.log(`[chat] user ${user.username} (${user.id}) connected`);

      await socket.join(userRoom(user.id));
      await this.presence.add(user.id, this.redis);

      socket.emit("connected", { userId: user.id });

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
        console.log(
          `[chat] user ${user.username} (${user.id}) disconnected`
        );
        const socketsLeft = await this.nsp
          .in(userRoom(user.id))
          .fetchSockets();
        if (socketsLeft.length === 0) {
          await this.presence.remove(user.id, this.redis);
        }
      });
    });
  }

  // -----------------------------------------------------
  // chat:send
  // -----------------------------------------------------

  private async _handleSend(
    socket: Socket,
    sender: AuthedUser,
    payload: ChatSendPayload
  ) {
    // ---- Validate ----
    const receiverId = Number(payload?.receiverId);
    const content = (payload?.content ?? "").toString().slice(0, 10_000);
    const clientMessageId = (payload?.clientMessageId ?? "").toString();
    const mediaUrl = payload?.mediaUrl ?? null;
    const mediaType = payload?.mediaType ?? null;
    const replyToMessageId = payload?.replyToMessageId ?? null;

    if (!receiverId || isNaN(receiverId)) {
      return { error: "invalid_receiver" };
    }
    if (!clientMessageId) {
      return { error: "missing_client_message_id" };
    }
    if (sender.id === receiverId) {
      return { error: "cannot_message_self" };
    }
    if (!content && !mediaUrl) {
      return { error: "empty_message" };
    }

    // ---- Rate limit ----
    const rl = await this._rateLimit("chat_send", sender.id);
    if (!rl) {
      return { error: "rate_limited" };
    }

    // ---- Idempotency check ----
    const idemBase = `${sender.id}:${receiverId}:${clientMessageId}`;
    const cached = await this.redis
      .get(idemResKey(idemBase))
      .catch(() => null);

    if (cached) {
      try {
        const parsed = JSON.parse(cached) as {
          message_id: number;
          created_at: string;
        };
        return {
          client_message_id: clientMessageId,
          message_id: parsed.message_id,
          created_at: parsed.created_at,
          status: "sent",
          duplicate: true,
        };
      } catch {
        /* ignore */
      }
    }

    // ---- Connection requirement ----
    const connected = await this._requireConnected(sender.id, receiverId);
    if (!connected) {
      return { error: "not_connected" };
    }

    // ---- Reply validation ----
    if (replyToMessageId) {
      const { rows } = await this.db.query(
        `SELECT id FROM chat_messages
         WHERE id = $1 AND is_deleted = 0
           AND ((sender_id = $2 AND receiver_id = $3)
             OR (sender_id = $3 AND receiver_id = $2))
         LIMIT 1`,
        [replyToMessageId, sender.id, receiverId]
      );
      if (rows.length === 0) {
        return { error: "invalid_reply" };
      }
    }

    // ---- Acquire idempotency lock ----
    const lockKey = idemLockKey(idemBase);
    const locked = await this.redis
      .set(lockKey, "1", "EX", IDEM_LOCK_TTL, "NX")
      .catch(() => "OK");

    if (locked !== "OK") {
      return { error: "already_processing" };
    }

    try {
      // ---- Insert ----
      const { rows } = await this.db.query<InsertedRow>(
        `INSERT INTO chat_messages
           (sender_id, receiver_id, content, media_url, media_type,
            reply_to_message_id, is_read, is_delivered, is_deleted,
            created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,0,0,0, NOW(), NOW())
         RETURNING id, created_at`,
        [
          sender.id,
          receiverId,
          content || null,
          mediaUrl,
          mediaType,
          replyToMessageId,
        ]
      );

      // ✅ FIX: non-null assertion ke badle explicit check
      const inserted = rows[0];
      if (!inserted) {
        socket.emit("chat:error", {
          client_message_id: clientMessageId,
          code: 500,
          message: "Message insert returned no row.",
        });
        return { error: "db_error" };
      }

      // Ab `inserted` ka type `InsertedRow` hai (never null)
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
        created_at: inserted.created_at,
        updated_at: inserted.created_at,
        client_message_id: clientMessageId,
      };

      // Cache idempotency result
      await this.redis
        .set(
          idemResKey(idemBase),
          JSON.stringify({
            message_id: inserted.id,
            created_at: inserted.created_at,
          }),
          "EX",
          IDEM_RESULT_TTL
        )
        .catch(() => {});

      // Deliver
      this.nsp
        .to(userRoom(receiverId))
        .emit("chat:message", { message: wireMessage });

      socket
        .to(userRoom(sender.id))
        .emit("chat:message", { message: wireMessage });

      socket.emit("chat:ack", {
        client_message_id: clientMessageId,
        message_id: inserted.id,
        created_at: inserted.created_at,
        status: "sent",
      });

      // Unread
      await this.redis
        .hincrby(unreadKey(receiverId), String(sender.id), 1)
        .catch(() => {});

      // Offline push
      this._pushIfOffline(
        sender,
        receiverId,
        content,
        mediaType,
        inserted.id
      ).catch((err) => console.warn("[chat] push failed:", err));

      return {
        client_message_id: clientMessageId,
        message_id: inserted.id,
        created_at: inserted.created_at,
        status: "sent",
      };
    } catch (err) {
      console.error("[chat] send db error:", err);
      socket.emit("chat:error", {
        client_message_id: clientMessageId,
        code: 500,
        message: "Message could not be saved.",
      });
      return { error: "db_error" };
    } finally {
      await this.redis.del(lockKey).catch(() => {});
    }
  }

  // -----------------------------------------------------
  // chat:read
  // -----------------------------------------------------

  private async _handleRead(
    socket: Socket,
    reader: AuthedUser,
    payload: ChatReadPayload
  ) {
    const peerId = Number(payload?.peerId);
    const messageId = payload?.messageId;
    if (!peerId || messageId == null) return;

    const { rowCount } = await this.db.query(
      `UPDATE chat_messages
       SET is_read = 1, is_delivered = 1, updated_at = NOW()
       WHERE sender_id = $1 AND receiver_id = $2
         AND is_read = 0 AND is_deleted = 0`,
      [peerId, reader.id]
    );

    await this.redis
      .hdel(unreadKey(reader.id), String(peerId))
      .catch(() => {});

    if ((rowCount ?? 0) > 0) {
      this.nsp.to(userRoom(peerId)).emit("chat:receipt", {
        message_id: messageId,
        status: "read",
      });
    }
  }

  // -----------------------------------------------------
  // chat:typing
  // -----------------------------------------------------

  private async _handleTyping(
    _socket: Socket,
    sender: AuthedUser,
    payload: ChatTypingPayload
  ) {
    const peerId = Number(payload?.peerId);
    if (!peerId) return;
    this.nsp.to(userRoom(peerId)).emit("chat:typing", {
      userId: sender.id,
      isTyping: !!payload.isTyping,
    });
  }

  // -----------------------------------------------------
  // chat:history
  // -----------------------------------------------------

  private async _handleHistory(
    socket: Socket,
    user: AuthedUser,
    payload: ChatHistoryPayload
  ) {
    const peerId = Number(payload?.peerId);
    if (!peerId) return;

    const limit = Math.min(Math.max(Number(payload.limit) || 100, 1), 200);
    const offset = Math.max(Number(payload.offset) || 0, 0);

    try {
      const { rows } = await this.db.query(
        `SELECT id, sender_id, receiver_id, content, media_url, media_type,
                reply_to_message_id, is_read, is_delivered, is_deleted,
                created_at, updated_at
         FROM chat_messages
         WHERE is_deleted = 0
           AND ((sender_id = $1 AND receiver_id = $2)
             OR (sender_id = $2 AND receiver_id = $1))
         ORDER BY created_at ASC, id ASC
         LIMIT $3 OFFSET $4`,
        [user.id, peerId, limit, offset]
      );

      socket.emit("chat:history", { messages: rows });

      const peerOnline = this.presence.isOnline(peerId);
      socket.emit("chat:presence", {
        userId: peerId,
        online: peerOnline,
        lastSeen: null,
      });
    } catch (err) {
      console.error("[chat] history error:", err);
      socket.emit("chat:error", {
        code: 500,
        message: "Could not load history.",
      });
    }
  }

  // -----------------------------------------------------
  // Helpers
  // -----------------------------------------------------

  private async _requireConnected(a: number, b: number): Promise<boolean> {
    if (a === b) return true;
    const { rows } = await this.db.query(
      `SELECT id FROM user_connections
       WHERE status IN ('connected','accepted')
         AND ((user_one_id = $1 AND user_two_id = $2)
           OR (user_one_id = $2 AND user_two_id = $1))
       LIMIT 1`,
      [a, b]
    );
    return rows.length > 0;
  }

  private async _rateLimit(
    action: string,
    userId: number | string
  ): Promise<boolean> {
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
    sender: AuthedUser,
    receiverId: number,
    content: string,
    mediaType: string | null | undefined,
    messageId: number
  ) {
    if (this.presence.isOnline(receiverId)) return;
    if (!FASTAPI_INTERNAL_PUSH_URL) return;

    const body =
      (content && content.trim()) ||
      (mediaType ? `Sent a ${mediaType}` : "New message");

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

// =========================================================
// Factory
// =========================================================

export function attachChatController(opts: {
  io: Server;
  db: Pool;
  redis: Redis;
}): ChatController {
  return new ChatController(opts);
}