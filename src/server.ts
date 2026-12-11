// src/server.ts
import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import cors from "cors";
import "dotenv/config";

// Agora + Call handlers
import { agoraTokenHandler } from "./handlers/agoraToken.js";
import { registerCallHandlers } from "./handlers/call.js";

// Token verification
import { verifyToken } from "./utils/verifyToken.js";

const app = express();

// ----- CORS -----
const CORS_ORIGINS = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const isDev = process.env.NODE_ENV !== "production";
const corsOrigin = isDev ? true : CORS_ORIGINS;

app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json());

// ----- HTTP server + Socket.IO -----
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: corsOrigin,
    methods: ["GET", "POST"],
    credentials: true,
  },
});

// ----- Agora Token Route -----
app.get("/api/rtc/token", agoraTokenHandler);

// ----- Namespaces -----
const chatNs = io.of("/chat");
const notifyNs = io.of("/notifications");

// src/server.ts (Dono chatNs aur notifyNs me ye change karein)

chatNs.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) {
      console.log("❌ [Socket Auth] Token missing from client");
      return next(new Error("unauthorized"));
    }
    
    const userId = await verifyToken(token);
    socket.data.userId = userId;
    socket.join(`user:${userId}`);
    next();
  } catch (e: any) {
    console.log("❌ [Socket Auth Error]:", e.message); // <--- Ye line add karein
    next(new Error("unauthorized"));
  }
});

chatNs.on("connection", (socket) => {
  const userId = socket.data.userId;
  socket.emit("connected", { userId });

  // Register call handlers (Agora signaling)
  registerCallHandlers(io, socket, userId);
});

// ----- Notifications Namespace -----
notifyNs.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error("unauthorized"));
    const userId = await verifyToken(token);
    socket.data.userId = userId;
    socket.join(`user:${userId}`);
    next();
  } catch (e) {
    next(new Error("unauthorized"));
  }
});

notifyNs.on("connection", (socket) => {
  socket.emit("connected", { userId: socket.data.userId });
});

// ----- Start -----
const PORT = Number(process.env.PORT) || 8080;
httpServer.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});