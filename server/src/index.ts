import cors from "cors";
import express from "express";
import helmet from "helmet";
import { errorHandler } from "@learning/shared";
import fileRoutes from "./files/routes.js";
import shareRoutes from "./shares/routes.js";

const app = express();

app.use(helmet());
app.use(cors({ origin: process.env.WEB_ORIGIN ?? "http://localhost:5173", credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use((req, _res, next) => {
  req.user = { id: req.header("x-user-id") ?? "files-user-1", email: req.header("x-user-email") ?? "files@example.com", roles: ["member"] };
  next();
});

app.get("/health", (_req, res) => res.json({ ok: true, service: "file-sharing-app" }));
app.use("/api/files", fileRoutes);
app.use("/api/shares", shareRoutes);
app.use(errorHandler);

app.listen(process.env.PORT ?? 4024, () => {
  console.log("File sharing API listening");
});
