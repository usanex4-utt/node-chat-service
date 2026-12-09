-- =========================================================
-- USANEX — NODE CHAT SERVICE SCHEMA (Reference + Idempotent)
-- node-chat-service/sql/schema.sql
--
-- This file mirrors backend/database/models.py + couple_models.py
-- so the Node service works against the SAME Postgres database.
--
-- Safe to run: every statement is idempotent.
-- =========================================================

-- ---------------------------------------------------------
-- 0. Extensions
-- ---------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()

-- ---------------------------------------------------------
-- 1. users (owned by FastAPI, read-only from Node)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id              SERIAL PRIMARY KEY,
  username        VARCHAR(100) NOT NULL UNIQUE,
  user_id         VARCHAR(30)  NOT NULL UNIQUE,
  name            VARCHAR(100) NOT NULL,
  mobile          VARCHAR(20)  NOT NULL UNIQUE,
  password_hash   VARCHAR(255) NOT NULL,
  profile_photo   VARCHAR(1000),
  bio             VARCHAR(500),
  website         VARCHAR(500),
  instagram       VARCHAR(500),
  social_link     VARCHAR(500),
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  is_verified     BOOLEAN NOT NULL DEFAULT FALSE,
  is_admin        BOOLEAN NOT NULL DEFAULT FALSE,
  is_private      BOOLEAN NOT NULL DEFAULT FALSE,
  hide_reel_counts        BOOLEAN NOT NULL DEFAULT FALSE,
  disable_reel_downloads  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  last_seen_at    TIMESTAMP
);

CREATE INDEX IF NOT EXISTS ix_users_name ON users (name);

-- ---------------------------------------------------------
-- 2. user_sessions (owned by FastAPI, read-only from Node)
--    Node reads this only as DB fallback if Redis miss.
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_sessions (
  id              SERIAL PRIMARY KEY,
  session_token   VARCHAR(128) NOT NULL UNIQUE,
  user_id         INTEGER NOT NULL,
  expires_at      TIMESTAMP NOT NULL,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  last_used_at    TIMESTAMP
);

CREATE INDEX IF NOT EXISTS ix_user_sessions_token ON user_sessions (session_token);
CREATE INDEX IF NOT EXISTS ix_user_sessions_user  ON user_sessions (user_id);

-- ---------------------------------------------------------
-- 3. user_connections (read-only from Node)
--    Node uses this to enforce "must be connected to chat".
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_connections (
  id              SERIAL PRIMARY KEY,
  user_one_id     INTEGER NOT NULL,
  user_two_id     INTEGER NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'connected',
  created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT ck_connection_different_users CHECK (user_one_id <> user_two_id),
  CONSTRAINT uq_user_connection_pair UNIQUE (user_one_id, user_two_id)
);

CREATE INDEX IF NOT EXISTS ix_user_connection_one_status ON user_connections (user_one_id, status);
CREATE INDEX IF NOT EXISTS ix_user_connection_two_status ON user_connections (user_two_id, status);

-- ---------------------------------------------------------
-- 4. chat_messages (owned by NODE — normal 1:1 chat)
--    FastAPI still reads for history/back-compat.
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_messages (
  id                   SERIAL PRIMARY KEY,
  sender_id            INTEGER NOT NULL,
  receiver_id          INTEGER NOT NULL,
  content              TEXT,
  media_url            VARCHAR(1000),
  media_type           VARCHAR(30),
  reply_to_message_id  INTEGER,
  is_read              INTEGER NOT NULL DEFAULT 0,
  is_delivered         INTEGER NOT NULL DEFAULT 0,
  is_deleted           INTEGER NOT NULL DEFAULT 0,
  is_edited            INTEGER NOT NULL DEFAULT 0,
  created_at           TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT ck_chat_different_users CHECK (sender_id <> receiver_id)
);

CREATE INDEX IF NOT EXISTS ix_chat_sender_receiver_created
  ON chat_messages (sender_id, receiver_id, created_at);
CREATE INDEX IF NOT EXISTS ix_chat_receiver_sender_created
  ON chat_messages (receiver_id, sender_id, created_at);
CREATE INDEX IF NOT EXISTS ix_chat_messages_receiver_unread
  ON chat_messages (receiver_id, is_read)
  WHERE is_read = 0 AND is_deleted = 0;

