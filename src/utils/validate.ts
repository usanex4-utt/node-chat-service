export function isValidId(value: unknown): boolean {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0;
}

/** A valid user ID that is not the current user. */
export function isValidPeer(peerId: number, selfId: number): boolean {
  return isValidId(peerId) && peerId !== selfId;
}
