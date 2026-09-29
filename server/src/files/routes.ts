import { Router } from "express";
import { z } from "zod";
import { asyncRoute, requireAuth, type AuthedRequest } from "@learning/shared";
import { completeUpload, createFolder, createResumableUploadSession, initiateUpload, listFolder } from "./service.js";

const router = Router();

router.get("/", requireAuth, asyncRoute(async (req: AuthedRequest, res) => {
  const parentId = z.string().optional().parse(req.query.parentId);
  res.json({ nodes: await listFolder(req.user!, parentId) });
}));

router.post("/folders", requireAuth, asyncRoute(async (req: AuthedRequest, res) => {
  const input = z.object({ parentId: z.string().optional(), name: z.string().min(1) }).parse(req.body);
  res.status(201).json({ folder: await createFolder(req.user!, input) });
}));

router.post("/uploads", requireAuth, asyncRoute(async (req: AuthedRequest, res) => {
  const input = z.object({
    parentId: z.string().optional(),
    fileName: z.string().min(1),
    sizeBytes: z.coerce.bigint(),
    mimeType: z.string().min(1)
  }).parse(req.body);
  res.status(201).json(await initiateUpload(req.user!, input));
}));

router.post("/uploads/resumable", requireAuth, asyncRoute(async (req: AuthedRequest, res) => {
  const input = z.object({
    parentId: z.string().optional(),
    fileName: z.string().min(1),
    sizeBytes: z.coerce.bigint(),
    mimeType: z.string().min(1),
    partSizeBytes: z.number().int().positive().optional()
  }).parse(req.body);
  res.status(201).json(await createResumableUploadSession(req.user!, input));
}));

router.post("/uploads/:sessionId/complete", requireAuth, asyncRoute(async (req: AuthedRequest, res) => {
  const input = z.object({ checksum: z.string().optional() }).parse(req.body);
  res.json({ file: await completeUpload(req.user!, req.params.sessionId, input) });
}));

export default router;
