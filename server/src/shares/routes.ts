import { Router } from "express";
import { z } from "zod";
import { asyncRoute, requireAuth, type AuthedRequest } from "@learning/shared";
import { createShareLink, resolveShareLink } from "./service.js";

const router = Router();

router.post("/", requireAuth, asyncRoute(async (req: AuthedRequest, res) => {
  const input = z.object({
    fileNodeId: z.string(),
    expiresAt: z.string().datetime(),
    password: z.string().min(8).optional(),
    maxDownloads: z.number().int().positive().optional()
  }).parse(req.body);
  res.status(201).json(await createShareLink(req.user!, { ...input, expiresAt: new Date(input.expiresAt) }));
}));

router.post("/public/:token/resolve", asyncRoute(async (req, res) => {
  const input = z.object({ password: z.string().optional() }).parse(req.body);
  res.json(await resolveShareLink(req.params.token, input.password));
}));

export default router;
