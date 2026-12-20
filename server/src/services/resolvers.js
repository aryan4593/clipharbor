import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const TERABOX_DOMAINS = [
  "terabox.com",
  "teraboxapp.com",
  "teraboxlink.com",
  "teraboxurl.com",
  "terasharelink.com",
  "terafileshare.com",
  "1024tera.com",
  "1024terabox.com",
  "mirrobox.com",
  "nephobox.com",
  "4funbox.com",
  "momerybox.com",
  "tibibox.com",
  "freeterabox.com"
];

const DISKWALA_DOMAINS = ["diskwala.com"];

const DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const matchesDomain = (url, domains) => {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
};

export const isTeraBoxUrl = (url) => matchesDomain(url, TERABOX_DOMAINS);
export const isDiskwalaUrl = (url) => matchesDomain(url, DISKWALA_DOMAINS);

export function extractTeraBoxShortKey(rawUrl) {
  const parsed = new URL(rawUrl);
  const pathMatch = parsed.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
  if (pathMatch) return pathMatch[1];
  return parsed.searchParams.get("surl") || null;
}

const extensionFromName = (name = "") => {
  const match = name.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1] : "mp4";
};

const safeFileName = (name = "video.mp4") =>
  name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "video.mp4";

const isVideoEntry = (file) => {
  if (!file || file.isdir === 1 || file.isdir === "1") return false;
  const name = (file.server_filename || "").toLowerCase();
  return /\.(mp4|mkv|webm|mov|avi|m4v|ts|flv)$/i.test(name) || Boolean(file.thumbs);
};

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { response, data, text };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeCustomFile(file, fallbackPlatform, headers = {}) {
  const title = file.server_filename || file.filename || file.title || "Untitled video";
  const downloadUrl = file.dlink || file.downloadLink || file.download_url || file.url || null;
  const sizeBytes = Number(file.size || file.size_bytes || 0);
  const ext = extensionFromName(title);
  const thumb = file.thumbs?.url3 || file.thumbs?.url2 || file.thumbs?.url1 || file.thumbs?.icon || file.thumbnail || null;
  return {
    title,
    ext,
    sizeBytes: Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0,
    thumbnail: thumb,
    downloadUrl,
    headers,
    platform: fallbackPlatform
  };
}

export async function resolveTeraBox(rawUrl) {
  const customApi = process.env.TERABOX_API_URL;
  if (customApi) {
    const endpoint = new URL(customApi);
    endpoint.searchParams.set("url", rawUrl);
    const { response, data } = await fetchJsonWithTimeout(endpoint.href, {
      headers: { Accept: "application/json", "User-Agent": DEFAULT_UA }
    });
    if (!response.ok || !data) {
      throw Object.assign(new Error("The configured TeraBox resolver did not return a valid response."), { status: 502 });
    }
    const list = Array.isArray(data.files) ? data.files : Array.isArray(data.list) ? data.list : [data];
    const videos = list.map((item) => normalizeCustomFile(item, "TeraBox")).filter((item) => item.downloadUrl);
    if (!videos.length) {
      throw Object.assign(new Error("No playable video link was returned for this TeraBox URL."), { status: 422 });
    }
    return videos;
  }

  let finalUrl = rawUrl;
  const headController = new AbortController();
  const headTimer = setTimeout(() => headController.abort(), 12000);
  try {
    const initial = await fetch(rawUrl, {
      method: "GET",
      redirect: "follow",
      signal: headController.signal,
      headers: { "User-Agent": DEFAULT_UA, "Accept-Language": "en-US,en;q=0.9" }
    });
    if (initial.url) finalUrl = initial.url;
  } catch {
    // Fall back to original URL if redirect resolution fails
  } finally {
    clearTimeout(headTimer);
  }

  const parsed = new URL(finalUrl);
  const host = parsed.hostname;
  const rawKey = extractTeraBoxShortKey(finalUrl) || extractTeraBoxShortKey(rawUrl);
  if (!rawKey) {
    throw Object.assign(new Error("Could not find a share key in that TeraBox link."), { status: 400 });
  }
  const shortKey = rawKey.startsWith("1") && rawKey.length > 10 ? rawKey.slice(1) : rawKey;

  const headers = {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `https://${host}/sharing/link?surl=${shortKey}`,
    "User-Agent": DEFAULT_UA
  };
  if (process.env.TERABOX_COOKIE) {
    const rawCookie = process.env.TERABOX_COOKIE.trim();
    headers.Cookie = rawCookie.includes("=") ? rawCookie : `ndus=${rawCookie}`;
  }

  const fetchShareList = async (dirPath = null) => {
    const apiUrl = new URL(`https://${host}/share/list`);
    apiUrl.searchParams.set("app_id", "250528");
    apiUrl.searchParams.set("shorturl", shortKey);
    if (dirPath) {
      apiUrl.searchParams.set("dir", dirPath);
    } else {
      apiUrl.searchParams.set("root", "1");
    }
    const { response, data } = await fetchJsonWithTimeout(apiUrl.href, { headers });
    if (!response.ok || !data) {
      throw Object.assign(new Error("TeraBox did not return a valid file list. Check that the link is public."), { status: 422 });
    }
    if (data.errno && data.errno !== 0) {
      throw Object.assign(
        new Error("TeraBox refused access to this share link. It may require login cookies (TERABOX_COOKIE) or a compatible TERABOX_API_URL."),
        { status: 422 }
      );
    }
    return Array.isArray(data.list) ? data.list : [];
  };

  const MAX_DEPTH = 3;
  const MAX_DIRS = 12;
  const visitedDirs = new Set();
  const queue = [{ dir: null, depth: 0 }];
  const allFiles = [];

  while (queue.length > 0 && visitedDirs.size < MAX_DIRS) {
    const { dir, depth } = queue.shift();
    const key = dir || "__root__";
    if (visitedDirs.has(key)) continue;
    visitedDirs.add(key);

    const entries = await fetchShareList(dir);
    for (const entry of entries) {
      if (entry && (entry.isdir === 1 || entry.isdir === "1")) {
        if (depth < MAX_DEPTH && typeof entry.path === "string" && entry.path) {
          queue.push({ dir: entry.path, depth: depth + 1 });
        }
      } else if (entry) {
        allFiles.push(entry);
      }
    }
  }

  const candidates = allFiles.filter(isVideoEntry);
  const items = (candidates.length ? candidates : allFiles)
    .map((file) => normalizeCustomFile(file, "TeraBox", {
      Referer: `https://${host}/`,
      "User-Agent": DEFAULT_UA,
      ...(headers.Cookie ? { Cookie: headers.Cookie } : {})
    }))
    .filter((item) => item.downloadUrl);

  if (!items.length) {
    const message = allFiles.length > 0
      ? `Found ${allFiles.length} file(s) in this TeraBox share, but TeraBox omitted direct video links (dlink). Configure TERABOX_COOKIE or TERABOX_API_URL to enable downloads/streaming.`
      : "No files were found in this TeraBox share folder.";
    throw Object.assign(new Error(message), { status: 422 });
  }
  return items;
}

