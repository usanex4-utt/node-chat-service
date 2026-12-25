// src/chat/chat.types.ts
export interface ChatSendPayload {
  receiverId: number;
  content?: string;
  clientMessageId: string;
  mediaUrl?: string | null;
  mediaType?: string | null;
  replyToMessageId?: number | null;
  messageType?: "text" | "image" | "video" | "audio" | "document";
}

export interface ChatEditPayload {
  peerId: number;
  messageId: number | string;
  content: string;
}

export interface ChatReadPayload {
  peerId: number;
  messageId: number | string;
}

export interface ChatDeliveredPayload {
  peerId: number;
  messageId: number | string;
}

export interface ChatTypingPayload {
  peerId: number;
  isTyping: boolean;
}

export interface ChatHistoryPayload {
  peerId: number;
  requestId?: string;
  limit?: number;
  offset?: number;
}

export interface InsertedRow {
  id: number;
  created_at: string;
}

export interface CallState {
  callerId: number;
  calleeId: number;
  callType: "audio" | "video";
  status: "ringing" | "accepted" | "timing_out";
  callerName?: string;
  callerPhoto?: string | null;
  callId?: string;
  startedAt?: number;
  acceptedAt?: number;
}

export type CallHistoryStatus =
  | "completed"
  | "missed"
  | "rejected"
  | "cancelled";