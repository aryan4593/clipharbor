import "dotenv/config";
import cors from "cors";
import express from "express";
import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDownload, inspectVideo, listJobs } from "./services/downloader.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const clientDist = join(root, "..", "client", "dist");
const downloadsDir = join(root, "downloads");
const app = express();

await mkdir(downloadsDir, { recursive: true });
app.use(cors());
app.use(express.json({ limit: "16kb" }));
app.use("/files", express.static(downloadsDir, { fallthrough: false }));

app.get("/api/health", async (_req, res) => {
  let fileCount = 0;
  try { fileCount = (await readdir(downloadsDir)).length; } catch { /* directory is created on boot */ }
  res.json({ ok: true, downloader: process.env.YTDLP_BINARY || "yt-dlp", fileCount });
});

app.post("/api/analyze", async (req, res, next) => {
  try {
    const { url } = req.body;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      return res.status(400).json({ error: "Enter a valid http(s) video URL." });
    }
    res.json(await inspectVideo(url));
  } catch (error) {
    next(error);
  }
});

app.post("/api/downloads", async (req, res, next) => {
  try {
    const { url, formatId } = req.body;
    if (typeof url !== "string" || typeof formatId !== "string") {
      return res.status(400).json({ error: "A video URL and quality are required." });
    }
    res.status(202).json(await createDownload({ url, formatId, downloadsDir }));
  } catch (error) {
    next(error);
  }
});

app.get("/api/downloads", (_req, res) => res.json({ jobs: listJobs() }));
app.get("/api/library", async (_req, res, next) => {
  try {
    const names = await readdir(downloadsDir);
    const files = await Promise.all(names.map(async (name) => {
      const path = join(downloadsDir, name);
      const info = await stat(path);
      return info.isFile() ? { name, size: info.size, modifiedAt: info.mtime.toISOString(), url: `/files/${encodeURIComponent(name)}` } : null;
    }));
    res.json({ files: files.filter(Boolean).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)) });
  } catch (error) { next(error); }
});

app.use((error, _req, res, _next) => {
  const message = error?.message || "Something went wrong.";
  console.error(error);
  res.status(500).json({ error: message.includes("ENOENT") ? "yt-dlp is not installed or is not on PATH. See the README setup steps." : message });
});

if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get("/{*splat}", (_req, res) => res.sendFile(join(clientDist, "index.html")));
}

const port = Number(process.env.PORT || 8787);
app.listen(port, () => console.log(`ClipHarbor API listening at http://localhost:${port}`));
