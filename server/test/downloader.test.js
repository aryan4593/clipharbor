import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createDownload, getStreamTarget, inspectVideo } from "../src/services/downloader.js";
import { extractTeraBoxShortKey, isDiskwalaUrl, isTeraBoxUrl } from "../src/services/resolvers.js";

const url = "https://example.org/video";

function mockDownloader(t) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const spawn = t.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  return child;
}

test("direct video without resolution is available as Original, excluding audio-only streams", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo(url);
  child.stdout.end(JSON.stringify({ formats: [
    { format_id: "audio", ext: "mp4", vcodec: "none", url: url + "/audio.mp4" },
    { format_id: "mp4", ext: "mp4", url: url + "/sample.mp4" }
  ] }));
  child.emit("close", 0);
  const { formats } = await result;
  assert.deepEqual(formats.map(f => [f.id, f.label]), [["mp4", "Original"]]);
  assert.equal(getStreamTarget(formats[0].streamUrl.split("/").pop()).url, url + "/sample.mp4");
});

test("an unknown file size is not a zero-byte download", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo(url);
  child.stdout.end(JSON.stringify({ formats: [{ format_id: "18", height: 360 }] }));
  child.emit("close", 0);
  assert.equal((await result).formats[0].size, "Unknown size");
});

test("YouTube uses yt-dlp's current player defaults unless explicitly configured", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo("https://www.youtube.com/watch?v=YE7VzlLtp-4");
  child.stdout.end(JSON.stringify({ formats: [{ format_id: "160", height: 144 }] }));
  child.emit("close", 0);
  assert.equal((await result).platform, "YouTube");
  const args = childProcess.spawn.mock.calls[0].arguments[1];
  assert.ok(args.includes("--js-runtimes"));
  const clients = process.env.YTDLP_YOUTUBE_CLIENTS;
  assert.equal(args.find(arg => arg.startsWith("youtube:player_client=")),
    clients ? `youtube:player_client=${clients}` : undefined);
});

test("Instagram access errors explain what to do without leaking CLI instructions", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo("https://www.instagram.com/reel/Chunk8-jurw/");
  child.stderr.end("ERROR: [Instagram] Requested content is not available, rate-limit reached or login required. Use --cookies-from-browser");
  child.emit("close", 1);
  await assert.rejects(result, error => {
    assert.equal(error.status, 422);
    assert.match(error.message, /Instagram.*public/i);
    assert.doesNotMatch(error.message, /--cookies/);
    return true;
  });
});

test("Instagram restricted-region errors return a clean message without CLI instructions", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo("https://www.instagram.com/reel/DeCO0yOkeY0/");
  child.stderr.end("ERROR: [Instagram] DeCO0yOkeY0: Restricted Video: This video is not available in your country.. Use --cookies-from-browser or --cookies for the authentication.");
  child.emit("close", 1);
  await assert.rejects(result, error => {
    assert.equal(error.status, 422);
    assert.match(error.message, /Instagram restricted this video/i);
    assert.doesNotMatch(error.message, /--cookies/);
    return true;
  });
});

test("Instagram URLs strip tracking query params and HTTP 400 returns a clean error", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo("https://www.instagram.com/reel/Dd7C3U5smsS/?igsh=abc123&utm_source=ig_web");
  child.stderr.end("ERROR: [Instagram] Dd7C3U5smsS: Video info extraction failed: HTTP Error 400: Bad Request");
  child.emit("close", 1);
  const args = childProcess.spawn.mock.calls[0].arguments[1];
  assert.equal(args[args.length - 1], "https://www.instagram.com/reel/Dd7C3U5smsS/");
  await assert.rejects(result, error => {
    assert.equal(error.status, 422);
    assert.match(error.message, /HTTP 400/i);
    return true;
  });
});

test("same-resolution choices keep full frame rate and prefer embedded audio", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo("https://youtu.be/YE7VzlLtp-4");
  child.stdout.end(JSON.stringify({ formats: [
    { format_id: "602", height: 144, fps: 12, ext: "mp4", acodec: "none" },
    { format_id: "160", height: 144, fps: 24, ext: "mp4", acodec: "none", filesize: 3753637 },
    { format_id: "134", height: 360, fps: 24, ext: "mp4", acodec: "none" },
    { format_id: "18", height: 360, fps: 24, ext: "mp4", acodec: "mp4a" },
    { format_id: "243", height: 360, fps: 24, ext: "webm", acodec: "none" }
  ] }));
  child.emit("close", 0);
  const { formats } = await result;
  assert.deepEqual(formats.map(f => f.id), ["18", "243", "160"]);
  assert.match(formats[2].size, /video only/i);
});

