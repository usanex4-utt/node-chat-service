// src/handlers/agoraToken.ts
import type { Request, Response } from "express";

// ✅ FIX: CommonJS package ko ESM me default import karke destructure karein
import pkg from "agora-token";
const { RtcTokenBuilder, RtcRole } = pkg;

const TOKEN_EXPIRY_SECONDS = 3600; // 1 hour

export function agoraTokenHandler(req: Request, res: Response) {
  const appId = process.env.AGORA_APP_ID;
  const appCert = process.env.AGORA_APP_CERTIFICATE;

  if (!appId || !appCert) {
    return res.status(500).json({ error: "Agora credentials not configured" });
  }

  const channel = String(req.query.channel || "").trim();
  const uidStr = String(req.query.uid || "0").trim();

  if (!channel) {
    return res.status(400).json({ error: "channel is required" });
  }
  if (!/^\d+$/.test(uidStr)) {
    return res.status(400).json({ error: "uid must be a number" });
  }

  const uid = parseInt(uidStr, 10);
  const now = Math.floor(Date.now() / 1000);
  const expireAt = now + TOKEN_EXPIRY_SECONDS;

  try {
    const token = RtcTokenBuilder.buildTokenWithUid(
      appId,
      appCert,
      channel,
      uid,
      RtcRole.PUBLISHER,
      expireAt,
      expireAt
    );

    return res.json({
      token,
      uid: String(uid),
      channel,
      appId,
      expiresAt: expireAt,
    });
  } catch (e: any) {
    return res.status(500).json({
      error: "Failed to generate token",
      details: e?.message || "unknown",
    });
  }
}