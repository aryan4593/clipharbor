import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { nanoid } from "nanoid";
import { cliSignedIn, downloadTeraBoxFile, usesTeraBoxCli } from "./terabox-cli.js";
import { downloadDirectUrl, isDiskwalaUrl, isTeraBoxUrl, resolveDiskwala, resolveTeraBox, safeFileName } from "./resolvers.js";

const jobs = new Map();
const streams = new Map();
const STREAM_TTL_MS = 20 * 60 * 1000;
const ytdlp = process.env.YTDLP_BINARY || "yt-dlp";
const youtubeClients = process.env.YTDLP_YOUTUBE_CLIENTS;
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
const baseYtdlpArgs = (url, { useCookies = true } = {}) => {
  const args = ["--socket-timeout", "15", "--encoding", "utf-8"];
  if (process.env.FFMPEG_LOCATION) args.push("--ffmpeg-location", process.env.FFMPEG_LOCATION);
  if (process.env.YTDLP_PROXY) args.push("--proxy", process.env.YTDLP_PROXY);
  if (useCookies && cookiesFile) args.push("--cookies", cookiesFile);
  if (isYouTubeUrl(url)) {
    args.push("--js-runtimes", "node");
    if (youtubeClients) args.push("--extractor-args", `youtube:player_client=${youtubeClients}`);
    if (potScript) args.push("--extractor-args", `youtubepot-bgutilscript:script_path=${potScript}`);
  }
  return args;
};
const platformError = (raw, url) => {
  const text = (raw || "").trim();
  if (platformFrom(url) === "Instagram") {
    if (/not available in your country|restricted video/i.test(text)) {
      return "Instagram restricted this video for the server’s region or anonymous access. Try another public video, or run ClipHarbor locally in a region where it’s available.";
    }
    if (/http error 400|bad request|video info extraction failed/i.test(text)) {
      return "Instagram rejected this request (HTTP 400). Try removing extra query parameters from the link, refreshing your cookies, or running ClipHarbor locally.";
    }
    if (/requested content is not available|rate.limit reached|login required|log in to|sign in to/i.test(text)) {
      return "Instagram couldn’t share this video. Check that the reel is public, try again later, or update yt-dlp.";
    }
  }
  if (isYouTubeUrl(url)) {
    if (/video (?:is )?unavailable|private video/i.test(text)) return "This YouTube video is unavailable. Check the link or try another public video.";
    if (/sign in to confirm/i.test(text)) return "YouTube requires verification for this video. Try another public video.";
    if (/failed to extract any player response|page needs to be reloaded/i.test(text)) return "YouTube couldn’t load this video. Update yt-dlp and check any custom YouTube player settings.";
  }
};
export const displayFileName = (name) => name.replace(/^[A-Za-z0-9_-]{10}__/, "");
const safeUrl = (value) => {
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if ((host === "instagram.com" || host.endsWith(".instagram.com")) && /^\/(reel|reels|p|tv)\//i.test(parsed.pathname)) {
      parsed.search = "";
      parsed.hash = "";
    }
    return parsed.href;
  } catch { throw Object.assign(new Error("That is not a valid web URL."), { status: 400 }); }
};

const startupError = error => error.code === "ENOENT" ?
  new Error("yt-dlp is not installed or is not on PATH. See the README setup steps.") : error;

function runJson(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ytdlp, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", error => reject(startupError(error)));
    child.on("close", code => {
      if (code !== 0) return reject(new Error(stderr.trim() || `yt-dlp exited with ${code}`));
      try { resolve(JSON.parse(stdout)); }
      catch { reject(new Error("Could not read video metadata. Try checking the link again.")); }
    });
  });
}

function readableBytes(bytes, videoOnly) {
  if (!bytes) return "Unknown size";
  const size = bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return videoOnly ? `${size} (video only)` : size;
}
const platformFrom = (url) => {
  if (isTeraBoxUrl(url)) return "TeraBox";
  if (isDiskwalaUrl(url)) return "Diskwala";
  const host = new URL(url).hostname.replace(/^www\./, "");
  const map = { "youtube.com": "YouTube", "youtu.be": "YouTube", "instagram.com": "Instagram", "x.com": "X", "twitter.com": "X", "facebook.com": "Facebook", "fb.watch": "Facebook", "tiktok.com": "TikTok", "vimeo.com": "Vimeo" };
  return Object.entries(map).find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1] || host;
};

