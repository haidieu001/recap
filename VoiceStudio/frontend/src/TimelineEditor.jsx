import React, { useEffect, useMemo, useRef, useState } from "react";
import { mediaUrl } from "./api.js";

const CHIP = [
  "bg-sky-500/20 text-sky-200 border-sky-400/40",
  "bg-rose-500/20 text-rose-200 border-rose-400/40",
  "bg-emerald-500/20 text-emerald-200 border-emerald-400/40",
  "bg-amber-500/20 text-amber-200 border-amber-400/40",
  "bg-violet-500/20 text-violet-200 border-violet-400/40",
  "bg-cyan-500/20 text-cyan-200 border-cyan-400/40",
];

function fmt(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60);
  const s = (t % 60).toFixed(1).padStart(4, "0");
  return `${String(m).padStart(2, "0")}:${s}`;
}

// prepared {kind,total,segments,edit_translated}; videoPath; voices [{id,label}]; provider; mode
export default function TimelineEditor({ prepared, videoPath, voices = [], provider, mode, onConfirm, onCancel }) {
  const et = prepared.edit_translated;
  const [segs, setSegs] = useState(() => (prepared.segments || []).map((s) => ({ ...s })));
  const [regions, setRegions] = useState([]);
  const [sel, setSel] = useState(0);
  const [pxPerSec, setPx] = useState(40);
  const [cur, setCur] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [drag, setDrag] = useState(null); // {a, b} vùng đang kéo (giây)

  const videoRef = useRef(null);
  const scrollRef = useRef(null);
  const laneRef = useRef(null);

  const total = Math.max(prepared.total || 0,
    segs.reduce((m, s) => Math.max(m, s.end || 0), 0), 1);

  const speakers = useMemo(() => {
    const seen = [];
    for (const s of segs) { const sp = (s.speaker || "").trim(); if (sp && !seen.includes(sp)) seen.push(sp); }
    return seen;
  }, [segs]);
  const castable = mode === "dub" && speakers.length > 0;

  // thống kê & cảnh báo (tính client-side)
  const stats = useMemo(() => {
    let chars = 0; const warns = [];
    const sorted = [...segs].sort((a, b) => a.start - b.start);
    let overlaps = 0, fast = 0, short = 0, empty = 0;
    sorted.forEach((s, i) => {
      const txt = ((et ? (s.translated || s.text) : s.text) || "").trim();
      chars += txt.length;
      const dur = Math.max(0.01, (s.end || 0) - (s.start || 0));
      if (!txt) empty++;
      else if (txt.length / dur > 22) fast++;
      if (dur < 0.7) short++;
      if (i + 1 < sorted.length && s.end > sorted[i + 1].start + 0.05) overlaps++;
    });
    if (empty) warns.push({ t: `${empty} đoạn trống chưa có lời` });
    if (fast) warns.push({ t: `${fast} đoạn đọc quá nhanh (>22 ký tự/giây)` });
    if (overlaps) warns.push({ t: `${overlaps} đoạn chồng lấn thời gian` });
    if (short) warns.push({ t: `${short} đoạn quá ngắn (<0.7s)` });
    return { count: segs.length, chars, warns };
  }, [segs, et]);
  const [cast, setCast] = useState(() => {
    const c = {};
    (function () {
      const seen = [];
      for (const s of (prepared.segments || [])) { const sp = (s.speaker || "").trim(); if (sp && !seen.includes(sp)) seen.push(sp); }
      seen.forEach((sp, i) => { c[sp] = voices[i % Math.max(1, voices.length)]?.id || ""; });
    })();
    return c;
  });
  const chipCls = (sp) => CHIP[Math.max(0, speakers.indexOf(sp)) % CHIP.length];

  // Fit khi mở
  useEffect(() => {
    const w = scrollRef.current?.clientWidth || 800;
    setPx(Math.max(8, (w - 20) / total));
  }, [total]);

  // đồng bộ playhead theo video
  useEffect(() => {
    const v = videoRef.current; if (!v) return;
    const onT = () => setCur(v.currentTime);
    const onP = () => setPlaying(true);
    const onPa = () => setPlaying(false);
    v.addEventListener("timeupdate", onT);
    v.addEventListener("play", onP);
    v.addEventListener("pause", onPa);
    return () => { v.removeEventListener("timeupdate", onT); v.removeEventListener("play", onP); v.removeEventListener("pause", onPa); };
  }, []);

  // cuộn theo playhead
  useEffect(() => {
    const sc = scrollRef.current; if (!sc) return;
    const x = cur * pxPerSec;
    if (x < sc.scrollLeft + 40 || x > sc.scrollLeft + sc.clientWidth - 40)
      sc.scrollLeft = x - sc.clientWidth / 2;
  }, [cur, pxPerSec]);

  const seek = (t) => { const v = videoRef.current; if (v) { v.currentTime = Math.max(0, Math.min(total, t)); setCur(v.currentTime); } };
  const togglePlay = () => { const v = videoRef.current; if (!v) return; v.paused ? v.play() : v.pause(); };
  // laneRef là track căn từ x=0 của vùng cuộn; getBoundingClientRect().left đã
  // dịch theo scroll nên KHÔNG cộng scrollLeft nữa.
  const xToTime = (clientX) => {
    const r = laneRef.current.getBoundingClientRect();
    return Math.max(0, Math.min(total, (clientX - r.left) / pxPerSec));
  };

  function selectSeg(i) { setSel(i); seek(segs[i].start); }
  function editSel(patch) { setSegs((p) => { const n = [...p]; n[sel] = { ...n[sel], ...patch }; return n; }); }

  // kéo-trim / dời clip (kind: move|left|right)
  function beginDrag(e, i, kind) {
    e.preventDefault();
    setSel(i);
    const t0 = xToTime(e.clientX);
    const o = { start: segs[i].start, end: segs[i].end || segs[i].start + 1 };
    let moved = false;
    const move = (ev) => {
      moved = true;
      const dt = xToTime(ev.clientX) - t0;
      setSegs((p) => {
        const n = [...p]; const s = { ...n[i] };
        if (kind === "move") { const len = o.end - o.start; s.start = Math.max(0, Math.min(total - len, o.start + dt)); s.end = s.start + len; }
        else if (kind === "left") s.start = Math.max(0, Math.min(o.start + dt, o.end - 0.2));
        else s.end = Math.max(o.start + 0.2, Math.min(total, o.end + dt));
        n[i] = s; return n;
      });
    };
    const up = () => {
      if (!moved) seek(o.start);
      window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
  }

  // kéo tạo vùng tiếng gốc
  function regionDown(e) {
    const t0 = xToTime(e.clientX);
    const move = (ev) => setDrag({ a: t0, b: xToTime(ev.clientX) });
    const up = (ev) => {
      const t1 = xToTime(ev.clientX);
      const a = Math.min(t0, t1), b = Math.max(t0, t1);
      if (b - a > 0.3) setRegions((r) => [...r, { start: +a.toFixed(2), end: +b.toFixed(2) }].sort((x, y) => x.start - y.start));
      setDrag(null);
      window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
  }

  function confirm() {
    const castOut = {};
    if (castable) for (const sp of speakers) castOut[sp] = { provider, voice: cast[sp] || "" };
    onConfirm({ ...prepared, segments: segs, cast: castOut, original_audio_regions: regions });
  }

  const W = total * pxPerSec;
  const ticks = [];
  const stepSec = pxPerSec > 80 ? 1 : pxPerSec > 30 ? 5 : pxPerSec > 12 ? 10 : 30;
  for (let t = 0; t <= total; t += stepSec) ticks.push(t);
  const s = segs[sel];

  const LANES = ["🎞 Video", "🗣 Lời / Phụ đề", "🔊 Tiếng gốc", "🎵 Nhạc nền"];
  const Track = ({ children, extra }) => (
    <div className={`relative border-b border-white/5 ${extra || ""}`} style={{ height: 34 }}>{children}</div>
  );

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-ink-950/95 backdrop-blur-sm">
      {/* header */}
      <div className="px-5 py-3 border-b border-white/5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button className="btn-ghost text-sm" onClick={onCancel}>← Đóng</button>
          <span className="text-sm font-semibold text-slate-100">Trình biên tập timeline</span>
          <span className="text-xs text-slate-500">{segs.length} đoạn · {fmt(total)}</span>
        </div>
        <button className="btn-brand" onClick={confirm}>✔ Lưu &amp; dựng video</button>
      </div>

      <div className="flex-1 flex min-h-0">
        {/* preview */}
        <div className="flex-1 p-4 flex flex-col min-w-0">
          <div className="flex-1 bg-black rounded-xl overflow-hidden flex items-center justify-center min-h-0">
            <video ref={videoRef} src={mediaUrl(videoPath)} className="max-h-full max-w-full"
              onClick={togglePlay} />
          </div>
          <div className="flex items-center gap-3 mt-2">
            <button className="btn-ghost text-sm px-3" onClick={togglePlay}>{playing ? "⏸" : "▶"}</button>
            <span className="text-xs font-mono text-slate-400 tabular-nums">{fmt(cur)} / {fmt(total)}</span>
            <div className="flex-1" />
            <span className="text-xs text-slate-500">Zoom</span>
            <button className="btn-ghost text-xs px-2" onClick={() => setPx((p) => Math.max(4, p / 1.5))}>−</button>
            <button className="btn-ghost text-xs px-2" onClick={() => { const w = scrollRef.current?.clientWidth || 800; setPx(Math.max(8, (w - 20) / total)); }}>Vừa khung</button>
            <button className="btn-ghost text-xs px-2" onClick={() => setPx((p) => Math.min(300, p * 1.5))}>+</button>
          </div>
        </div>

        {/* right editor */}
        <div className="w-80 shrink-0 border-l border-white/5 p-4 overflow-auto space-y-4">
          {castable && (
            <div>
              <div className="text-xs font-medium text-slate-300 mb-2">🎭 Phân vai — gán giọng</div>
              <div className="space-y-1.5">
                {speakers.map((sp) => (
                  <div key={sp} className="flex items-center gap-2">
                    <span className={`text-[11px] px-1.5 py-0.5 rounded border ${chipCls(sp)}`}>{sp}</span>
                    <select className="inp py-1 text-xs flex-1" value={cast[sp] || ""}
                      onChange={(e) => setCast((c) => ({ ...c, [sp]: e.target.value }))}>
                      <option value="">(giọng chung)</option>
                      {voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}

          {s ? (
            <div>
              <div className="text-xs font-medium text-slate-300 mb-2">✏️ Đoạn #{sel + 1}</div>
              {castable && (
                <select className="inp py-1 text-xs mb-2" value={s.speaker || ""}
                  onChange={(e) => editSel({ speaker: e.target.value })}>
                  {speakers.map((sp) => <option key={sp} value={sp}>{sp}</option>)}
                </select>
              )}
              {et && <div className="text-[11px] text-slate-500 mb-1">Gốc: {s.text}</div>}
              <textarea className="inp text-sm min-h-[90px]" value={et ? (s.translated || "") : (s.text || "")}
                onChange={(e) => editSel(et ? { translated: e.target.value } : { text: e.target.value })} />
              <div className="grid grid-cols-2 gap-2 mt-2">
                <label className="text-xs text-slate-400">Bắt đầu (s)
                  <input type="number" step="0.1" className="inp py-1 text-sm mt-0.5" value={s.start?.toFixed?.(2) ?? s.start}
                    onChange={(e) => { const n = Number(e.target.value); if (e.target.value !== "" && !Number.isNaN(n)) editSel({ start: n }); }} /></label>
                <label className="text-xs text-slate-400">Kết thúc (s)
                  <input type="number" step="0.1" className="inp py-1 text-sm mt-0.5" value={s.end?.toFixed?.(2) ?? s.end}
                    onChange={(e) => { const n = Number(e.target.value); if (e.target.value !== "" && !Number.isNaN(n)) editSel({ end: n }); }} /></label>
              </div>
              <button className="btn-ghost text-xs mt-2 w-full" onClick={() => seek(s.start)}>▶ Nghe từ đây</button>
            </div>
          ) : <div className="text-xs text-slate-500">Bấm một đoạn trên timeline để sửa.</div>}

          {regions.length > 0 && (
            <div>
              <div className="text-xs font-medium text-slate-300 mb-1.5">🔊 Vùng giữ tiếng gốc</div>
              <div className="space-y-1">
                {regions.map((r, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs text-slate-400">
                    <span className="font-mono">{fmt(r.start)} → {fmt(r.end)}</span>
                    <button className="text-red-400 hover:text-red-300 ml-auto"
                      onClick={() => setRegions((rs) => rs.filter((_, j) => j !== i))}>✕</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="border-t border-white/5 pt-3">
            <div className="text-xs font-medium text-slate-300 mb-1.5">📊 Thống kê &amp; cảnh báo</div>
            <div className="text-xs text-slate-400 space-y-0.5">
              <div>Thời lượng: <span className="text-slate-200">{fmt(total)}</span> · {stats.count} đoạn · {stats.chars} ký tự</div>
            </div>
            <div className="mt-1.5 space-y-1">
              {stats.warns.length === 0 ? (
                <div className="text-xs text-emerald-400">✓ Không có cảnh báo. Sẵn sàng dựng.</div>
              ) : stats.warns.map((w, i) => (
                <div key={i} className="text-xs text-amber-400">⚠ {w.t}</div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* timeline */}
      <div className="border-t border-white/10 bg-ink-900/40">
        <div className="flex">
          {/* cột nhãn cố định (không cuộn) */}
          <div className="w-28 shrink-0 border-r border-white/5 bg-ink-900/70">
            <div className="h-6 border-b border-white/10" />
            {LANES.map((l) => (
              <div key={l} className="border-b border-white/5 px-2 flex items-center text-[11px] text-slate-400"
                style={{ height: 34 }}>{l}</div>
            ))}
          </div>

          {/* track cuộn ngang — mọi lane căn từ x=0, thẳng hàng với thước */}
          <div ref={scrollRef} className="overflow-x-auto flex-1">
            <div style={{ width: W, minWidth: "100%" }}>
              {/* thước thời gian */}
              <div ref={laneRef} className="relative h-6 border-b border-white/10 cursor-pointer select-none"
                onClick={(e) => seek(xToTime(e.clientX))}>
                {ticks.map((t) => (
                  <div key={t} className="absolute top-0 h-full border-l border-white/10 text-[10px] text-slate-500 pl-1"
                    style={{ left: t * pxPerSec }}>{fmt(t)}</div>
                ))}
                <div className="absolute top-0 bottom-0 w-0.5 bg-brand-400 z-20 pointer-events-none" style={{ left: cur * pxPerSec }} />
              </div>

              {/* Video */}
              <Track>
                <div className="absolute inset-y-1 left-0 rounded bg-slate-600/40 border border-slate-500/40" style={{ width: W }} />
                <div className="absolute top-0 bottom-0 w-0.5 bg-brand-400/70 z-20 pointer-events-none" style={{ left: cur * pxPerSec }} />
              </Track>

              {/* Lời / Phụ đề */}
              <Track>
                {segs.map((seg, i) => {
                  const x = (seg.start || 0) * pxPerSec;
                  const w = Math.max(8, ((seg.end || seg.start + 1) - seg.start) * pxPerSec);
                  return (
                    <div key={i} onMouseDown={(e) => beginDrag(e, i, "move")} title={seg.out_text || seg.text}
                      className={`absolute inset-y-1 rounded overflow-hidden text-[10px] leading-tight cursor-grab active:cursor-grabbing border ${sel === i ? "bg-brand-500/40 border-brand-300 text-white ring-1 ring-brand-300" : castable ? chipCls(seg.speaker) : "bg-sky-500/25 border-sky-400/40 text-sky-100"}`}
                      style={{ left: x, width: w }}>
                      <div className="absolute left-0 inset-y-0 w-1.5 cursor-ew-resize bg-white/20 hover:bg-white/50"
                        onMouseDown={(e) => { e.stopPropagation(); beginDrag(e, i, "left"); }} />
                      <div className="px-1.5 truncate">{(et ? (seg.translated || seg.text) : seg.text || "").slice(0, 40)}</div>
                      <div className="absolute right-0 inset-y-0 w-1.5 cursor-ew-resize bg-white/20 hover:bg-white/50"
                        onMouseDown={(e) => { e.stopPropagation(); beginDrag(e, i, "right"); }} />
                    </div>
                  );
                })}
                <div className="absolute top-0 bottom-0 w-0.5 bg-brand-400/70 z-20 pointer-events-none" style={{ left: cur * pxPerSec }} />
              </Track>

              {/* Tiếng gốc — kéo tạo vùng */}
              <Track extra="cursor-crosshair">
                <div className="absolute inset-0" onMouseDown={regionDown} title="Kéo để chọn vùng bật tiếng gốc" />
                {regions.map((r, i) => (
                  <div key={i} className="absolute inset-y-1 rounded bg-emerald-500/30 border border-emerald-400/50 pointer-events-none"
                    style={{ left: r.start * pxPerSec, width: (r.end - r.start) * pxPerSec }} />
                ))}
                {drag && (
                  <div className="absolute inset-y-1 rounded bg-emerald-400/20 border border-emerald-300/50 pointer-events-none"
                    style={{ left: Math.min(drag.a, drag.b) * pxPerSec, width: Math.abs(drag.b - drag.a) * pxPerSec }} />
                )}
              </Track>

              {/* Nhạc nền */}
              <Track>
                <div className="absolute inset-0 flex items-center pl-2 text-[10px] text-slate-600">Đặt ở tab Hậu kỳ</div>
              </Track>
            </div>
          </div>
        </div>
        <div className="px-3 py-1.5 text-[11px] text-slate-500">
          Kéo trên lane <span className="text-emerald-300">Tiếng gốc</span> để chọn vùng giữ nguyên âm gốc (áp dụng khi tắt Khớp hình). Bấm thước hoặc đoạn để tua.
        </div>
      </div>
    </div>
  );
}
