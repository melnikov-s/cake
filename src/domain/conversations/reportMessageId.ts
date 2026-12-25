import { createHash } from "node:crypto";

/** The report is a new admission, not the worker's input. Reusing that input ID
 * lets the recipient settle the worker's still-pending obligation a second time. */
export const reportMessageId = (turnId: string) => {
  const bytes = createHash("sha256").update(`cake:automatic-report:${turnId}`).digest();
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
