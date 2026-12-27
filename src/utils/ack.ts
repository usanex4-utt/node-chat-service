export type Ack = (result: unknown) => void;

/** Clients control this argument, so it may not be a function. */
export function toAck(value: unknown): Ack | undefined {
  return typeof value === "function" ? (value as Ack) : undefined;
}
