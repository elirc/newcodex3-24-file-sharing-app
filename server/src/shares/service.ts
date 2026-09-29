import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { ConflictError, NotFoundError, type SessionUser } from "@learning/shared";
import { createPresignedDownloadUrl } from "../storage/s3.js";

const prisma = new PrismaClient();

function hashToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function createShareLink(actor: SessionUser, input: { fileNodeId: string; expiresAt: Date; password?: string; maxDownloads?: number }) {
  const node = await prisma.fileNode.findFirst({ where: { id: input.fileNodeId, ownerId: actor.id } });
  if (!node || !node.storageKey) throw new NotFoundError("File");

  const token = crypto.randomBytes(32).toString("base64url");
  const share = await prisma.shareLink.create({
    data: {
      ownerId: actor.id,
      fileNodeId: input.fileNodeId,
      tokenHash: hashToken(token),
      passwordHash: input.password ? await bcrypt.hash(input.password, 12) : undefined,
      expiresAt: input.expiresAt,
      maxDownloads: input.maxDownloads
    }
  });

  return {
    share,
    url: `${process.env.WEB_ORIGIN ?? "http://localhost:5173"}/share/${token}`
  };
}

export async function resolveShareLink(token: string, password?: string) {
  return prisma.$transaction(async (tx) => {
    const share = await tx.shareLink.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { fileNode: true }
    });
    if (!share || share.expiresAt < new Date()) throw new NotFoundError("Share link");
    if (share.maxDownloads !== null && share.downloadCount >= share.maxDownloads) throw new ConflictError("Share download limit reached");
    if (share.passwordHash) {
      const ok = password ? await bcrypt.compare(password, share.passwordHash) : false;
      if (!ok) throw new ConflictError("Share password is required or invalid");
    }
    if (!share.fileNode.storageKey) throw new NotFoundError("Shared file");

    await tx.shareLink.update({ where: { id: share.id }, data: { downloadCount: { increment: 1 } } });
    const downloadUrl = await createPresignedDownloadUrl({ storageKey: share.fileNode.storageKey, fileName: share.fileNode.name });

    return {
      fileName: share.fileNode.name,
      sizeBytes: share.fileNode.sizeBytes.toString(),
      downloadUrl
    };
  });
}
