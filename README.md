# ClipHarbor

A polished, self-hosted downloader for videos you own or are permitted to save. It discovers available source qualities, lets you choose one, and saves finished files to a local library.

> **Use responsibly.** Only download content you own, have explicit permission to download, or which is available under a license that allows it. You are responsible for complying with copyright law and each platform’s terms of use. ClipHarbor does not bypass DRM, paywalls, or access restrictions.

## Features

- Paste public video links from supported sites such as YouTube, Instagram, X, Facebook, TikTok, Vimeo, and more supported by `yt-dlp`
- Inspect the title, creator, thumbnail, and every available video quality before saving
- Automatically merges a compatible audio stream when a selected format is video-only
- Live download progress; completed jobs offer a **Save to device** browser download for the visitor
- The server keeps a temporary/local copy in `server/downloads` so the visitor can download it
- A ready-to-run Docker setup includes `yt-dlp` and FFmpeg

## Fastest start: Docker

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/), then from this folder run:

```powershell
docker compose up --build
```

Open [http://localhost:8787](http://localhost:8787). Your finished files persist in `server/downloads`.

## Local development

### 1. Install prerequisites

- Node.js 22+
- [yt-dlp](https://github.com/yt-dlp/yt-dlp#installation) available as `yt-dlp` on your PATH
- [FFmpeg](https://ffmpeg.org/download.html) on your PATH (recommended; needed to merge separate video and audio streams)

On Windows, a convenient installation is:

```powershell
winget install yt-dlp.yt-dlp
winget install Gyan.FFmpeg
```

### 2. Install and run

```powershell
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The Vite app proxies API requests to the Express service at port 8787.

To use a specific downloader, copy `server/.env.example` to `server/.env`, set `YTDLP_BINARY` to the executable path and restart the server.
If FFmpeg is outside your PATH, set `FFMPEG_LOCATION` in the same file. Relative paths start in `server/` when running via npm.

### TeraBox shared folders on a local PC

ClipHarbor can use the [TeraBox CLI](https://github.com/terabox-storage/skills/blob/main/terabox-storage/reference/terabox-commands.md) for a specific share when the web API lists videos without download links. Use a trusted CLI installation with the `share-download --fsid` command. Set `TERABOX_CLI` to its executable and `TERABOX_CLI_SHARE_URL` to the exact share URL in `server/.env`. This mode limits the server to localhost.

Run `npm.cmd run terabox:login` in the project folder and complete the TeraBox sign-in. Keep authorization codes private. Restart the server after changing its configuration, paste the configured link, and select a video. Downloads depend on TeraBox account permissions. A browser cookie does not sign the CLI in.

### Optional TeraBox resolver

Set `TERABOX_API_URL` only for a trusted service. ClipHarbor sends it a GET request with the share URL in the `url` query parameter. This takes precedence over local TeraBox resolution. The service receives the share URL without your TeraBox cookies.

The response can contain a `list` or `files` array, either at the top level or inside `target_url_response.body`. Each video can have a `server_filename`, `size`, and `direct_link` or a `stream_url` pointing to a video file. ClipHarbor skips playlist URLs. This supports the metadata format of [TeraBox-Video-Downloader](https://github.com/rishi058/TeraBox-Video-Downloader/blob/main/teraboxDL/terabox_dl.py). Its separate POST proxy requires an adapter for ClipHarbor's GET interface.

### YouTube and Instagram

Use a recent build of yt-dlp with its default dependencies. The public video and reel checks passed with version `2026.12.12`. If a public Instagram reel unexpectedly asks for a login, check the configured binary's version before changing account settings. Some posts require sign-in or are unavailable in your region.

ClipHarbor lets yt-dlp choose YouTube player clients. Leave `YTDLP_YOUTUBE_CLIENTS` unset unless you need an explicit override. Keep FFmpeg on your PATH to merge separate streams. Sizes marked “video only” exclude the audio track.

## Production without Docker

```powershell
npm install
npm run build
npm start
```

The Express service serves the compiled interface at [http://localhost:8787](http://localhost:8787).

## Free deployment: Render

This repository includes a [`render.yaml`](render.yaml) Blueprint and Dockerfile for Render. Commit and push the project to a GitHub repository, then create a **New + → Blueprint** in Render and select the repository. Render detects the Blueprint, builds the Docker image, and gives the app an HTTPS `onrender.com` URL.

The Blueprint chooses Render's Free plan and rate-limits link checks to 8 and download requests to 3 per IP every 15 minutes. You can adjust `ANALYZE_RATE_LIMIT` and `DOWNLOAD_RATE_LIMIT` in Render's Environment settings. This prevents the app from becoming an unrestricted public relay.

Render's free service sleeps after 15 idle minutes and its filesystem is ephemeral, so the Activity library is cleared on redeploy/restart. This does not prevent an active visitor from selecting **Save to device** and downloading their completed file. It is suitable for a personal demo, not a production download service. [Render's free-service documentation](https://render.com/docs/free) explains the current limits.

If YouTube blocks Render's datacenter IP, you can optionally configure `YTDLP_PROXY` (a residential/ISP proxy URL) or `YTDLP_COOKIES_BASE64` (base64-encoded Netscape cookies) in Render's Environment settings. The Docker image also bundles `bgutil-ytdlp-pot-provider` for automatic YouTube PO token generation.

## Project layout

```
client/               React + Vite interface
server/src/           Express API and yt-dlp adapter
server/downloads/     Completed files (created at runtime)
```

## API

| Endpoint | Purpose |
| --- | --- |
| `POST /api/analyze` | Reads public metadata and available qualities for `{ "url": "..." }` |
| `POST /api/downloads` | Starts a save job for `{ "url": "...", "formatId": "..." }` |
| `GET /api/downloads` | Returns active and recent job status |
| `GET /api/library` | Lists locally saved files |

The server starts a local `yt-dlp` process with an argument array (not a shell command), validates input as an `http`/`https` URL, and does not store login credentials. Private, restricted, or DRM-protected material will not be downloaded.
