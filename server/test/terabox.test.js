import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { writeFile } from "node:fs/promises";
import { downloadTeraBoxFile } from "../src/services/terabox-cli.js";
import { setTimeout as wait } from "node:timers/promises";
import { downloadDirectUrl, resolveTeraBox } from "../src/services/resolvers.js";
import { inspectVideo, getStreamTarget, createDownload } from "../src/services/downloader.js";

const share = "https://www.terabox.com/s/1SampleShare";
const link = "https://cdn.example.org/sample.mp4";
const id = "987654321012345678";

function mockShare(t, download, list = []) {
  for (const key of ["TERABOX_COOKIE", "TERABOX_API_URL", "TERABOX_COOKIE_HOST", "TERABOX_CLI", "TERABOX_CLI_SHARE_URL"]) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const parsed = new URL(url);
    switch (parsed.pathname) {
      case "/s/1SampleShare": return new Response('fn("ABCDEF")', { headers: { "Set-Cookie": "visitor=test" } });
      case "/api/shorturlinfo": return Response.json({ share_id: "42", uk: 123, sign: "sample", timestamp: 1234, list });
      case "/share/list": return new Response('{"errno":"0","list":[{"server_filename":"sample.mp4","fs_id":' + id + '}]}');
      case "/share/download":
        calls.push({ parsed, ...options });
        return Response.json(download);
      default: throw new Error("Unexpected request");
    }
  });
  return calls;
}

test("TeraBox single-file request preserves IDs and accepts a top-level download URL", async t => {
  const calls = mockShare(t, { errno: "0", dlink: link });
  const [file] = await resolveTeraBox(share);
  assert.equal(calls.length, 1);
  const { parsed, body, method } = calls[0];
  assert.equal(method, "POST");
  assert.equal(parsed.searchParams.get("shareid"), "42");
  assert.equal(body.get("primaryid"), "42");
  assert.equal(body.get("fid_list"), "[" + id + "]");
  assert.equal(body.get("nozip"), "0");
  assert.equal(file.downloadUrl, link);
  assert.equal(file.headers.Cookie, undefined);
});

test("custom resolver keeps individual videos and prefers direct links without sending cookies", async t => {
  mockShare(t, {});
  process.env.TERABOX_API_URL = "https://resolver.example.org/resolve";
  process.env.TERABOX_COOKIE = "ndus=test";
  const stream = "https://cdn.example.org/two.mp4";
  globalThis.fetch.mock.mockImplementation(async (url, options) => {
    assert.equal(new URL(url).searchParams.get("url"), share);
    assert.equal(options.headers.Cookie, undefined);
    return Response.json({ target_url_response: { body: { list: [
      { isdir: 1, direct_link: link },
      { server_filename: "cover.jpg", direct_link: link },
      { server_filename: "one.mp4", direct_link: link, stream_url: stream, size: 4096 },
      { server_filename: "two.mp4", stream_url: stream, size: 8192 }
    ] } } });
  });
  const { formats } = await inspectVideo(share);
  assert.deepEqual(formats.map(f => f.note), ["one.mp4", "two.mp4"]);
  assert.deepEqual(formats.map(f => getStreamTarget(f.id.slice(7)).url), [link, stream]);
  assert.deepEqual(formats.map(f => f.size), ["4 KB", "Unknown size"]);
});

test("custom resolver supports existing direct URLs and rejects playlists as video files", async t => {
  mockShare(t, {});
  process.env.TERABOX_API_URL = "https://resolver.example.org/resolve";
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ files: [{ download_url: link }] }));
  assert.equal((await resolveTeraBox(share))[0].downloadUrl, link);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ list: [{ stream_url: link + ".m3u8?token=test" }] }));
  await assert.rejects(resolveTeraBox(share), { status: 422 });
  globalThis.fetch.mock.mockImplementation(async () => new Response("#EXTM3U", { headers: { "Content-Type": "application/vnd.apple.mpegurl" } }));
  await assert.rejects(downloadDirectUrl({ target: { url: link } }), /playlist/);
});

test("a configured account cookie stays on its HTTPS share host", async t => {
  const calls = mockShare(t, { errno: 0, dlink: "https://cdn.terabox.com/video.mp4" });
  process.env.TERABOX_COOKIE = "ndus=test";
  process.env.TERABOX_COOKIE_HOST = "www.terabox.com";
  const [file] = await resolveTeraBox(share);
  assert.match(calls[0].headers.Cookie, /ndus=test/);
  assert.equal(file.headers.Cookie, undefined);
  await resolveTeraBox(share.replace("www.terabox.com", "www.1024tera.com"));
  await resolveTeraBox(share.replace("https:", "http:"));
  for (const call of calls.slice(1)) assert.doesNotMatch(call.headers.Cookie || "", /ndus=/);
});

test("a configured CLI still lets the web session resolve the selected video first", async t => {
  const calls = mockShare(t, { errno: 0, dlink: link });
  process.env.TERABOX_CLI = "terabox";
  process.env.TERABOX_CLI_SHARE_URL = share;
  process.env.TERABOX_COOKIE = "ndus=test";
  process.env.TERABOX_COOKIE_HOST = "www.terabox.com";
  const [file] = await resolveTeraBox(share, id);
  assert.equal(file.downloadUrl, link);
  assert.match(calls[0].headers.Cookie, /ndus=test/);
  assert.equal(file.headers.Cookie, undefined);
});