test("malformed downloader output rejects the request without crashing the server", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo(url);
  child.stdout.end("not JSON");
  child.emit("close", 0);
  await assert.rejects(result, /metadata/i);
});

test("the requested format is kept without separate audio and only the final file is published", async t => {
  const child = mockDownloader(t);
  const downloadsDir = await mkdtemp(join(tmpdir(), "clipharbor-test-"));
  t.after(() => rm(downloadsDir, { recursive: true, force: true }));
  const job = await createDownload({ url, formatId: "18", downloadsDir });
  const args = childProcess.spawn.mock.calls[0].arguments[1];
  assert.equal(args[args.indexOf("-f") + 1], "18+bestaudio/18");
  const staging = dirname(args[args.indexOf("-o") + 1]);
  const name = job.id + "__video.mp4";
  await writeFile(join(staging, job.id + "__audio.part"), "unfinished");
  await writeFile(join(staging, name), "complete");
  assert.ok(!(await readdir(downloadsDir)).includes(name));
  child.stdout.write("[down");
  child.stdout.write("load] 42.5%\n");
  assert.equal(job.progress, 42.5);
  child.stdout.end("final:" + join(staging, name) + "\n");
  child.emit("close", 0);
  for (let i = 0; i < 100 && (await readdir(downloadsDir)).some(file => file.startsWith(".work-")); i++) await wait(10);
  assert.equal(job.status, "complete", job.error);
  assert.equal(job.downloadName, "video.mp4");
  assert.deepEqual(await readdir(downloadsDir), [name]);
});

test("a missing downloader reports the startup error even after close", async t => {
  const child = mockDownloader(t);
  const job = await createDownload({ url, formatId: "18", downloadsDir: tmpdir() });
  child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
  child.emit("close", -2);
  assert.equal(job.status, "failed");
  assert.match(job.error, /not installed/i);
});

test("combined formats expose a tokenized stream target while video-only formats do not", async t => {
  const child = mockDownloader(t);
  const result = inspectVideo(url);
  child.stdout.end(JSON.stringify({ formats: [
    { format_id: "137", height: 1080, ext: "mp4", acodec: "none", url: "https://cdn.example.org/video-only.mp4" },
    { format_id: "18", height: 360, ext: "mp4", acodec: "mp4a", url: "https://cdn.example.org/combined.mp4", http_headers: { "User-Agent": "ClipHarborTest" } }
  ] }));
  child.emit("close", 0);
  const { formats } = await result;
  assert.equal(formats[0].streamUrl, null);
  assert.match(formats[1].streamUrl, /^\/api\/stream\/[A-Za-z0-9_-]{14}$/);
  const token = formats[1].streamUrl.split("/").pop();
  const target = getStreamTarget(token);
  assert.equal(target.url, "https://cdn.example.org/combined.mp4");
  assert.equal(target.headers["User-Agent"], "ClipHarborTest");
});

test("cloud share URL detection and key extraction work for supported mirrors", () => {
  assert.equal(isTeraBoxUrl("https://www.terabox.com/s/1AbCdEfGhIjK"), true);
  assert.equal(isTeraBoxUrl("https://1024tera.com/sharing/link?surl=XyZ123"), true);
  assert.equal(isTeraBoxUrl("https://teraboxapp.com/s/1TestKey"), true);
  assert.equal(isTeraBoxUrl("https://example.org/video"), false);
  assert.equal(isDiskwalaUrl("https://www.diskwala.com/app/abc123"), true);
  assert.equal(extractTeraBoxShortKey("https://teraboxapp.com/s/1RCBLl4RBXh446ZKoHgHZJt_Q"), "1RCBLl4RBXh446ZKoHgHZJt_Q");
  assert.equal(extractTeraBoxShortKey("https://1024tera.com/sharing/link?surl=XyZ123_abc"), "XyZ123_abc");
});
