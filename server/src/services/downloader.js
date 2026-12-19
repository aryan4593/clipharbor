import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nanoid } from "nanoid";

const jobs = new Map();
const ytdlp = process.env.YTDLP_BINARY || "yt-dlp";
const youtubeClients = process.env.YTDLP_YOUTUBE_CLIENTS || "web,mweb,tv";
const potScript = [process.env.YTDLP_POT_SCRIPT, "/opt/pot/server/build/generate_once.js"].find((p) => p && existsSync(p)) || null;
const cookiesFile = (() => {
  if (process.env.YTDLP_COOKIES_FILE) return process.env.YTDLP_COOKIES_FILE;
  if (!process.env.YTDLP_COOKIES_BASE64) return null;
  try {
    const target = join(tmpdir(), "clipharbor-ytdlp-cookies.txt");
    writeFileSync(target, Buffer.from(process.env.YTDLP_COOKIES_BASE64, "base64"));
    return target;
  } catch { return null; }
})();
const isYouTubeUrl = (url) => {
  const host = new URL(url).hostname.replace(/^www\./, "");
  return host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be";
};
const baseYtdlpArgs = (url) => {
  const args = ["--socket-timeout", "15"];
  if (process.env.YTDLP_PROXY) args.push("--proxy", process.env.YTDLP_PROXY);
  if (cookiesFile) args.push("--cookies", cookiesFile);
  if (isYouTubeUrl(url)) {
    args.push("--js-runtimes", "node", "--extractor-args", `youtube:player_client=${youtubeClients}`);
    if (potScript) args.push("--extractor-args", `youtubepot-bgutilscript:script_path=${potScript}`);
  }
  return args;
};
const formatYtdlpError = (raw, url) => {
  const text = (raw || "").trim();
  if (isYouTubeUrl(url) && /Failed to extract any player response|Sign in to confirm you['’]?re not a bot/i.test(text)) {
    return "YouTube blocked this hosted server's datacenter IP from reading the video. Try another platform, run ClipHarbor locally, or configure YTDLP_PROXY / cookies on the server.";
  }
  return text;
};
export const displayFileName = (name) => name.replace(/^[A-Za-z0-9_-]{10}__/, "");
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
  let info;
  try {
    info = await runJson(["--no-playlist", "--dump-single-json", "--no-warnings", ...baseYtdlpArgs(url), url]);
  } catch (error) {
    throw new Error(formatYtdlpError(error?.message, url) || "Could not inspect that video link.");
  }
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
  const job = { id, url, formatId, status: "queued", progress: 0, createdAt: new Date().toISOString(), fileName: null, downloadName: null, downloadUrl: null, error: null };
  jobs.set(id, job);
  const prefix = `${id}__`;
  const output = join(downloadsDir, `${prefix}%(title).80B [%(id)s].%(ext)s`);
  const args = ["--no-playlist", ...baseYtdlpArgs(url), "-f", `${formatId}+bestaudio/best`, "--merge-output-format", "mp4", "--newline", "-o", output, url];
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
    if (code !== 0) { job.status = "failed"; job.error = formatYtdlpError(stderr, url) || `Download stopped (${code}).`; return; }
    try {
      const nowFiles = await readdir(downloadsDir);
      const name = nowFiles.find((file) => file.startsWith(prefix));
      if (!name) {
        job.status = "failed";
        job.error = "Download finished, but the output file was not found.";
        return;
      }
      job.status = "complete";
      job.progress = 100;
      job.fileName = name;
      job.downloadName = displayFileName(name);
      job.downloadUrl = `/api/downloads/${id}/file`;
    } catch (error) {
      job.status = "failed";
      job.error = error?.message || "Could not read completed download.";
    }
  });
  return job;
}

export function listJobs() { return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