-- ---------------------------------------------------------
-- 5. couple_rooms (owned by NODE — couple chat room)
--    user_one_id < user_two_id is enforced by Node code.
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS couple_rooms (
  id                     SERIAL PRIMARY KEY,
  user_one_id            INTEGER NOT NULL,
  user_two_id            INTEGER NOT NULL,
  is_active              BOOLEAN NOT NULL DEFAULT TRUE,
  relationship_started_at TIMESTAMP,
  created_at             TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_couple_room_users UNIQUE (user_one_id, user_two_id)
);

CREATE INDEX IF NOT EXISTS ix_couple_room_user_one_two
  ON couple_rooms (user_one_id, user_two_id);

-- ---------------------------------------------------------
-- 6. couple_messages (owned by NODE)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS couple_messages (
  id                   SERIAL PRIMARY KEY,
  room_id              INTEGER NOT NULL,
  sender_id            INTEGER NOT NULL,
  receiver_id          INTEGER NOT NULL,
  content              TEXT,
  media_url            VARCHAR(1000),
  media_type           VARCHAR(30),
  message_type         VARCHAR(30) NOT NULL DEFAULT 'text',
  reply_to_message_id  INTEGER,
  is_deleted           BOOLEAN NOT NULL DEFAULT FALSE,
  is_edited            BOOLEAN NOT NULL DEFAULT FALSE,
  ai_mode              VARCHAR(50),
  ai_emotion           VARCHAR(50),
  ai_intent            VARCHAR(50),
  ai_intensity         FLOAT,
  ai_theme             VARCHAR(50),
  created_at           TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_couple_message_room_created
  ON couple_messages (room_id, created_at);
CREATE INDEX IF NOT EXISTS ix_couple_message_sender_created
  ON couple_messages (sender_id, created_at);
CREATE INDEX IF NOT EXISTS ix_couple_message_receiver_created
  ON couple_messages (receiver_id, created_at);

-- ---------------------------------------------------------
-- 7. couple_message_receipts (owned by NODE)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS couple_message_receipts (
  id           SERIAL PRIMARY KEY,
  message_id   INTEGER NOT NULL,
  receiver_id  INTEGER NOT NULL,
  delivered    BOOLEAN NOT NULL DEFAULT FALSE,
  delivered_at TIMESTAMP,
  seen         BOOLEAN NOT NULL DEFAULT FALSE,
  seen_at      TIMESTAMP,
  created_at   TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_couple_message_receipt UNIQUE (message_id, receiver_id)
);

CREATE INDEX IF NOT EXISTS ix_couple_receipt_message_receiver
  ON couple_message_receipts (message_id, receiver_id);

-- ---------------------------------------------------------
-- 8. user_device_tokens (owned by FastAPI; Node reads for FCM)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_device_tokens (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL,
  fcm_token    VARCHAR(512) NOT NULL UNIQUE,
  device_type  VARCHAR(20) NOT NULL DEFAULT 'web',
  created_at   TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_user_fcm_token UNIQUE (user_id, fcm_token)
);

CREATE INDEX IF NOT EXISTS ix_device_tokens_user ON user_device_tokens (user_id);

-- ---------------------------------------------------------
-- 9. connection_notifications (owned by FastAPI; Node reads for toast)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS connection_notifications (
  id                     SERIAL PRIMARY KEY,
  receiver_id            INTEGER NOT NULL,
  sender_id              INTEGER NOT NULL,
  connection_request_id  INTEGER,
  verification_id        INTEGER,
  notification_type      VARCHAR(50) NOT NULL,
  encrypted_code         VARCHAR(500),
  is_read                INTEGER NOT NULL DEFAULT 0,
  created_at             TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_conn_notif_receiver_created
  ON connection_notifications (receiver_id, created_at);

-- ---------------------------------------------------------
-- 10. Optional: idempotency table fallback (if Redis is down)
--     Node normally uses Redis; this is a safety net.
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_idempotency (
  idempotency_key  VARCHAR(255) PRIMARY KEY,
  client_user_id   INTEGER NOT NULL,
  peer_user_id     INTEGER NOT NULL,
  message_id       INTEGER,
  created_at       TIMESTAMP NOT NULL DEFAULT NOW(),
  expires_at       TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_chat_idem_expires
  ON chat_idempotency (expires_at);

-- ---------------------------------------------------------
-- 11. Verify sanity (you can run these SELECTs manually)
-- ---------------------------------------------------------
-- SELECT table_name FROM information_schema.tables
--   WHERE table_schema = 'public'
--     AND table_name IN (
--       'users','user_sessions','user_connections',
--       'chat_messages','couple_rooms','couple_messages',
--       'couple_message_receipts','user_device_tokens'
--     );
-- =========================================================
