import "dotenv/config";
import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createDownload, displayFileName, getStreamTarget, inspectVideo, listJobs } from "./services/downloader.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const clientDist = join(root, "..", "client", "dist");
const downloadsDir = join(root, "downloads");
const app = express();

const positiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};
const requestWindow = 15 * 60 * 1000;
const analyzeLimiter = rateLimit({
  windowMs: requestWindow,
  limit: positiveInt(process.env.ANALYZE_RATE_LIMIT, 8),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many link checks. Please wait a few minutes and try again." }
});
const downloadLimiter = rateLimit({
  windowMs: requestWindow,
  limit: positiveInt(process.env.DOWNLOAD_RATE_LIMIT, 3),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many download requests. Please wait a few minutes and try again." }
});

await mkdir(downloadsDir, { recursive: true });
app.set("trust proxy", 1);
const localCli = Boolean(process.env.TERABOX_CLI);
if (localCli) {
  app.use((req, res, next) => {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(req.hostname) ||
        (req.headers.origin && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.origin))) {
      return res.status(403).json({ error: "This ClipHarbor instance is local only." });
    }
    next();
  });
} else {
  app.use(cors());
}
app.use(express.json({ limit: "16kb" }));

const isLibraryName = name => !name.startsWith(".") && !/\.(part|ytdl|part-Frag\d+)$/i.test(name);
async function libraryEntries() {
  const entries = await readdir(downloadsDir, { withFileTypes: true });
  return entries.filter(entry => entry.isFile() && isLibraryName(entry.name));
}

app.get("/api/health", async (_req, res) => {
  const fileCount = (await libraryEntries()).length;
  res.json({ ok: true, downloader: process.env.YTDLP_BINARY || "yt-dlp", fileCount });
});

app.post("/api/analyze", analyzeLimiter, async (req, res, next) => {
  try {
    const { url } = req.body ?? {};
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      return res.status(400).json({ error: "Enter a valid http(s) video URL." });
    }
    res.json(await inspectVideo(url));
  } catch (error) {
    next(error);
  }
});

app.post("/api/downloads", downloadLimiter, async (req, res, next) => {
  try {
    const { url, formatId } = req.body ?? {};
    if (typeof url !== "string" || typeof formatId !== "string") {
      return res.status(400).json({ error: "A video URL and quality are required." });
    }
    res.status(202).json(await createDownload({ url, formatId, downloadsDir }));
  } catch (error) {
    next(error);
  }
});

app.get("/api/stream/:token", async (req, res, next) => {
  const target = getStreamTarget(req.params.token);
  if (!target) return res.status(404).json({ error: "That stream link expired. Check the video link again." });
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.on("close", abort);
  try {
    const headers = {};
    for (const [key, value] of Object.entries(target.headers || {})) {
      const lower = key.toLowerCase();
      if (["user-agent", "referer", "origin", "cookie", "accept-language"].includes(lower) && typeof value === "string") {
        headers[key] = value;
      }
    }
    if (req.headers.range) headers.Range = req.headers.range;
    const upstream = await fetch(target.url, { headers, signal: controller.signal, redirect: "follow" });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status === 416 ? 416 : 502).json({ error: "The source video refused streaming." });
    }
    res.status(upstream.status);
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "video/mp4");
    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
    res.setHeader("Cache-Control", "no-store");
    const contentLength = upstream.headers.get("content-length");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) res.setHeader("Content-Range", contentRange);
    if (!upstream.body) return res.end();
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (error) {
    if (controller.signal.aborted || error?.name === "AbortError") return;
    next(error);
  } finally {
    res.off("close", abort);
  }
});

app.get("/api/downloads", (_req, res) => res.json({ jobs: listJobs() }));
app.get("/api/downloads/:id/file", (req, res, next) => {
  const job = listJobs().find((item) => item.id === req.params.id);
  if (!job?.fileName) return res.status(404).json({ error: "That completed download is no longer available." });
  const path = join(downloadsDir, job.fileName);
  if (!existsSync(path)) return res.status(404).json({ error: "That file is no longer on the server. Please start the download again." });
  res.download(path, job.downloadName || displayFileName(job.fileName), (error) => error && !res.headersSent && next(error));
});
app.get("/api/library", async (_req, res, next) => {
  try {
    const entries = await libraryEntries();
    const files = await Promise.all(entries.map(async ({ name }) => {
      const path = join(downloadsDir, name);
      const info = await lstat(path).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      return info?.isFile() ? { name: displayFileName(name), size: info.size, modifiedAt: info.mtime.toISOString(), url: `/api/library/${encodeURIComponent(name)}` } : null;
    }));
    res.json({ files: files.filter(Boolean).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)) });
  } catch (error) { next(error); }
});
app.get("/api/library/:name", async (req, res, next) => {
  const name = req.params.name;
  if (!name || basename(name) !== name) return res.status(400).json({ error: "Invalid file name." });
  const path = join(downloadsDir, name);
  if (!isLibraryName(name) || !existsSync(path) || !(await lstat(path)).isFile()) {
    return res.status(404).json({ error: "That file is no longer on the server." });
  }
  res.download(path, displayFileName(name), (error) => error && !res.headersSent && next(error));
});

app.use((error, _req, res, _next) => {
  const message = error?.message || "Something went wrong.";
  if (error.code === "TERABOX_NO_LINK") return res.status(422).json({ error: message, code: error.code });
  if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON request." });
  const status = error.status || 500;
  if (status >= 500) console.error(error);
  res.status(status).json({ error: message });
});

if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get("/{*splat}", (_req, res) => res.sendFile(join(clientDist, "index.html")));
}

const port = Number(process.env.PORT || 8787);
app.listen(port, localCli ? "localhost" : undefined, () => console.log(`ClipHarbor API listening at http://localhost:${port}`));
