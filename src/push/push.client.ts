import axios from "axios";
import { ENV } from "../config/env.js";

export interface PushMessage {
  user_id: number;
  title: string;
  body: string;
  data: Record<string, string>;
}

export function isPushConfigured(): boolean {
  return Boolean(
    ENV.FASTAPI_INTERNAL_PUSH_URL && ENV.FASTAPI_INTERNAL_PUSH_SECRET
  );
}

export function sendPush(message: PushMessage) {
  return axios.post(ENV.FASTAPI_INTERNAL_PUSH_URL, message, {
    timeout: 8000,
    headers: {
      "x-internal-secret": ENV.FASTAPI_INTERNAL_PUSH_SECRET,
      "content-type": "application/json",
    },
  });
}
