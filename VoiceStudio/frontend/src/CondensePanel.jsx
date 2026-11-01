import React, { useEffect, useRef, useState } from "react";
import { condenseVideo, getVoices, mediaUrl, pickFolder, pickOpen } from "./api.js";

// Recap video dài -> clip ngắn: dán link (YouTube/TikTok…) hoặc chọn file,
// AI nghe & tóm cốt truyện -> giọng đọc mới + caption từng-từ + khung dọc.
// Backend: POST /api/condense -> theo dõi SSE qua trackJob (bọc trong condenseVideo).

// Chỉ provider miễn phí/local — /api/condense không nhận TTS api key.
const PROVIDERS = [
  { id: "edge", label: "Edge — Miễn phí (online)" },
  { id: "kokoro", label: "Kokoro — Miễn phí, chạy máy" },
  { id: "vixtts", label: "viXTTS — Clone giọng (local)" },
];
const LANGS = [
  { code: "en", label: "English" },
  { code: "vi", label: "Tiếng Việt" },
];
const TARGETS = [
  [60, "60 giây (1 phút)"], [90, "90 giây (mặc định)"],
  [120, "2 phút"], [180, "3 phút"],
];
const ASPECTS = [
  ["9:16", "Dọc 9:16 (TikTok/Shorts)"], ["16:9", "Ngang 16:9 (YouTube)"],
  ["keep", "Giữ khung gốc"],
];
const DEFAULT_VOICE = "en-US-ChristopherNeural";
const VIDEO_FILTER = [{ name: "Video", extensions: ["mp4", "mkv", "mov", "avi", "webm"] }];

