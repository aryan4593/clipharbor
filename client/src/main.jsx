import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AlertCircle, ArrowDownToLine, Check, CircleHelp, Clipboard, Download,
  Film, FolderOpen, Link, LoaderCircle, LockKeyhole, Play, RefreshCw, Search, ShieldCheck, X,
} from "lucide-react";
import marks from "./assets/platforms.svg";
import "./styles.css";

const platforms = ["YouTube", "Instagram", "TikTok", "X", "Facebook", "Vimeo"];
const api = async (path, options) => {
  const response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  const text = await response.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = null; }
  }
  if (!response.ok) {
    if (body?.error) throw Object.assign(new Error(body.error), { code: body.code });
    if ([502, 503, 504].includes(response.status)) {
      throw new Error("The server is waking up or timed out. Please wait a few seconds and try again.");
    }
    throw new Error(`Request failed (${response.status}).`);
  }
  if (!body) throw new Error("Received an unexpected empty response from the server.");
  return body;
};

function duration(seconds) {
  if (!seconds) return "Video";
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function App() {
  const [url, setUrlValue] = useState("");
  const [video, setVideo] = useState(null);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [shareUrl, setShareUrl] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [library, setLibrary] = useState(null);
  const [toast, setToast] = useState("");
  const [starting, setStarting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [libraryError, setLibraryError] = useState("");
  const [slowNotice, setSlowNotice] = useState(false);
  const [streamingFormat, setStreamingFormat] = useState(null);
  const [streamError, setStreamError] = useState("");

  const activeJobs = useMemo(() => jobs.filter((job) => ["queued", "downloading"].includes(job.status)), [jobs]);
  async function refresh(event) {
    if (event) setRefreshing(true);
    try {
      const [jobData, fileData] = await Promise.all([api("/api/downloads"), api("/api/library")]);
      setJobs(jobData.jobs); setLibrary(fileData.files);
      setLibraryError("");
    } catch {
      setLibraryError("Couldn’t update downloads. Check the server and refresh.");
    } finally {
      if (event) setRefreshing(false);
    }
  }
  useEffect(() => {
    refresh();
    const intervalMs = activeJobs.length > 0 ? 1800 : 15000;
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, intervalMs);
    return () => clearInterval(timer);
  }, [activeJobs.length]);
  useEffect(() => {
    if (!loading) { setSlowNotice(false); return; }
    const timer = setTimeout(() => setSlowNotice(true), 4000);
    return () => clearTimeout(timer);
  }, [loading]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(""), 2600); return () => clearTimeout(timer); }, [toast]);

  function setUrl(value) {
    setShareUrl(null);
    setUrlValue(value);
    setVideo(null);
    setError("");
    setStreamingFormat(null);
    setStreamError("");
  }

  async function analyze(event) {
    event.preventDefault();
    setShareUrl(null);
    if (!url.trim()) {
      event.currentTarget.querySelector("input").focus();
      return setError("Paste a public video URL first.");
    }
    setError(""); setLoading(true); setVideo(null); setStreamingFormat(null); setStreamError("");
    try {
      const result = await api("/api/analyze", { method: "POST", body: JSON.stringify({ url }) });
      setVideo(result);
      setSelected((result.formats.find(f => f.available !== false) ?? result.formats[0])?.id || null);
    } catch (err) {
      setError(err.message);
      if (err.code === "TERABOX_NO_LINK" && /^https?:\/\//i.test(url)) setShareUrl(url);
    }
    finally { setLoading(false); }
  }
  async function paste() {
    try { setUrl(await navigator.clipboard.readText()); }
    catch { setToast("Clipboard unavailable. Paste the link in the URL field."); }
  }
  async function startDownload() {
    if (!video || !canDownload || starting) return;
    setStarting(true);
    setError("");
    try {
      const job = await api("/api/downloads", { method: "POST", body: JSON.stringify({ url: video.sourceUrl, formatId: selected }) });
      setJobs(current => [job, ...current.filter(item => item.id !== job.id)]);
      if (!video.isFolder) setUrl("");
      document.getElementById("library")?.scrollIntoView({ block: "start" });
    } catch (err) { setError(err.message); }
    finally { setStarting(false); }
  }
  const quality = video?.formats.find((format) => format.id === selected);
  const canDownload = quality && (quality.available !== false || quality.requestable);
  const cliDownload = quality?.requestable && video?.cliSignedIn !== undefined;
  const thumbnail = video?.isFolder ? quality?.thumbnail : video?.thumbnail;
  const streamTarget = quality?.streamUrl ? quality : video?.isFolder ? null : video?.formats.find((format) => format.streamUrl) || null;
  function toggleStream() {
    if (!streamTarget) return;
    setStreamError("");
    setStreamingFormat((current) => current?.id === streamTarget.id ? null : streamTarget);
  }

  const busy = loading || starting;
  const recent = jobs.filter((job, index) => index < 5 || activeJobs.includes(job));
  // A completed job already has a save link, so don't repeat it as a library file.
  const jobPrefixes = recent.map(job => `/api/library/${job.id}__`);
  const files = (library ?? []).filter(file =>
    !jobPrefixes.some(prefix => file.url.startsWith(prefix)) &&
    !/\.(part|ytdl)$/.test(file.name)
  ).slice(0, 6);

  return <>
    <header id="top">
      <nav className="shell" aria-label="Main">
        <a className="brand" href="#top">
          <svg viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
            <path d="M18 3v16m-7-7 7 7 7-7M3 21q7.5 8 15 4 7.5-4 15 0M3 28q7.5 8 15 4 7.5-4 15 0" fill="none" stroke="currentColor" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          ClipHarbor
        </a>
        <a href="#library"><FolderOpen size={18} aria-hidden="true" />Library</a>
        <a href="#how"><CircleHelp size={18} aria-hidden="true" />How it works</a>
      </nav>
    </header>
    <main className="shell">
      <section className="composer" aria-labelledby="new">
        <h1 id="new">New download</h1>
          <label htmlFor="url">Paste a video URL to see quality options.</label>
        <form className="url-form" onSubmit={analyze}>
          <div className="field">
            <Link size={20} aria-hidden="true" />
            <input id="url" type="url" inputMode="url" autoCapitalize="none" autoComplete="off"
              autoCorrect="off" spellCheck={false} value={url} onChange={(event) => setUrl(event.target.value)}
              placeholder="https://" aria-label="Video URL" aria-required="true" readOnly={busy}
              aria-describedby={error && !video ? "error" : undefined} aria-invalid={!!error && !video} />
            <button type="button" className="paste" onClick={paste} disabled={busy}>
              <Clipboard size={16} aria-hidden="true" />Paste
            </button>
          </div>
          <button className={video ? "secondary" : "primary"} disabled={busy} aria-busy={loading}>
            {loading ? <LoaderCircle className="spin" size={18} aria-hidden="true" /> : <Search size={18} aria-hidden="true" />}
            {loading ? "Checking…" : "Find video"}
          </button>
        </form>
        {slowNotice && <p className="notice" role="status">The server is starting up and checking the link. This can take up to 30 seconds on your first visit.</p>}
        {error && !video && <p className="error" id="error" role="alert"><AlertCircle size={18} aria-hidden="true" />{error}</p>}
        {shareUrl && <p className="notice"><a href={shareUrl} target="_blank" rel="noopener noreferrer">Open share in TeraBox ↗</a></p>}
        <div className="platforms" role="group" aria-label="Supported platforms">
          {platforms.map(platform => <span key={platform}>
            <svg width="16" height="16" fill="currentColor" aria-hidden="true">
              <use href={`${marks}#${platform.toLowerCase()}`} />
            </svg>
            {platform === "X" ? <span className="sr-only">X</span> : platform}
          </span>)}
          <span>TeraBox</span>
          <span>and more</span>
        </div>
        <p className="consent"><ShieldCheck size={16} aria-hidden="true" />Only download content you own or have permission to save. Please respect copyright and each platform’s terms.</p>
      </section>

      {video && <section className="result" aria-label="Video details">
        <div className="preview">
          {thumbnail ? <img src={thumbnail} alt="" /> : <Film size={32} aria-hidden="true" />}
          <span>{duration(video.duration)}</span>
        </div>
        <div className="info">
          <h2>{video.isFolder ? quality?.note : video.title}</h2>
          <p>{video.isFolder ? `${video.formats.length} videos in this ${video.platform} share` : `${video.uploader} on ${video.platform}`}</p>
        </div>
        <fieldset disabled={starting}>
          <legend>{video.isFolder ? "Choose a video" : video.platform === "TeraBox" ? "Video file" : "Choose a quality"}</legend>
          {!video.isFolder && video.platform !== "TeraBox" && <p>Formats shown are for the source video. ClipHarbor merges separate video and audio tracks into MP4.</p>}
          <div className="qualities">
            {video.formats.map(format => <button type="button" className="quality" key={format.id}
              aria-pressed={selected === format.id} onClick={() => {
                setSelected(format.id);
                setError("");
                if (video.isFolder && !format.streamUrl) {
                  setStreamingFormat(null);
                  setStreamError("");
                } else if (streamingFormat && format.streamUrl && streamingFormat.id !== format.id) {
                  setStreamError("");
                  setStreamingFormat(format);
                }
              }}>
              <strong>{format.label} {format.extension.toUpperCase()}</strong>
              {selected === format.id && <Check size={18} aria-hidden="true" />}
              <span>{format.note}</span>
              <span>{format.size}</span>
              {format.available === false && <span>{format.requestable ? (video.cliSignedIn !== undefined ? "TeraBox CLI" : "Requires a link from TeraBox") : "Direct download unavailable"}</span>}
            </button>)}
          </div>
        </fieldset>
        {quality?.requestable && <div className="transfer-help">
          {cliDownload && !video.cliSignedIn && <p>Sign in once from PowerShell in the project folder. Run <code>npm.cmd run terabox:login</code>, complete sign-in in your browser, then click Download.</p>}
          {quality.desktopRecommended && <p>For this file size, you can also use <a className="file-link" href="https://www.terabox.com/terabox-cloud-storage-for-pc-free-download" target="_blank" rel="noopener noreferrer">TeraBox for PC</a>. Open the share, select the file above and choose Download.</p>}
        </div>}
        <div className="save-panel">
          <span>Selected <strong>{quality?.label} {quality?.extension.toUpperCase()}</strong> {quality?.size}</span>
          <div className="save-actions">
            {quality?.available === false && <a className="file-link" href={video.sourceUrl} target="_blank" rel="noopener noreferrer">Open share in {video.platform} ↗</a>}
            {streamTarget && <button type="button" className="secondary" onClick={toggleStream}>
              {streamingFormat ? <X size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
              {streamingFormat ? "Hide player" : "Stream"}
            </button>}
            {canDownload && <button type="button" className="primary" onClick={startDownload} disabled={starting} aria-busy={starting}>
              {starting ? <LoaderCircle className="spin" size={18} aria-hidden="true" /> : <Download size={18} aria-hidden="true" />}
              {starting ? (quality.requestable && !cliDownload ? "Requesting link…" : "Starting…") : video.isFolder ? `Download ${quality.label}` : "Download"}
            </button>}
          </div>
        </div>
        {streamingFormat && <div className="stream-player">
          <video key={streamingFormat.streamUrl} src={streamingFormat.streamUrl} controls playsInline preload="metadata"
            poster={thumbnail || undefined}
            onError={() => setStreamError("Couldn’t play this stream in your browser. Try downloading the file instead.")} />
          <p className="stream-note">
            Streaming {streamingFormat.label} {streamingFormat.extension.toUpperCase()} directly without saving to the server.
            {quality?.id !== streamingFormat.id && ` (${quality?.label} is video-only — use Download to merge audio.)`}
          </p>
          {streamError && <p className="error" role="alert"><AlertCircle size={18} aria-hidden="true" />{streamError}</p>}
        </div>}
        {error && <p className="error" role="alert"><AlertCircle size={18} aria-hidden="true" />{error}</p>}
      </section>}

      <section className="jobs" id="library" aria-labelledby="downloads">
        <div className="section-heading">
          <h2 id="downloads">Your downloads</h2>
          <button type="button" className="refresh" onClick={refresh} disabled={refreshing} aria-busy={refreshing}>
            <RefreshCw className={refreshing ? "spin" : ""} size={16} aria-hidden="true" />Refresh
          </button>
        </div>
        {libraryError && <p className="error" role="alert"><AlertCircle size={18} aria-hidden="true" />{libraryError}</p>}
        {library === null && !libraryError && <div className="empty" role="status">
          <LoaderCircle className="spin" size={24} aria-hidden="true" />
          <p>Loading downloads…</p>
        </div>}
        {library !== null && !recent.length && !files.length && !libraryError && <div className="empty">
          <svg className="tray" viewBox="0 0 88 72" width="88" height="72" aria-hidden="true" strokeWidth="1.6" strokeLinejoin="round">
            <path d="M7 43l9-20q1-3 5-3h46q4 0 5 3l9 20v16H7Z" />
            <rect x="19" y="8" width="44" height="35" rx="5" transform="rotate(-10 41 25)" />
            <rect x="24" y="13" width="45" height="34" rx="5" transform="rotate(7 46 30)" />
            <path className="triangle" d="m43 23 10 7-11 5z" />
            <path d="M7 43h22c5 0 4 9 11 9h8c7 0 6-9 11-9h22v16q0 6-6 6H13q-6 0-6-6Z" />
          </svg>
          <h3>No downloads yet</h3>
          <p>Track progress and save finished videos here.</p>
        </div>}
        {recent.map(job => <article className="job" key={job.id}>
          <ArrowDownToLine size={20} aria-hidden="true" />
          <div className="job-info">
            <strong>{job.downloadName || (job.status === "failed" ? "Couldn’t download" : "Preparing your download")}</strong>
            {job.status === "failed" ? <span className="error">{job.error}</span> :
              job.status === "complete" ? <span>Ready to save</span> :
                <progress value={job.progress ?? undefined} max="100" aria-label="Download progress" />}
          </div>
          {job.downloadUrl ? <a className="file-link" href={job.downloadUrl} download={job.downloadName || true}>
            <Download size={16} aria-hidden="true" />Save to device
          </a> : job.status !== "failed" && <span className="status">{job.status === "queued" ? "Queued" : job.progress == null ? "Downloading" : `${job.progress}%`}</span>}
        </article>)}
        {files.map(file => <a className="library-file" href={file.url} download={file.name} key={file.url}>
          <Film size={20} aria-hidden="true" /><span>{file.name}</span><Download size={18} aria-hidden="true" />
        </a>)}
      </section>

      <section className="how" id="how">
        <h2>How it works</h2>
        <ol>
          <li>Paste a supported public link</li>
          <li>Choose your video quality</li>
          <li>Save a permitted copy locally</li>
        </ol>
      </section>
    </main>
    <footer className="shell">
      <span>© 2025 ClipHarbor</span>
      <span><LockKeyhole size={14} aria-hidden="true" />Private by design</span>
      <span>Browser delivery, temporary server processing</span>
    </footer>
    {toast && <div className="toast" role="status">{toast}</div>}
  </>;
}
export default App;

createRoot(document.getElementById("root")).render(<App />);
