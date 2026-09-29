import { PrismaClient } from "@prisma/client";
import { NotFoundError, type SessionUser } from "@learning/shared";
import { assertWithinQuota } from "./quota.js";
import { createPresignedUploadUrl, storageKeyFor } from "../storage/s3.js";

const prisma = new PrismaClient();

async function assertFolder(ownerId: string, parentId?: string) {
  if (!parentId) return;
  const folder = await prisma.fileNode.findFirst({ where: { id: parentId, ownerId, type: "FOLDER" } });
  if (!folder) throw new NotFoundError("Folder");
}

export async function createFolder(actor: SessionUser, input: { parentId?: string; name: string }) {
  await assertFolder(actor.id, input.parentId);
  return prisma.fileNode.create({
    data: {
      ownerId: actor.id,
      parentId: input.parentId,
      type: "FOLDER",
      name: input.name
    }
  });
}

export async function listFolder(actor: SessionUser, parentId?: string) {
  if (parentId) await assertFolder(actor.id, parentId);
  return prisma.fileNode.findMany({
    where: { ownerId: actor.id, parentId: parentId ?? null },
    orderBy: [{ type: "asc" }, { name: "asc" }]
  });
}

export async function initiateUpload(actor: SessionUser, input: { parentId?: string; fileName: string; sizeBytes: bigint; mimeType: string }) {
  await assertFolder(actor.id, input.parentId);

  return prisma.$transaction(async (tx) => {
    const owner = await tx.user.findUnique({ where: { id: actor.id } });
    if (!owner) throw new NotFoundError("User");
    assertWithinQuota(owner.usedBytes, owner.quotaBytes, input.sizeBytes);

    const fileNode = await tx.fileNode.create({
      data: {
        ownerId: actor.id,
        parentId: input.parentId,
        type: "FILE",
        name: input.fileName,
        sizeBytes: input.sizeBytes,
        mimeType: input.mimeType
      }
    });

    const storageKey = storageKeyFor(actor.id, fileNode.id, input.fileName);
    await tx.fileNode.update({ where: { id: fileNode.id }, data: { storageKey } });

    const session = await tx.uploadSession.create({
      data: {
        ownerId: actor.id,
        fileNodeId: fileNode.id,
        storageKey,
        fileName: input.fileName,
        sizeBytes: input.sizeBytes,
        expiresAt: new Date(Date.now() + 1000 * 60 * 60)
      }
    });

    const uploadUrl = await createPresignedUploadUrl({ storageKey, mimeType: input.mimeType });
    return { fileNode: { ...fileNode, storageKey }, session, uploadUrl };
  });
}

export async function completeUpload(actor: SessionUser, sessionId: string, input: { checksum?: string }) {
  return prisma.$transaction(async (tx) => {
    const session = await tx.uploadSession.findFirst({ where: { id: sessionId, ownerId: actor.id, status: "INITIATED" } });
    if (!session || !session.fileNodeId) throw new NotFoundError("Upload session");

    const node = await tx.fileNode.update({
      where: { id: session.fileNodeId },
      data: { checksum: input.checksum }
    });
    await tx.user.update({ where: { id: actor.id }, data: { usedBytes: { increment: session.sizeBytes } } });
    await tx.uploadSession.update({ where: { id: session.id }, data: { status: "COMPLETED" } });

    return node;
  });
}

export async function createResumableUploadSession(actor: SessionUser, input: { parentId?: string; fileName: string; sizeBytes: bigint; mimeType: string; partSizeBytes?: number }) {
  const initiated = await initiateUpload(actor, input);
  const partSizeBytes = input.partSizeBytes ?? 5 * 1024 * 1024;
  const partCount = Math.ceil(Number(input.sizeBytes) / partSizeBytes);

  return {
    ...initiated,
    partSizeBytes,
    parts: Array.from({ length: partCount }, (_value, index) => ({
      partNumber: index + 1,
      // In production, each part would get an UploadPart presigned URL from a multipart upload id.
      uploadUrl: initiated.uploadUrl
    }))
  };
}