const decodeHtmlEntities = (str = "") =>
  str
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

export async function resolveDiskwala(rawUrl) {
  const customApi = process.env.DISKWALA_API_URL;
  if (customApi) {
    const endpoint = new URL(customApi);
    endpoint.searchParams.set("url", rawUrl);
    const headers = { Accept: "application/json", "User-Agent": DEFAULT_UA };
    if (process.env.DISKWALA_API_KEY) {
      headers.Authorization = `Bearer ${process.env.DISKWALA_API_KEY}`;
      headers["x-api-key"] = process.env.DISKWALA_API_KEY;
    }
    const { response, data } = await fetchJsonWithTimeout(endpoint.href, { headers });
    if (!response.ok || !data) {
      throw Object.assign(new Error("The configured Diskwala resolver did not return a valid response."), { status: 502 });
    }
    const list = Array.isArray(data.files) ? data.files : Array.isArray(data.data) ? data.data : [data.data || data];
    const videos = list.map((item) => normalizeCustomFile(item, "Diskwala")).filter((item) => item.downloadUrl);
    if (!videos.length) {
      throw Object.assign(new Error("No playable video link was returned for this Diskwala URL."), { status: 422 });
    }
    return videos;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  let html = "";
  try {
    const response = await fetch(rawUrl, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": DEFAULT_UA, Accept: "text/html,application/xhtml+xml" }
    });
    if (response.ok) html = await response.text();
  } catch {
    html = "";
  } finally {
    clearTimeout(timer);
  }

  if (html) {
    const ogVideo = html.match(/<meta[^>]+(?:property|name)=["']og:video(?::secure_url|:url)?["'][^>]+content=["']([^"']+)["']/i)?.[1]
      || html.match(/<video[^>]+src=["']([^"']+)["']/i)?.[1]
      || html.match(/<source[^>]+src=["']([^"']+)["']/i)?.[1];
    if (ogVideo) {
      const videoUrl = decodeHtmlEntities(ogVideo);
      if (/^https?:\/\//i.test(videoUrl)) {
        const title = decodeHtmlEntities(
          html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1]
          || html.match(/<title>([^<]+)<\/title>/i)?.[1]
          || "Diskwala video"
        );
        const thumbnail = decodeHtmlEntities(
          html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] || ""
        ) || null;
        return [{
          title,
          ext: extensionFromName(new URL(videoUrl).pathname),
          sizeBytes: 0,
          thumbnail,
          downloadUrl: videoUrl,
          headers: { "User-Agent": DEFAULT_UA, Referer: rawUrl },
          platform: "Diskwala"
        }];
      }
    }
  }

  throw Object.assign(
    new Error("Diskwala did not expose a direct public video URL. Configure DISKWALA_API_URL on the server to support Diskwala links."),
    { status: 422 }
  );
}

export async function downloadDirectUrl({ target, outputPath, onProgress, signal }) {
  const headers = {};
  for (const [key, value] of Object.entries(target.headers || {})) {
    const lower = key.toLowerCase();
    if (["user-agent", "referer", "origin", "cookie", "accept-language"].includes(lower) && typeof value === "string") {
      headers[key] = value;
    }
  }
  const response = await fetch(target.url, { headers, redirect: "follow", signal });
  if (!response.ok || !response.body) {
    throw new Error(`Direct download failed (${response.status}).`);
  }
  const total = Number(response.headers.get("content-length") || 0);
  let received = 0;
  const webStream = Readable.fromWeb(response.body);
  webStream.on("data", (chunk) => {
    received += chunk.length;
    if (total > 0 && onProgress) {
      onProgress(Math.min(99, Math.round((received / total) * 1000) / 10));
    }
  });
  await pipeline(webStream, createWriteStream(outputPath));
  return safeFileName(target.title || "video.mp4");
}

export { safeFileName };
