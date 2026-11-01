import React, { useEffect, useRef, useState } from "react";
import { hasNative, loginDouyin, loginYoutube, pickFolder, probeUrl, saveConfig, startDownload, trackJob } from "./api.js";

// onUseVideo(path) — đưa file đã tải làm "Video nguồn" ở khu xử lý.
export default function DownloadPanel({ onUseVideo }) {
  const [url, setUrl] = useState("");
  const [dlMode, setDlMode] = useState("video"); // video | channel
  const [limit, setLimit] = useState(10);
  const [quality, setQuality] = useState(1080);
  const [dir, setDir] = useState("");
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);
  const [files, setFiles] = useState([]);
  const [ck, setCk] = useState(null); // trạng thái cookie Douyin
  const [youtubeCk, setYoutubeCk] = useState(null);

  const addLog = (m) => setLog((p) => [...p.slice(-40), m]);
  const isDouyin = /douyin\.com|iesdouyin/i.test(url);
  const isYoutube = /youtube\.com|youtu\.be/i.test(url);

  // Hủy job tải đang theo dõi khi rời tab (đóng EventSource — không rò kết nối).
  const abortRef = useRef(null);
  useEffect(() => {
    const ac = new AbortController();
    abortRef.current = ac;
    return () => ac.abort();
  }, []);

  async function doDouyinLogin() {
    if (!hasNative) return addLog("⚠ Lấy cookie Douyin chỉ chạy trong app (không phải trình duyệt).");
    addLog("Mở cửa sổ Douyin — lướt vài giây (hoặc đăng nhập) rồi ĐÓNG cửa sổ lại…");
    try {
      const r = await loginDouyin();
      if (r.ok) {
        await saveConfig({ douyin_cookies_file: r.cookies_file });
        setCk(r);
        addLog(`🔑 Đã lấy ${r.count} cookie Douyin${r.logged_in ? " (đã đăng nhập)" : ""}. Giờ bấm Tải về.`);
      } else {
        addLog("❌ " + (r.error || "Chưa lấy được cookie."));
      }
    } catch (e) { addLog("❌ " + e.message); }
  }

  async function doYoutubeLogin() {
    if (!hasNative) return addLog("⚠ Đăng nhập YouTube chỉ chạy trong app.");
    addLog("Mở YouTube — đăng nhập tài khoản, sau đó ĐÓNG cửa sổ lại…");
    try {
      const r = await loginYoutube();
      if (r.ok) {
        await saveConfig({ youtube_cookies_file: r.cookies_file });
        setYoutubeCk(r);
        addLog(`🔑 Đã lưu ${r.count} cookie YouTube. Giờ có thể tải hoặc chạy lại job.`);
      } else addLog("❌ " + (r.error || "Chưa lấy được cookie YouTube."));
    } catch (e) { addLog("❌ " + e.message); }
  }

  async function browseDir() {
    const d = await pickFolder();
    if (d) setDir(d);
  }

  async function doProbe() {
    if (!url.trim()) return;
    setInfo(null);
    setBusy(true);
    addLog("Đang kiểm tra link…");
    try {
      const r = await probeUrl(url.trim());
      setInfo(r);
      setDlMode(r.kind === "channel" ? "channel" : "video");
      addLog(
        r.kind === "channel"
          ? `📺 Kênh “${r.title}” — ${r.count} video (${r.extractor})`
          : `🎬 Video: “${r.title}”${r.duration ? ` (${r.duration}s)` : ""} — ${r.extractor}`
      );
    } catch (e) {
      addLog("❌ " + e.message);
    } finally {
      setBusy(false);
    }
  }

  async function doDownload() {
    if (!url.trim()) return addLog("⚠ Chưa nhập link.");
    if (!dir) return addLog("⚠ Chưa chọn thư mục lưu.");
    setBusy(true);
    setFiles([]);
    addLog("Bắt đầu tải…");
    try {
      const { job_id } = await startDownload({
        url: url.trim(),
        out_dir: dir,
        mode: dlMode,
        limit: dlMode === "channel" ? Number(limit) : null,
        max_height: Number(quality),
      });
      const result = await trackJob(job_id, addLog, abortRef.current?.signal);
      setFiles(result || []);
      addLog(`✅ Tải xong ${result?.length || 0} video.`);
    } catch (e) {
      if (e.name !== "AbortError") addLog("❌ " + e.message);
    } finally {
      setBusy(false);
    }
  }

  const base = (p) => p.split(/[\\/]/).pop();

  return (
    <section className="card">
      <div className="flex items-center justify-between mb-3">
        <div className="lbl mb-0">Tải video · Douyin / TikTok / YouTube</div>
        <span className="text-[11px] text-slate-500">yt-dlp</span>
      </div>

      <div className="flex gap-2 mb-2.5">
        <input
          className="inp"
          placeholder="Dán link video hoặc link kênh…"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !busy && doProbe()}
        />
        <button className="btn-ghost whitespace-nowrap" onClick={doProbe} disabled={busy}>
          Kiểm tra
        </button>
      </div>

      <div className="grid sm:grid-cols-2 gap-3 mb-2.5">
        <div>
          <div className="lbl">Chế độ</div>
          <div className="flex gap-2">
            {[
              ["video", "1 video"],
              ["channel", "Cả kênh"],
            ].map(([id, label]) => (
              <button
                key={id}
                className={`pill flex-1 text-center ${dlMode === id ? "pill-on" : "pill-off"}`}
                onClick={() => setDlMode(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="lbl">{dlMode === "channel" ? "Số video tối đa" : "Độ phân giải tối đa"}</div>
          {dlMode === "channel" ? (
            <input
              type="number"
              min={1}
              max={200}
              className="inp"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
          ) : (
            <select className="inp" value={quality} onChange={(e) => setQuality(e.target.value)}>
              <option value={2160}>2160p (4K)</option>
              <option value={1080}>1080p</option>
              <option value={720}>720p</option>
              <option value={480}>480p</option>
            </select>
          )}
        </div>
      </div>

      <div className="lbl">Lưu vào thư mục</div>
      <div className="flex gap-2 mb-3">
        <input
          className="inp"
          placeholder="Chọn thư mục lưu…"
          value={dir}
          onChange={(e) => setDir(e.target.value)}
        />
        <button className="btn-ghost whitespace-nowrap" onClick={browseDir}>
          Chọn…
        </button>
      </div>

      {isDouyin && (
        <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-2.5 text-[11px] text-amber-300/90">
          Douyin yêu cầu cookie trình duyệt để tải.
          <button className="btn-ghost text-xs ml-2 py-1" onClick={doDouyinLogin} disabled={busy}>
            🔑 Lấy cookie Douyin
          </button>
          {ck?.ok && <span className="ml-2 text-emerald-300">✓ đã có {ck.count} cookie</span>}
        </div>
      )}

      {isYoutube && (
        <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-2.5 text-[11px] text-amber-300/90">
          Nếu YouTube yêu cầu xác minh, hãy đăng nhập một lần trong app.
          <button className="btn-ghost text-xs ml-2 py-1" onClick={doYoutubeLogin} disabled={busy}>
            🔑 Đăng nhập YouTube
          </button>
          {youtubeCk?.ok && <span className="ml-2 text-emerald-300">✓ đã có cookie</span>}
        </div>
      )}

      <button className="btn-brand w-full" onClick={doDownload} disabled={busy}>
        {busy ? "⏳ Đang tải…" : "⬇  Tải về"}
      </button>

      {files.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <div className="lbl">Đã tải ({files.length})</div>
          {files.map((f, i) => (
            <div
              key={i}
              className="flex items-center gap-2 bg-ink-900/70 border border-white/5 rounded-xl px-3 py-2"
            >
              <span className="text-xs text-slate-300 truncate flex-1" title={f}>
                {base(f)}
              </span>
              <button
                className="btn-ghost text-xs py-1 px-2.5 whitespace-nowrap"
                onClick={() => onUseVideo(f)}
              >
                Dùng làm video nguồn →
              </button>
            </div>
          ))}
        </div>
      )}

      {log.length > 0 && (
        <div className="mt-3 h-24 overflow-auto rounded-xl bg-ink-950/70 border border-white/5 p-2.5 text-[11px] font-mono text-slate-400 space-y-0.5">
          {log.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
      )}
    </section>
  );
}
