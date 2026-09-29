import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const s3 = new S3Client({ region: process.env.AWS_REGION ?? "us-east-1" });
const bucket = process.env.S3_BUCKET ?? "learning-file-sharing";

export function storageKeyFor(ownerId: string, fileNodeId: string, fileName: string) {
  return `${ownerId}/${fileNodeId}/${fileName}`;
}

export async function createPresignedUploadUrl(input: { storageKey: string; mimeType: string; expiresInSeconds?: number }) {
  return getSignedUrl(s3, new PutObjectCommand({
    Bucket: bucket,
    Key: input.storageKey,
    ContentType: input.mimeType
  }), { expiresIn: input.expiresInSeconds ?? 900 });
}

export async function createPresignedDownloadUrl(input: { storageKey: string; fileName: string; expiresInSeconds?: number }) {
  return getSignedUrl(s3, new GetObjectCommand({
    Bucket: bucket,
    Key: input.storageKey,
    ResponseContentDisposition: `attachment; filename="${input.fileName.replace(/"/g, "")}"`
  }), { expiresIn: input.expiresInSeconds ?? 300 });
}
