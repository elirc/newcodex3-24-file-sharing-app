import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  await prisma.shareLink.deleteMany();
  await prisma.uploadSession.deleteMany();
  await prisma.fileNode.deleteMany();
  await prisma.user.deleteMany();

  const user = await prisma.user.create({
    data: { id: "files-user-1", email: "files@example.com", name: "Files User", quotaBytes: 5_368_709_120n, usedBytes: 1_048_576n }
  });
  const folder = await prisma.fileNode.create({ data: { ownerId: user.id, type: "FOLDER", name: "Client Work" } });
  await prisma.fileNode.create({
    data: {
      ownerId: user.id,
      parentId: folder.id,
      type: "FILE",
      name: "proposal.pdf",
      sizeBytes: 1_048_576n,
      mimeType: "application/pdf",
      storageKey: `${user.id}/demo/proposal.pdf`
    }
  });
}

main().finally(async () => prisma.$disconnect());
