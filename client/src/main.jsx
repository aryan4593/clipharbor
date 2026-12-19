import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowDownToLine, Check, ChevronRight, Clipboard, Clock3, Download, ExternalLink, Film, Info, Link, LoaderCircle, LockKeyhole, Play, ShieldCheck, Sparkles, X } from "lucide-react";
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
    if (body?.error) throw new Error(body.error);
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
  const mins = Math.floor(seconds / 60);
  return `${mins}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
}

function App() {
  const [url, setUrl] = useState("");
  const [video, setVideo] = useState(null);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [jobs, setJobs] = useState([]);
  const [library, setLibrary] = useState([]);
  const [toast, setToast] = useState("");
  const [slowNotice, setSlowNotice] = useState(false);

  const activeJobs = useMemo(() => jobs.filter((job) => ["queued", "downloading"].includes(job.status)), [jobs]);
  async function refresh() {
    if (typeof document !== "undefined" && document.hidden) return;
    try {
      const [jobData, fileData] = await Promise.all([api("/api/downloads"), api("/api/library")]);
      setJobs(jobData.jobs); setLibrary(fileData.files);
    } catch { /* backend may still be starting */ }
  }
  useEffect(() => {
    refresh();
    const intervalMs = activeJobs.length > 0 ? 1800 : 15000;
    const timer = setInterval(refresh, intervalMs);
    return () => clearInterval(timer);
  }, [activeJobs.length]);
  useEffect(() => {
    if (!loading) { setSlowNotice(false); return; }
    const timer = setTimeout(() => setSlowNotice(true), 4000);
    return () => clearTimeout(timer);
  }, [loading]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(""), 2600); return () => clearTimeout(timer); }, [toast]);

  async function analyze(event) {
    event.preventDefault();
    if (!url.trim()) return setError("Paste a public video URL first.");
    setError(""); setLoading(true); setVideo(null);
    try {
      const result = await api("/api/analyze", { method: "POST", body: JSON.stringify({ url }) });
      setVideo(result); setSelected(result.formats[0]?.id || null);
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }
  async function paste() {
    try { setUrl(await navigator.clipboard.readText()); setToast("Link pasted"); }
    catch { setToast("Paste permission was not available"); }
  }
  async function startDownload() {
    if (!video || !selected) return;
    try {
      await api("/api/downloads", { method: "POST", body: JSON.stringify({ url: video.sourceUrl, formatId: selected }) });
      setToast("Download started — it will appear below shortly");
      setVideo(null); setUrl(""); await refresh();
      document.getElementById("library")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) { setError(err.message); }
  }
  const quality = video?.formats.find((format) => format.id === selected);

  return <main>
    <nav className="nav shell">
      <a className="brand" href="#top"><span className="brand-mark"><ArrowDownToLine size={19} /></span>ClipHarbor</a>
      <div className="nav-links"><a href="#how">How it works</a><a href="#library">Library</a></div>
      <span className="private-pill"><LockKeyhole size={13} /> Private by design</span>
    </nav>

    <section className="hero shell" id="top">
      <div className="eyebrow"><Sparkles size={14} /> Simple, local, yours</div>
      <h1>Save the videos<br/><i>you’re allowed to keep.</i></h1>
      <p>Bring a link from your favorite platform, choose the best available quality, and save it directly to your browser.</p>
      <form className="url-form" onSubmit={analyze}>
        <Link size={20} /><input type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={url} onChange={(event) => setUrl(event.target.value)} placeholder="Paste a video link here…" aria-label="Video URL" />
        <button type="button" className="paste" onClick={paste}><Clipboard size={15} /> Paste</button>
        <button className="primary" disabled={loading}>{loading ? <LoaderCircle className="spin" size={18} /> : "Find video"}<ChevronRight size={17} /></button>
      </form>
      {slowNotice && <div className="slow-note">Waking up server &amp; checking link… this can take up to 30 seconds on first visit.</div>}
      {error && <div className="error"><X size={16} /><span>{error}</span></div>}
      <div className="platforms">{platforms.map((platform) => <span key={platform}>{platform}</span>)}<b>+ more</b></div>
      <div className="consent"><ShieldCheck size={16} /> Only download content you own or have permission to save. Please respect copyright and each platform’s terms.</div>
    </section>

    {video && <section className="video-card shell appear">
      <div className="preview">{video.thumbnail ? <img src={video.thumbnail} alt="" /> : <Film size={34} />}<span className="play"><Play size={17} fill="currentColor" /></span><span className="length">{duration(video.duration)}</span></div>
      <div className="video-body"><div className="source"><span>{video.platform}</span><span>•</span><span>{video.uploader}</span></div><h2>{video.title}</h2><p>Choose a quality. Audio is merged automatically when the source separates it.</p>
        <div className="qualities">{video.formats.map((format) => <button type="button" className={`quality ${selected === format.id ? "selected" : ""}`} key={format.id} onClick={() => setSelected(format.id)}><span><b>{format.label}</b><small>{format.note}</small></span><em>{format.size}</em>{selected === format.id && <Check size={17} />}</button>)}</div>
      </div>
      <div className="save-panel"><span>Selected</span><strong>{quality?.label || "—"}</strong><small>{quality?.extension?.toUpperCase() || "MP4"} • {quality?.size || ""}</small><button className="primary full" onClick={startDownload}><Download size={17} /> Download</button></div>
    </section>}

    <section className="jobs shell" id="library">
      <div className="section-heading"><div><span className="eyebrow"><Clock3 size={14} /> Activity</span><h2>Your downloads</h2></div><button className="text-button" onClick={refresh}>Refresh</button></div>
      {!jobs.length && !library.length && <div className="empty"><div className="empty-icon"><Download size={24} /></div><h3>Your library is waiting</h3><p>Analyze a link above to start your first permitted download.</p></div>}
      {(activeJobs.length > 0 || jobs.filter((job) => job.status === "complete").length > 0) && <div className="job-list">{jobs.slice(0, 5).map((job) => <article className="job" key={job.id}><div className={`job-icon ${job.status}`}><Download size={18} /></div><div className="job-info"><strong>{job.status === "complete" ? "Ready to save" : job.status === "failed" ? "Couldn’t download" : "Preparing your download"}</strong><span className={job.status === "failed" ? "job-error" : ""}>{job.status === "complete" ? "Choose Save to download it to this device." : job.status === "failed" ? job.error : `${job.progress}% complete`}</span>{job.status !== "failed" && <div className="progress"><i style={{ width: `${job.progress}%` }} /></div>}</div>{job.downloadUrl ? <a className="file-link" href={job.downloadUrl} download={job.downloadName || true}><Download size={16} /> Save to device</a> : <span className="status">{job.status}</span>}</article>)}</div>}
      {library.length > 0 && <div className="library-grid">{library.slice(0, 6).map((file) => <a className="library-file" href={file.url} download={file.name} key={file.url}><Film size={17} /><span title={file.name}>{file.name}</span><Download size={15} /></a>)}</div>}
    </section>

    <section className="how shell" id="how"><div><span className="eyebrow"><Info size={14} /> The good kind of simple</span><h2>From link to library<br/>in a few moments.</h2></div><div className="steps"><p><b>01</b> Paste a supported public link</p><p><b>02</b> Choose from its available qualities</p><p><b>03</b> Save a permitted copy locally</p></div></section>
    <footer className="shell"><span>© 2025 ClipHarbor</span><span>Browser delivery • Temporary server processing</span></footer>
    {toast && <div className="toast"><Check size={16}/>{toast}</div>}
  </main>;
}
export default App;

createRoot(document.getElementById("root")).render(<App />);