export default function CondensePanel() {
  const [source, setSource] = useState("");
  const [context, setContext] = useState("");
  const [language, setLanguage] = useState("en");
  const [targetSec, setTargetSec] = useState(90);
  const [provider, setProvider] = useState("edge");
  const [voices, setVoices] = useState([]);
  const [voice, setVoice] = useState(DEFAULT_VOICE);
  const [aspect, setAspect] = useState("9:16");
  const [dramatize, setDramatize] = useState(true);
  const [captions, setCaptions] = useState(true);
  const [originality, setOriginality] = useState(true);
  const [flip, setFlip] = useState(false);
  const [outputDir, setOutputDir] = useState(() => localStorage.getItem("condenseOutputDir") || "");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);
  const [result, setResult] = useState("");
  const logRef = useRef(null);
  const addLog = (m) => setLog((p) => [...p.slice(-80), m]);

  // Hủy job đang theo dõi khi rời tab (đóng EventSource — không rò kết nối).
  const abortRef = useRef(null);
  useEffect(() => {
    const ac = new AbortController();
    abortRef.current = ac;
    return () => ac.abort();
  }, []);

  // Nạp giọng theo provider + lọc theo ngôn ngữ; giữ giọng nếu còn hợp lệ.
  useEffect(() => {
    let stale = false; // bỏ response về muộn khi đổi provider/ngôn ngữ nhanh
    getVoices(provider, language).then((vs) => {
      if (stale) return;
      setVoices(vs);
      setVoice((cur) => (vs.some((v) => v.id === cur) ? cur
        : vs.some((v) => v.id === DEFAULT_VOICE) ? DEFAULT_VOICE : (vs[0]?.id || "")));
    }).catch(() => { if (!stale) setVoices([]); });
    return () => { stale = true; };
  }, [provider, language]);

  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [log]);

  async function browseSource() {
    const p = await pickOpen(VIDEO_FILTER);
    if (p) setSource(p);
  }

  async function browseOutputDir() {
    const p = await pickFolder();
    if (p) {
      setOutputDir(p);
      localStorage.setItem("condenseOutputDir", p);
    }
  }

  async function doRun() {
    if (!source.trim()) return addLog("⚠ Dán link hoặc chọn file video nguồn.");
    setBusy(true); setResult(""); setLog([]);
    addLog("🎬 Bắt đầu recap video dài…");
    try {
      const o = await condenseVideo({
        source: source.trim(), context: context.trim(), language,
        target_sec: Number(targetSec) || 90, dramatize,
        tts_provider: provider, tts_voice: voice, tts_rate: "+12%",
        aspect, captions, originality, flip,
        output_dir: outputDir.trim(),
      }, addLog, abortRef.current?.signal);
      setResult(o); addLog("✅ Xong: " + o);
    } catch (e) { if (e.name !== "AbortError") addLog("❌ " + e.message); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <section className="card">
        <div className="flex items-center justify-between mb-3">
          <div className="lbl mb-0">🎞 Recap video dài → clip ngắn</div>
          <span className="text-[11px] text-slate-500">AI tóm cốt truyện · caption · khung dọc</span>
        </div>

        <div className="lbl">Nguồn video</div>
        <div className="flex gap-2 mb-2.5">
          <input className="inp" value={source} onChange={(e) => setSource(e.target.value)}
            placeholder="Dán link YouTube/TikTok… hoặc đường dẫn file trên máy" />
          <button className="btn-ghost whitespace-nowrap" onClick={browseSource}>📁 Chọn file…</button>
        </div>

        <div className="lbl">Bối cảnh (giúp AI bám chủ đề — tuỳ chọn)</div>
        <input className="inp mb-3" value={context} onChange={(e) => setContext(e.target.value)}
          placeholder="Vd: trận chung kết bóng rổ trường trung học, đội áo đỏ lội ngược dòng" />

        <div className="grid sm:grid-cols-2 gap-3 mb-3">
          <div>
            <div className="lbl">Ngôn ngữ lời kể</div>
            <select className="inp" value={language} onChange={(e) => setLanguage(e.target.value)}>
              {LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </div>
          <div>
            <div className="lbl">Độ dài clip đích</div>
            <select className="inp" value={targetSec} onChange={(e) => setTargetSec(Number(e.target.value))}>
              {TARGETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div>
            <div className="lbl">Giọng đọc</div>
            <div className="flex gap-2">
              <select className="inp !w-auto min-w-[110px]" value={provider} onChange={(e) => setProvider(e.target.value)}>
                {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <select className="inp flex-1" value={voice} onChange={(e) => setVoice(e.target.value)}>
                {voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            </div>
          </div>
          <div>
            <div className="lbl">Khung hình</div>
            <select className="inp" value={aspect} onChange={(e) => setAspect(e.target.value)}>
              {ASPECTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>

        <div className="lbl">Thư mục lưu video</div>
        <div className="flex gap-2 mb-3">
          <input className="inp" value={outputDir}
            onChange={(e) => {
              setOutputDir(e.target.value);
              localStorage.setItem("condenseOutputDir", e.target.value);
            }}
            placeholder="Mặc định: VoiceStudio\\output" />
          <button className="btn-ghost whitespace-nowrap" onClick={browseOutputDir} disabled={busy}>
            📁 Chọn thư mục…
          </button>
        </div>

        <div className="grid sm:grid-cols-2 gap-x-4 gap-y-2 mb-4">
          <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" className="mt-0.5 accent-brand-500" checked={dramatize}
              onChange={(e) => setDramatize(e.target.checked)} />
            <span>🎭 Kể chuyện kịch tính — thêm lớp cảm xúc, cao trào cho lời kể.</span>
          </label>
          <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" className="mt-0.5 accent-brand-500" checked={captions}
              onChange={(e) => setCaptions(e.target.checked)} />
            <span>🔠 Caption từng-từ — chữ nhảy theo giọng đọc (kiểu viral).</span>
          </label>
          <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" className="mt-0.5 accent-brand-500" checked={originality}
              onChange={(e) => setOriginality(e.target.checked)} />
            <span>🛡️ Chống trùng lặp — zoom/màu nhẹ để né nhận diện re-up.</span>
          </label>
          <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" className="mt-0.5 accent-brand-500" checked={flip}
              onChange={(e) => setFlip(e.target.checked)} />
            <span>↔️ Lật gương ngang khung hình.</span>
          </label>
        </div>

        <button className="btn-brand w-full py-3" onClick={doRun} disabled={busy}>
          {busy ? "⏳ Đang dựng recap…" : "🎬  Dựng clip recap"}
        </button>
      </section>

      {log.length > 0 && (
        <section className="card">
          <div className="lbl">Nhật ký</div>
          <div ref={logRef}
            className="h-32 overflow-auto rounded-xl bg-ink-950/70 border border-white/5 p-3 text-xs font-mono text-slate-300 space-y-0.5">
            {log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
        </section>
      )}

      {result && (
        <section className="card">
          <div className="flex items-center justify-between mb-2">
            <div className="lbl !mb-0">Xem lại</div>
            <span className="text-[11px] text-slate-500 truncate max-w-[60%]" title={result}>{result}</span>
          </div>
          <video key={result} src={mediaUrl(result)} controls className="w-full max-h-[420px] rounded-xl bg-black" />
        </section>
      )}
    </div>
  );
}
