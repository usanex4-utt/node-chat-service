import { createHmac } from "node:crypto";
import { ENV } from "../config/env.js";

/** HMAC that only the callee receives, used by the push "Decline" button. */
export function declineToken(
  callId: string,
  callerId: number,
  calleeId: number
): string {
  return createHmac("sha256", ENV.FASTAPI_INTERNAL_PUSH_SECRET)
    .update(`decline:${callId}:${callerId}:${calleeId}`)
    .digest("hex");
}
