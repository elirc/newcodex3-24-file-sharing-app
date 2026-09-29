import { ConflictError } from "@learning/shared";

export function assertWithinQuota(usedBytes: bigint, quotaBytes: bigint, additionalBytes: bigint) {
  if (additionalBytes < 0n) throw new ConflictError("Additional bytes cannot be negative");
  if (usedBytes + additionalBytes > quotaBytes) {
    throw new ConflictError("Storage quota exceeded", {
      usedBytes: usedBytes.toString(),
      quotaBytes: quotaBytes.toString(),
      additionalBytes: additionalBytes.toString()
    });
  }
}