test("TeraBox also matches download list entries by exact file ID", async t => {
  mockShare(t, { errno: 0, list: [{ fs_id: id, dlink: link }] });
  assert.equal((await resolveTeraBox(share))[0].downloadUrl, link);
});

test("TeraBox reuses a direct link from share metadata without another download request", async t => {
  const calls = mockShare(t, { errno: 2 }, [{ fs_id: id, dlink: link }]);
  assert.equal((await resolveTeraBox(share))[0].downloadUrl, link);
  assert.equal(calls.length, 0);
});

test("TeraBox refusal still reports the upstream error code", async t => {
  mockShare(t, { errno: 2 });
  const { formats } = await inspectVideo(share);
  assert.equal(formats[0].requestable, true);
  await assert.rejects(createDownload({ url: share, formatId: formats[0].id }),
    { status: 422, code: "TERABOX_NO_LINK", message: /TeraBox error 2/ });
});

test("local CLI mode requests only the selected file in the configured share", async t => {
  const calls = mockShare(t, { errno: 2 });
  process.env.TERABOX_CLI = "terabox";
  process.env.TERABOX_CLI_SHARE_URL = share;
  const [file] = await resolveTeraBox(share, id);
  assert.equal(file.fileId, id);
  assert.equal(calls.length, 0);
  const staging = await mkdtemp(join(tmpdir(), "clipharbor-cli-"));
  t.after(() => rm(staging, { recursive: true, force: true }));
  const outputPath = join(staging, "published.mp4");
  const options = { url: share, fileId: file.fileId, staging, outputPath, sizeBytes: 5 };
  await assert.rejects(downloadTeraBoxFile(options, async () => {
    throw Object.assign(new Error("private detail"), { stderr: "Error: download failed: HTTP 403\nprivate detail" });
  }), error => {
    assert.match(error.message, /HTTP 403/);
    assert.doesNotMatch(error.message, /private detail|sign.in/i);
    return true;
  });
  const execute = async (binary, args) => {
    assert.equal(binary, "terabox");
    assert.deepEqual(args, ["share-download", share, staging + sep, "--fsid", id, "--no-check-update", "--json"]);
    await writeFile(join(staging, "sample.mp4"), "video");
  };
  await assert.rejects(downloadTeraBoxFile({ ...options, url: share + "other" }, execute), /Invalid TeraBox selection/);
  await assert.rejects(downloadTeraBoxFile({ ...options, sizeBytes: 10 }, execute), /incomplete/);
  await downloadTeraBoxFile(options, execute);
  assert.equal(await readFile(outputPath, "utf8"), "video");
});

test("a TeraBox folder with a JPEG thumbnail and two MP4s requests only the videos", async t => {
  mockShare(t, {});
  const calls = [];
  let download = { errno: 2 };
  globalThis.fetch.mock.mockImplementation(async (url, options) => {
    const parsed = new URL(url);
    if (url === link) return new Response("selected video", { headers: { "Content-Type": "video/mp4" } });
    if (parsed.pathname.startsWith("/s/")) return new Response('fn("ABCDEF")');
    if (parsed.pathname === "/api/shorturlinfo") return Response.json({ shareid: 42, uk: 1, sign: "sample", timestamp: 1234 });
    if (parsed.pathname === "/share/list") return Response.json({ list: parsed.searchParams.has("dir") ? [
      { server_filename: "cover.jpg", category: 3, thumbs: {}, fs_id: 1 },
      { server_filename: "one.mp4", category: 1, fs_id: 2 },
      { server_filename: "two.mp4", category: 1, fs_id: 3 }
    ] : [{ isdir: "1", path: "/folder" }] });
    calls.push(options.body.get("fid_list"));
    return Response.json(download);
  });
  const folder = await inspectVideo(share);
  assert.equal(folder.isFolder, true);
  assert.deepEqual(folder.formats.map(f => f.note), ["one.mp4", "two.mp4"]);
  assert.ok(folder.formats.every(f => !f.available && !f.streamUrl));
  assert.notEqual(folder.formats[0].id, folder.formats[1].id);
  await assert.rejects(createDownload({ url: share, formatId: "terabox:1" }), { status: 404 });
  assert.deepEqual(calls, ["[2,3]"]);
  await assert.rejects(createDownload({ url: share, formatId: folder.formats[0].id }), { status: 422 });
  assert.equal(calls.at(-1), "[2]");
  download = { errno: 0, dlink: link };
  const downloadsDir = await mkdtemp(join(tmpdir(), "clipharbor-folder-"));
  t.after(() => rm(downloadsDir, { recursive: true, force: true }));
  const job = await createDownload({ url: share, formatId: folder.formats[1].id, downloadsDir });
  assert.equal(calls.at(-1), "[3]");
  for (let i = 0; i < 100 && job.status === "downloading"; i++) await wait(20);
  assert.equal(job.status, "complete", job.error);
  assert.equal(job.downloadName, "two.mp4");
  assert.equal(await readFile(join(downloadsDir, job.fileName), "utf8"), "selected video");
  download = { errno: 0, list: [{ fs_id: 3, dlink: link }] };
  const partial = await inspectVideo(share);
  assert.equal(partial.formats[0].available, false);
  assert.equal(getStreamTarget(partial.formats[1].id.slice(7)).title, "two.mp4");
});