const pruneStreams = () => {
  const now = Date.now();
  for (const [token, entry] of streams) {
    if (entry.expiresAt <= now) streams.delete(token);
  }
};
const registerDirectStream = ({ url, headers = {}, ext = "mp4", title = "video.mp4" }) => {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
  pruneStreams();
  const token = nanoid(14);
  streams.set(token, {
    url,
    headers,
    ext,
    title,
    expiresAt: Date.now() + STREAM_TTL_MS
  });
  return token;
};
const registerStream = (format) => {
  if (format.acodec === "none") return null;
  const token = registerDirectStream({
    url: format.url,
    headers: format.http_headers || {},
    ext: format.ext || "mp4"
  });
  return token ? `/api/stream/${token}` : null;
};
export function getStreamTarget(token) {
  pruneStreams();
  return streams.get(token) || null;
}

export async function inspectVideo(input) {
  const url = safeUrl(input);
  if (isTeraBoxUrl(url) || isDiskwalaUrl(url)) {
    const resolved = isTeraBoxUrl(url) ? await resolveTeraBox(url) : await resolveDiskwala(url);
    const primary = resolved[0];
    const cli = usesTeraBoxCli(url) && resolved.some(item => !item.downloadUrl && item.fileId);
    const formats = resolved.map((item, idx) => {
      const token = registerDirectStream({
        url: item.downloadUrl,
        headers: item.headers,
        ext: item.ext,
        title: item.title
      });
      const requestable = !token && Boolean(item.fileId);
      return {
        id: token ? `direct:${token}` : requestable ? `terabox:${item.fileId}` : `unavailable:${idx}`,
        requestable,
        desktopRecommended: requestable && item.sizeBytes >= 50 * 1024 * 1024,
        available: Boolean(token),
        thumbnail: item.thumbnail,
        label: resolved.length > 1 ? `Video ${idx + 1}` : "Original",
        height: 0,
        extension: item.ext || "mp4",
        size: readableBytes(item.sizeBytes, false),
        hasAudio: true,
        streamUrl: token ? `/api/stream/${token}` : null,
        note: resolved.length > 1 ? item.title : token ? "Direct video + audio" : item.title
      };
    });
    return {
      sourceUrl: url,
      isFolder: resolved.length > 1,
      cliSignedIn: cli ? await cliSignedIn() : undefined,
      platform: primary.platform,
      title: primary.title,
      thumbnail: primary.thumbnail,
      duration: null,
      uploader: primary.platform,
      formats,
      legalNotice: "Only download videos you own or have permission to save. Respect platform terms and copyright."
    };
  }
  let info;
  try {
    info = await runJson(["--no-playlist", "--dump-single-json", "--no-warnings", ...baseYtdlpArgs(url), url]);
  } catch (error) {
    const canRetryWithoutCookies = cookiesFile && platformFrom(url) === "Instagram" &&
      /http error 400|bad request|video info extraction failed/i.test(error.message || "");
    if (canRetryWithoutCookies) {
      try {
        info = await runJson(["--no-playlist", "--dump-single-json", "--no-warnings", ...baseYtdlpArgs(url, { useCookies: false }), url]);
      } catch (retryError) {
        const message = platformError(retryError.message, url);
        if (message) throw Object.assign(new Error(message), { status: 422 });
        throw retryError;
      }
    } else {
      const message = platformError(error.message, url);
      if (message) throw Object.assign(new Error(message), { status: 422 });
      throw error;
    }
  }
  // Direct video files often have no resolution metadata until playback.
  const videos = (info?.formats || []).filter(f => f.vcodec !== "none" && f.format_id);
  const sized = videos.filter(f => f.height);
  const formats = (sized.length ? sized : videos.filter(f =>
    /^https?:\/\//i.test(f.url) && /^(mp4|webm|mkv|mov|m4v|avi|flv)$/i.test(f.ext)))
    // The first source for a resolution can be a low-frame-rate preview stream.
    .sort((a, b) => b.height - a.height ||
      (b.fps || 0) - (a.fps || 0) ||
      Number(a.acodec === "none") - Number(b.acodec === "none") ||
      Number(!!b.filesize) - Number(!!a.filesize))
    .map((f) => ({
      id: f.format_id,
      label: f.height ? `${f.height}p${f.fps && f.fps > 30 ? ` · ${f.fps}fps` : ""}` : "Original",
      height: f.height || 0,
      extension: f.ext || "mp4",
      size: readableBytes(f.filesize || f.filesize_approx, f.acodec === "none"),
      hasAudio: f.acodec !== "none",
      streamUrl: null,
      _raw: f,
      note: f.format_note || (f.acodec === "none" ? "Video — audio will be merged" : "Video + audio")
    }))
    .filter((item, index, all) => all.findIndex((other) => other.label === item.label && other.extension === item.extension) === index)
    .map(({ _raw, ...item }) => ({ ...item, streamUrl: registerStream(_raw) }));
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
  const fileId = isTeraBoxUrl(url) && typeof formatId === "string" && /^terabox:(\d+)$/.exec(formatId)?.[1];
  let target;
  if (fileId) {
    const [file] = await resolveTeraBox(url, fileId);
    if (!file.downloadUrl && usesTeraBoxCli(url) && !(await cliSignedIn())) {
      throw Object.assign(new Error("Sign in to the TeraBox CLI on this PC, then click Download again."), { status: 401 });
    }
    target = usesTeraBoxCli(url) && !file.downloadUrl
      ? { cli: true, title: file.title, sizeBytes: file.sizeBytes }
      : { url: safeUrl(file.downloadUrl), headers: file.headers, title: file.title, ext: file.ext };
  } else if (typeof formatId === "string" && formatId.startsWith("direct:")) {
    target = getStreamTarget(formatId.slice("direct:".length));
    if (!target) {
      throw Object.assign(new Error("That direct link expired. Check the video link again."), { status: 404 });
    }
  }
  if (target) {
    const id = nanoid(10);
    const staging = await mkdtemp(join(downloadsDir, ".work-"));
    const cleanName = safeFileName(target.title || `video.${target.ext || "mp4"}`);
    const fileName = `${id}__${cleanName}`;
    const job = { id, url, formatId, status: "downloading", progress: 0, createdAt: new Date().toISOString(), fileName: null, downloadName: cleanName, downloadUrl: null, error: null };
    jobs.set(id, job);
    (async () => {
      try {
        const outputPath = join(staging, fileName);
        if (target.cli) {
          job.progress = null;
          await downloadTeraBoxFile({ url, fileId, staging, outputPath, sizeBytes: target.sizeBytes });
        } else {
          await downloadDirectUrl({
            target, outputPath,
            onProgress: (pct) => { job.progress = pct; }
          });
        }
        await rename(join(staging, fileName), join(downloadsDir, fileName));
        job.status = "complete";
        job.progress = 100;
        job.fileName = fileName;
        job.downloadName = cleanName;
        job.downloadUrl = `/api/downloads/${id}/file`;
      } catch (error) {
        job.status = "failed";
        job.error = error?.message || "Direct download failed.";
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
      }
    })();
    return job;
  }
  if (isTeraBoxUrl(url) || isDiskwalaUrl(url) || typeof formatId !== "string" || !formatId || /[\s,/+\[\]()\0]/.test(formatId)) {
    throw Object.assign(new Error("Select an available video quality."), { status: 400 });
  }
  const id = nanoid(10);
  const staging = await mkdtemp(join(downloadsDir, ".work-"));
  const job = { id, url, formatId, status: "downloading", progress: 0, createdAt: new Date().toISOString(), fileName: null, downloadName: null, downloadUrl: null, error: null };
  jobs.set(id, job);
  const prefix = `${id}__`;
  const output = join(staging, `${prefix}%(title).80B [%(id)s].%(ext)s`);
  const args = ["--no-playlist", ...baseYtdlpArgs(url), "-f", `${formatId}+bestaudio/${formatId}`,
    "--merge-output-format", "mp4", "--newline", "--progress", "--no-simulate",
    "--print", "after_move:final:%(filepath)s", "-o", output, url];
  const child = spawn(ytdlp, args, { windowsHide: true });
  let stderr = "";
  let name;
  createInterface({ input: child.stdout }).on("line", line => {
    if (line.startsWith("final:")) name = basename(line.slice(6));
    const match = line.match(/^\[download\]\s+(\d+(?:\.\d+)?)%/);
    if (match) job.progress = Math.min(99, Number(match[1]));
  });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-4096); });
  child.on("error", error => { job.status = "failed"; job.error = startupError(error).message; });
  child.on("close", async (code) => {
    try {
      if (job.status === "failed") return;
      if (code !== 0) throw new Error(platformError(stderr, url) || stderr.trim() || `Download stopped (${code}).`);
      if (!name?.startsWith(prefix)) throw new Error("Download finished, but the output file was not found.");
      // Publish only the post-processed file, never a temporary audio or video stream.
      await rename(join(staging, name), join(downloadsDir, name));
      job.status = "complete";
      job.progress = 100;
      job.fileName = name;
      job.downloadName = displayFileName(name);
      job.downloadUrl = `/api/downloads/${id}/file`;
    } catch (error) {
      job.status = "failed";
      job.error = error?.message || "Could not read completed download.";
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(console.error);
    }
  });
  return job;
}

export function listJobs() { return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
