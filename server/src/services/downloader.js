import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { nanoid } from "nanoid";

const jobs = new Map();
const ytdlp = process.env.YTDLP_BINARY || "yt-dlp";
const youtubeCompatArgs = ["--js-runtimes", "node", "--extractor-args", "youtube:player_client=web,mweb,tv"];
const safeUrl = (value) => {
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
    return parsed.href;
  } catch { throw new Error("That is not a valid web URL."); }
};

function runJson(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ytdlp, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr.trim() || `yt-dlp exited with ${code}`)));
  });
}

const readableBytes = (bytes = 0) => bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const platformFrom = (url) => {
  const host = new URL(url).hostname.replace(/^www\./, "");
  const map = { "youtube.com": "YouTube", "youtu.be": "YouTube", "instagram.com": "Instagram", "x.com": "X", "twitter.com": "X", "facebook.com": "Facebook", "fb.watch": "Facebook", "tiktok.com": "TikTok", "vimeo.com": "Vimeo" };
  return Object.entries(map).find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1] || host;
};

export async function inspectVideo(input) {
  const url = safeUrl(input);
  const info = await runJson(["--no-playlist", "--dump-single-json", "--no-warnings", ...youtubeCompatArgs, url]);
  const formats = (info.formats || [])
    .filter((f) => f.vcodec !== "none" && f.height)
    .map((f) => ({
      id: f.format_id,
      label: `${f.height}p${f.fps && f.fps > 30 ? ` · ${f.fps}fps` : ""}`,
      height: f.height,
      extension: f.ext || "mp4",
      size: readableBytes(f.filesize || f.filesize_approx),
      hasAudio: f.acodec !== "none",
      note: f.format_note || (f.acodec === "none" ? "Video — audio will be merged" : "Video + audio")
    }))
    .filter((item, index, all) => all.findIndex((other) => other.label === item.label && other.extension === item.extension) === index)
    .sort((a, b) => b.height - a.height);
  if (!formats.length) throw new Error("No downloadable video formats were found for this link.");
  return {
    sourceUrl: url,
    platform: platformFrom(url),
    title: info.title || "Untitled video",
    thumbnail: info.thumbnail || null,
    duration: info.duration || null,
    uploader: info.uploader || info.channel || "Unknown creator",
    formats,
    legalNotice: "Only download videos you own or have permission to save. Respect platform terms and copyright."
  };
}

export async function createDownload({ url: input, formatId, downloadsDir }) {
  const url = safeUrl(input);
  const id = nanoid(10);
  const job = { id, url, formatId, status: "queued", progress: 0, createdAt: new Date().toISOString(), fileName: null, downloadUrl: null, error: null };
  jobs.set(id, job);
  const existing = new Set(await readdir(downloadsDir));
  const output = join(downloadsDir, "%(title).80B [%(id)s].%(ext)s");
  const args = ["--no-playlist", ...youtubeCompatArgs, "-f", `${formatId}+bestaudio/best`, "--merge-output-format", "mp4", "--newline", "-o", output, url];
  const child = spawn(ytdlp, args, { windowsHide: true });
  job.status = "downloading";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    const text = chunk.toString();
    const match = text.match(/\[download\]\s+([\d.]+)%/);
    if (match) job.progress = Math.min(99, Number(match[1]));
  });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", (error) => { job.status = "failed"; job.error = error.message; });
  child.on("close", async (code) => {
    if (code !== 0) { job.status = "failed"; job.error = stderr.trim() || `Download stopped (${code}).`; return; }
    const nowFiles = await readdir(downloadsDir);
    const name = nowFiles.find((file) => !existing.has(file));
    job.status = "complete";
    job.progress = 100;
    job.fileName = name || null;
    job.downloadUrl = name ? `/api/downloads/${id}/file` : null;
  });
  return job;
}

export function listJobs() { return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
