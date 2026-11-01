import React, { useEffect, useRef, useState } from "react";
import {
  aiSceneClip, combineVideos, genIdeas, genScenes, genSeo, getConfig, getEngines, getVoices,
  mediaUrl, pickOpen, pickSave, pickFolder, produceNow, queueAdd, saveConfig,
  scheduleStatus, startBuild, trackJob,
} from "./api.js";
import ChannelConfigModal from "./ChannelConfigModal.jsx";

const TTS_PROVIDERS = [
  { id: "kokoro", label: "Kokoro — Miễn phí, chạy máy" },
  { id: "edge", label: "Edge — Miễn phí (Microsoft Azure)" },
  { id: "elevenlabs", label: "ElevenLabs — Trả phí (chất lượng cao)" },
  { id: "minimax", label: "MiniMax — Trả phí (giọng siêu tự nhiên)" },
  { id: "openai", label: "OpenAI — Trả phí" },
  { id: "vixtts", label: "viXTTS — Clone giọng Việt" },
];
const DEFAULT_CHANNEL = {
  id: "", name: "Kênh 1", engine_id: "", niche: "", image_provider: "pollinations",
  series_type: "anthology", description: "", direction: "", hook: "",
  fmt: "youtube_long",   // youtube_long (16:9 dài) | tiktok_short (9:16 ngắn)
  minutes: 4, n_scenes: 8, tts_provider: "edge", voice: "", language: "Tiếng Việt",
  publish: { youtube: false, tiktok: false, douyin: false },
};
const DEFAULT_SCHED = { enabled: false, times: ["09:00"], output_dir: "" };
const genId = () => "ch_" + Math.random().toString(36).slice(2, 8);

function Step({ n, title, hint, children, done }) {
  return (
    <section className="card">
      <div className="flex items-center gap-2 mb-3">
        <span className={`w-6 h-6 rounded-full grid place-items-center text-xs font-semibold ${
          done ? "bg-emerald-500/20 text-emerald-300" : "bg-brand-500/20 text-brand-200"}`}>{done ? "✓" : n}</span>
        <div className="lbl !mb-0">{title}</div>
        {hint && <span className="text-xs text-slate-500">— {hint}</span>}
      </div>
      {children}
    </section>
  );
}

// Nhóm gập (đồng bộ phong cách với màn Recap/Edit).
function Group({ title, summary, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="card">
      <button className="w-full flex items-center gap-2 text-left" onClick={() => setOpen((v) => !v)}>
        <span className="lbl !mb-0">{title}</span>
        {summary && !open && <span className="text-[11px] text-slate-500 truncate flex-1">· {summary}</span>}
        <span className="flex-1" />
        <span className="text-xs text-slate-500">{open ? "▲" : "▼"}</span>
      </button>
      {open && <div className="mt-3.5">{children}</div>}
    </section>
  );
}

export default function AiStudioPanel({ onSendToEdit }) {
  const [subtab, setSubtab] = useState("create"); // create | edit
  const [engines, setEngines] = useState([]);
  const [voices, setVoices] = useState([]);
  const [channels, setChannels] = useState([{ ...DEFAULT_CHANNEL, id: "ch_default" }]);
  const [activeId, setActiveId] = useState("ch_default");
  const [schedules, setSchedules] = useState({});
  const [showConfig, setShowConfig] = useState(false);
  const [produced, setProduced] = useState({});

  const [ideas, setIdeas] = useState([]);
  const [idea, setIdea] = useState("");
  const [usedIdeas, setUsedIdeas] = useState([]);
  const [script, setScript] = useState("");
  const [scenes, setScenes] = useState([]);
  const [out, setOut] = useState("");          // đường dẫn ĐÍCH (chưa chắc tồn tại)
  const [builtOut, setBuiltOut] = useState(""); // video ĐÃ dựng xong (file thật)
  const [musicPath, setMusicPath] = useState("");
  const [subtitles, setSubtitles] = useState(true);
  const [transitions, setTransitions] = useState(true);
  const [seo, setSeo] = useState(null);

  const [llm, setLlm] = useState("gemini");
  const [keys, setKeys] = useState({ gemini_key: "", openai_key: "", elevenlabs_key: "", minimax_key: "" });
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);
  const logRef = useRef(null);
  const addLog = (m) => setLog((p) => [...p.slice(-60), m]);

  const channel = channels.find((c) => c.id === activeId) || channels[0] || DEFAULT_CHANNEL;
  const schedule = schedules[activeId] || DEFAULT_SCHED;
  const setCh = (k, v) => setChannels((cs) => cs.map((c) => c.id === activeId ? { ...c, [k]: v } : c));
  const setPub = (k, v) => setChannels((cs) => cs.map((c) => c.id === activeId ? { ...c, publish: { ...c.publish, [k]: v } } : c));
  const setSched = (k, v) => setSchedules((s) => ({ ...s, [activeId]: { ...DEFAULT_SCHED, ...s[activeId], [k]: v } }));

  useEffect(() => {
    getEngines().then((e) => {
      setEngines(e);
      setChannels((cs) => cs.map((c) => c.engine_id ? c : { ...c, engine_id: e[0]?.id || "" }));
    }).catch(() => {});
    getConfig().then((c) => {
      setKeys({ gemini_key: c.gemini_key || "", openai_key: c.openai_key || "",
                elevenlabs_key: c.elevenlabs_key || "",
                minimax_key: c.minimax_key || "",
                gemini_web_psid: c.gemini_web_psid || "",
                gemini_web_psidts: c.gemini_web_psidts || "",
                deepseek_key: c.deepseek_key || "" });
      if (c.llm_provider) setLlm(c.llm_provider);
      let chs = c.ai_channels;
      if (!chs || !chs.length) {
        chs = [{ ...DEFAULT_CHANNEL, id: "ch_default", ...(c.ai_channel || {}) }];
      }
      chs = chs.map((x) => ({ ...DEFAULT_CHANNEL, ...x }));
      setChannels(chs);
      setActiveId(chs.find((x) => x.id === c.ai_active_channel) ? c.ai_active_channel : chs[0].id);
      setSchedules(c.ai_schedules || {});
    }).catch(() => {});
  }, []);
  useEffect(() => {
    let stale = false; // bỏ response về muộn khi đã đổi provider tiếp (tránh danh sách lệch)
    getVoices(channel.tts_provider).then((v) => {
      if (stale) return;
      setVoices(v);
      // Giọng cũ không thuộc provider mới -> về giọng đầu (tránh gửi voice id sai).
      if (!v.some((x) => x.id === channel.voice)) setCh("voice", v[0]?.id || "");
    }).catch(() => {});
    return () => { stale = true; };
  }, [channel.tts_provider]);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [log]);
  useEffect(() => {
    const tick = () => scheduleStatus().then((s) => setProduced(s.produced || {})).catch(() => {});
    tick(); const id = setInterval(tick, 8000); return () => clearInterval(id);
  }, []);
  // Hủy các job đang theo dõi khi rời tab (đóng EventSource — không rò kết nối).
  const abortRef = useRef(null);
  useEffect(() => {
    const ac = new AbortController();
    abortRef.current = ac;
    return () => ac.abort();
  }, []);
  const _sig = () => abortRef.current?.signal;

  const llmKey = () =>
    llm === "gemini_web"
      ? (keys.gemini_web_psid
          ? keys.gemini_web_psid + String.fromCharCode(31) + (keys.gemini_web_psidts || "")
          : "")
      : llm === "openai" ? keys.openai_key
      : llm === "deepseek" ? keys.deepseek_key : keys.gemini_key;
  const ttsKey = () => (channel.tts_provider === "openai" ? keys.openai_key
    : channel.tts_provider === "elevenlabs" ? keys.elevenlabs_key
    : channel.tts_provider === "minimax" ? keys.minimax_key : null);
  const engineName = engines.find((e) => e.id === channel.engine_id)?.name || "(chưa chọn)";

  function saveAll(msg) {
    return saveConfig({ ai_channels: channels, ai_active_channel: activeId, ai_schedules: schedules })
      .then(() => msg && addLog(msg)).catch((e) => addLog("❌ " + e.message));
  }
  function saveChannel() { saveAll("💾 Đã lưu cấu hình kênh."); setShowConfig(false); }
  function newChannel() {
    const c = { ...DEFAULT_CHANNEL, id: genId(), name: "Kênh mới", engine_id: engines[0]?.id || "" };
    setChannels((cs) => [...cs, c]); setActiveId(c.id); setShowConfig(true);
  }
  function dupChannel() {
    const c = { ...channel, id: genId(), name: channel.name + " (bản sao)" };
    setChannels((cs) => [...cs, c]); setActiveId(c.id);
  }
  function delChannel() {
    if (channels.length <= 1) return addLog("⚠ Cần giữ ít nhất 1 kênh.");
    setChannels((cs) => { const n = cs.filter((c) => c.id !== activeId); setActiveId(n[0].id); return n; });
  }

  async function doIdeas() {
    if (!channel.engine_id) return addLog("⚠ Chưa chọn bộ não kênh (Cấu hình kênh).");
    if (!llmKey()) return addLog("⚠ Cần API key LLM (" + llm + ") — nhập ở Cài đặt.");
    setBusy(true); addLog("Đang sinh ý tưởng theo cấu hình kênh…");
    try {
      const list = await genIdeas({
        engine_id: channel.engine_id, niche: channel.niche, language: channel.language,
        llm_provider: llm, llm_api_key: llmKey(),
        description: channel.description, direction: channel.direction,
        series_type: channel.series_type, avoid: usedIdeas });
      setIdeas(list); if (list[0]) setIdea(list[0]);
      setUsedIdeas((prev) => [...prev, ...list].slice(-80));
      addLog("✅ " + list.length + " ý tưởng" + (channel.series_type === "anthology" ? " (khác biệt)." : "."));
    } catch (e) { addLog("❌ " + e.message); } finally { setBusy(false); }
  }
  async function doScenes() {
    if (!idea.trim()) return addLog("⚠ Chưa có ý tưởng/chủ đề.");
    if (!llmKey()) return addLog("⚠ Cần API key LLM.");
    setBusy(true); addLog("Đang viết kịch bản (bộ não + cấu hình kênh) & cắt cảnh…");
    try {
      const r = await genScenes({
        engine_id: channel.engine_id, idea: idea.trim(),
        n_scenes: Number(channel.n_scenes), minutes: Number(channel.minutes),
        fmt: channel.fmt || "youtube_long",
        language: channel.language, llm_provider: llm, llm_api_key: llmKey(),
        description: channel.description, direction: channel.direction, hook: channel.hook });
      setScript(r.script || ""); setScenes(r.scenes || []); setSeo(null);
      addLog("✅ Kịch bản xong, " + (r.scenes?.length || 0) + " cảnh.");
    } catch (e) { addLog("❌ " + e.message); } finally { setBusy(false); }
  }
  function editScene(i, f, v) { setScenes((p) => { const n = [...p]; n[i] = { ...n[i], [f]: v }; return n; }); }
  async function browseOut() { const p = await pickSave(out || "video_ai.mp4", [{ name: "Video", extensions: ["mp4"] }]); if (p) setOut(p); }
  async function browseMusic() { const p = await pickOpen([{ name: "Nhạc", extensions: ["mp3", "wav", "m4a", "aac", "ogg"] }]); if (p) setMusicPath(p); }
  async function browseSchedDir() { const p = await pickFolder(); if (p) setSched("output_dir", p); }

  async function doSeo() {
    if (!scenes.length && !script) return addLog("⚠ Chưa có kịch bản để tạo SEO.");
    if (!llmKey()) return addLog("⚠ Cần API key LLM.");
    setBusy(true); addLog("Đang tạo SEO…");
    try {
      const r = await genSeo({ engine_id: channel.engine_id, idea: idea.trim(), script, scenes,
        language: channel.language, llm_provider: llm, llm_api_key: llmKey() });
      setSeo(r); addLog("✅ Đã tạo SEO.");
    } catch (e) { addLog("❌ " + e.message); } finally { setBusy(false); }
  }
  function buildBody() {
    return {
      engine_id: channel.engine_id, idea: idea.trim(), out_path: out, scenes,
      n_scenes: Number(channel.n_scenes), minutes: Number(channel.minutes),
      fmt: channel.fmt || "youtube_long",
      language: channel.language, description: channel.description,
      direction: channel.direction, hook: channel.hook, series_type: channel.series_type,
      image_provider: channel.image_provider, image_api_key: null,
      tts_provider: channel.tts_provider, tts_voice: channel.voice, tts_api_key: ttsKey(),
      llm_provider: llm, llm_api_key: llmKey(),
      music_path: musicPath || null, subtitles, transitions, make_seo: true };
  }
  async function doQueue() {
    if (!scenes.length) return addLog("⚠ Chưa có phân cảnh.");
    if (!out) return addLog("⚠ Chưa chọn nơi lưu video.");
    try { const r = await queueAdd(buildBody()); addLog(`➕ Đã thêm hàng đợi (vị trí ${r.position}).`); }
    catch (e) { addLog("❌ " + e.message); }
  }
  async function doBuild() {
    if (!scenes.length) return addLog("⚠ Chưa có phân cảnh — bấm Sinh kịch bản.");
    if (!out) return addLog("⚠ Chưa chọn nơi lưu video.");
    setBusy(true); setLog([]); addLog("Bắt đầu dựng video…");
    try { const { job_id } = await startBuild(buildBody()); const o = await trackJob(job_id, addLog, _sig()); setBuiltOut(o); addLog("✅ Xong: " + o); }
    catch (e) { if (e.name !== "AbortError") addLog("❌ " + e.message); } finally { setBusy(false); }
  }
  async function doProduceNow() {
    if (!llmKey()) return addLog("⚠ Cần API key LLM ở Cài đặt.");
    addLog("Đang lưu kênh & sản xuất ngay…");
    await saveAll();
    try {
      const r = await produceNow(activeId);
      addLog("🏭 Đã đưa vào hàng đợi sản xuất: “" + r.idea + "”. Xem tab Hàng đợi.");
    } catch (e) { addLog("❌ " + e.message); }
  }

  return (
    <div className="p-7 space-y-5 max-w-5xl mx-auto">
      {/* Sub-tab: Tạo video AI  |  Kết hợp & Edit */}
      <div className="flex gap-2">
        <button className={`pill ${subtab === "create" ? "pill-on" : "pill-off"}`} onClick={() => setSubtab("create")}>🎬 Tạo video AI</button>
        <button className={`pill ${subtab === "edit" ? "pill-on" : "pill-off"}`} onClick={() => setSubtab("edit")}>✂️ Kết hợp &amp; Edit</button>
      </div>

      {/* Giữ MOUNTED cả 2 (ẩn bằng CSS) để danh sách clip/cảnh AI không mất khi đổi sub-tab */}
      <div className={subtab === "edit" ? "space-y-5" : "hidden"}>
        <CombineEditPanel out={builtOut} onSendToEdit={onSendToEdit} voices={voices} sig={_sig}
          defaults={{
            engine_id: channel.engine_id, fmt: channel.fmt || "youtube_long",
            image_provider: channel.image_provider, image_api_key: null,
            tts_provider: channel.tts_provider, tts_voice: channel.voice,
            tts_api_key: ttsKey(),
          }} />
      </div>

      <div className={subtab === "create" ? "space-y-5" : "hidden"}>
      <>
      {/* Chọn kênh + CRUD */}
      <section className="card">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm">🧠 Kênh:</span>
          <select className="inp !w-auto min-w-[200px]" value={activeId} onChange={(e) => setActiveId(e.target.value)}>
            {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button className="btn-ghost text-xs" onClick={newChannel}>+ Tạo</button>
          <button className="btn-ghost text-xs" onClick={dupChannel}>⧉ Nhân bản</button>
          <button className="btn-ghost text-xs" onClick={delChannel}>🗑 Xoá</button>
          <div className="flex-1" />
          <button className="btn-ghost" onClick={() => setShowConfig(true)}>⚙️ Cấu hình kênh</button>
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px] mt-2.5">
          <span className="px-2 py-0.5 rounded-md bg-ink-800 text-slate-300">{engineName}</span>
          <span className="px-2 py-0.5 rounded-md bg-ink-800 text-slate-300">{channel.series_type === "anthology" ? "Tuyển tập" : "Nối tiếp"}</span>
          <span className="px-2 py-0.5 rounded-md bg-ink-800 text-slate-300">{channel.minutes}′ · {channel.n_scenes} cảnh</span>
          {produced[activeId] ? <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300">đã sản xuất {produced[activeId]}</span> : null}
          {(!channel.description || !channel.direction) && <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300">⚠ chưa điền mô tả/định hướng</span>}
        </div>
      </section>

      {/* Lịch tự động (nâng cao — gập cho gọn) */}
      <Group title="📅 Lịch tự động sản xuất" defaultOpen={!!schedule.enabled}
        summary={schedule.enabled ? `Bật · ${(schedule.times || []).length} mốc giờ` : "Tắt"}>
        <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer mb-2">
          <input type="checkbox" className="accent-brand-500" checked={!!schedule.enabled}
            onChange={(e) => setSched("enabled", e.target.checked)} /> Bật lịch cho kênh này
        </label>
        <p className="text-[11px] text-slate-500 mt-1 mb-3">
          Khi app đang mở, đến các mốc giờ dưới đây app tự chọn ý tưởng mới (không trùng) → viết kịch bản → dựng video → lưu vào thư mục.
        </p>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <div className="lbl">Các mốc giờ chạy trong ngày</div>
            <div className="space-y-1.5">
              {(schedule.times || []).map((t, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input type="time" className="inp !w-auto py-1.5" value={t}
                    onChange={(e) => setSched("times", schedule.times.map((x, j) => j === i ? e.target.value : x))} />
                  <button className="text-red-400 hover:text-red-300 text-sm"
                    onClick={() => setSched("times", schedule.times.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
              <button className="btn-ghost text-xs" onClick={() => setSched("times", [...(schedule.times || []), "12:00"])}>+ Thêm mốc giờ</button>
            </div>
          </div>
          <div>
            <div className="lbl">Thư mục lưu video</div>
            <div className="flex gap-2">
              <input className="inp" value={schedule.output_dir || ""} onChange={(e) => setSched("output_dir", e.target.value)}
                placeholder="mặc định: ~/VoiceStudio/aistudio/<kênh>" />
              <button className="btn-ghost whitespace-nowrap" onClick={browseSchedDir}>Chọn…</button>
            </div>
            <div className="lbl mt-3">Tự đăng sau khi dựng</div>
            <div className="flex gap-4 text-sm">
              {[["youtube", "YouTube"], ["tiktok", "TikTok"], ["douyin", "Douyin"]].map(([k, l]) => (
                <label key={k} className="flex items-center gap-1.5 cursor-pointer text-slate-300">
                  <input type="checkbox" className="accent-brand-500" checked={!!channel.publish?.[k]}
                    onChange={(e) => setPub(k, e.target.checked)} /> {l}
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="flex gap-2 mt-4">
          <button className="btn-brand" onClick={() => saveAll("💾 Đã lưu kênh & lịch.")}>💾 Lưu kênh &amp; lịch</button>
          <button className="btn-ghost" onClick={doProduceNow}>▶ Sản xuất ngay (thử)</button>
        </div>
        <p className="text-[11px] text-amber-400/80 mt-2">
          ⓘ Tự đăng YouTube/TikTok/Douyin cần thiết lập tài khoản (đang phát triển) — hiện video sẽ được đánh dấu “chờ đăng” trong Hàng đợi.
        </p>
      </Group>

      {/* Bước 1: ý tưởng */}
      <Step n={1} title="Gợi ý ý tưởng" hint="theo bộ não + ngách, không trùng" done={ideas.length > 0}>
        <div className="flex gap-2 flex-wrap items-center">
          <input className="inp flex-1 min-w-[220px]" value={channel.niche} onChange={(e) => setCh("niche", e.target.value)}
            placeholder="Ngách cụ thể (tuỳ chọn) — vd: khắc kỷ ứng dụng" />
          <button className="btn-ghost whitespace-nowrap" onClick={doIdeas} disabled={busy}>✨ Gợi ý ý tưởng</button>
          {usedIdeas.length > 0 && <button className="btn-ghost text-xs" onClick={() => setUsedIdeas([])}>Xoá lịch sử tránh trùng</button>}
        </div>
        {ideas.length > 0 && (
          <div className="mt-3 space-y-1.5">
            {ideas.map((it, i) => (
              <button key={i} onClick={() => setIdea(it)}
                className={`block w-full text-left text-sm px-3 py-2 rounded-xl border transition ${
                  idea === it ? "border-brand-500 bg-brand-600/15 text-slate-100"
                  : "border-white/5 bg-ink-900/60 text-slate-300 hover:bg-ink-700"}`}>{it}</button>
            ))}
          </div>
        )}
      </Step>

      {/* Bước 2 */}
      <Step n={2} title="Chủ đề & sinh kịch bản" done={!!script}>
        <input className="inp mb-3" value={idea} onChange={(e) => setIdea(e.target.value)}
          placeholder="Chủ đề video (chọn ở trên hoặc tự gõ)…" />
        <div className="flex items-center gap-3 flex-wrap">
          <label className="text-xs text-slate-400">Độ dài (phút)</label>
          <input type="number" min={1} max={20} step={0.5} value={channel.minutes}
            onChange={(e) => setCh("minutes", e.target.value)} className="inp w-20 py-1.5" />
          <label className="text-xs text-slate-400">Số cảnh</label>
          <input type="number" min={3} max={40} value={channel.n_scenes}
            onChange={(e) => setCh("n_scenes", e.target.value)} className="inp w-20 py-1.5" />
          <button className="btn-ghost" onClick={doScenes} disabled={busy}>📝 Sinh kịch bản</button>
        </div>
      </Step>

      {/* Bước 3 */}
      <Step n={3} title="Kịch bản & phân cảnh" hint={scenes.length ? `${scenes.length} cảnh` : "chưa có"} done={scenes.length > 0}>
        {script ? (
          <>
            <textarea className="inp min-h-[130px] leading-relaxed mb-3" value={script} onChange={(e) => setScript(e.target.value)} />
            <div className="space-y-2.5 max-h-[320px] overflow-auto pr-1">
              {scenes.map((s, i) => (
                <div key={i} className="grid grid-cols-[28px_1fr] gap-2 items-start">
                  <div className="text-xs font-mono text-slate-500 pt-2">{i + 1}</div>
                  <div className="space-y-1.5">
                    <textarea rows={2} className="inp py-2" value={s.narration} onChange={(e) => editScene(i, "narration", e.target.value)} placeholder="Lời đọc…" />
                    <input className="inp py-1.5 text-xs text-slate-400" value={s.visual} onChange={(e) => editScene(i, "visual", e.target.value)} placeholder="mô tả hình (tiếng Anh)…" />
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : <p className="text-sm text-slate-500">Chọn chủ đề ở bước 2 rồi bấm <b className="text-slate-300">Sinh kịch bản</b>.</p>}
      </Step>

      {/* Bước 4 */}
      <Step n={4} title="Hình, giọng & xuất video" done={false}>
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <div className="lbl">Nguồn ảnh</div>
            <select className="inp" value={channel.image_provider} onChange={(e) => setCh("image_provider", e.target.value)}>
              <option value="pollinations">Pollinations — AI, miễn phí</option>
              <option value="pexels">Pexels — ảnh thật (cần key)</option>
            </select>
          </div>
          <div>
            <div className="lbl">Giọng đọc</div>
            <select className="inp" value={channel.tts_provider} onChange={(e) => setCh("tts_provider", e.target.value)}>
              {TTS_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </div>
          <select className="inp" value={channel.voice} onChange={(e) => setCh("voice", e.target.value)}>
            {voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
          <div className="flex gap-2">
            <input className="inp" value={out} onChange={(e) => setOut(e.target.value)} placeholder="Lưu video ra…" />
            <button className="btn-ghost whitespace-nowrap" onClick={browseOut}>Chọn…</button>
          </div>
          <div className="sm:col-span-2 flex gap-2">
            <input className="inp" value={musicPath} onChange={(e) => setMusicPath(e.target.value)} placeholder="Nhạc nền (tuỳ chọn)…" />
            <button className="btn-ghost whitespace-nowrap" onClick={browseMusic}>Chọn nhạc…</button>
            {musicPath && <button className="btn-ghost" onClick={() => setMusicPath("")}>✕</button>}
          </div>
        </div>
        <div className="flex gap-4 mt-3 text-sm">
          <label className="flex items-center gap-2 cursor-pointer text-slate-300"><input type="checkbox" checked={subtitles} className="accent-brand-500" onChange={(e) => setSubtitles(e.target.checked)} /> Phụ đề</label>
          <label className="flex items-center gap-2 cursor-pointer text-slate-300"><input type="checkbox" checked={transitions} className="accent-brand-500" onChange={(e) => setTransitions(e.target.checked)} /> Hiệu ứng chuyển cảnh</label>
        </div>
        <div className="flex gap-2 mt-4">
          <button className="btn-brand flex-1 py-3" onClick={doBuild} disabled={busy}>{busy ? "⏳ Đang dựng…" : "🎬  Dựng video ngay"}</button>
          <button className="btn-ghost py-3 px-4" onClick={doQueue} disabled={busy}>➕ Thêm vào hàng đợi</button>
        </div>
      </Step>

      {scenes.length > 0 && (
        <section className="card">
          <div className="flex items-center justify-between mb-2">
            <div className="lbl mb-0">SEO — tiêu đề / mô tả / tags YouTube</div>
            <button className="btn-ghost text-xs py-1.5" onClick={doSeo} disabled={busy}>✨ Sinh SEO</button>
          </div>
          {seo ? (
            <div className="space-y-2">
              <div><div className="text-[11px] text-slate-500 mb-1">Tiêu đề</div><input className="inp" value={seo.title || ""} onChange={(e) => setSeo({ ...seo, title: e.target.value })} /></div>
              <div><div className="text-[11px] text-slate-500 mb-1">Mô tả</div><textarea className="inp min-h-[90px]" value={seo.description || ""} onChange={(e) => setSeo({ ...seo, description: e.target.value })} /></div>
              <div><div className="text-[11px] text-slate-500 mb-1">Tags</div><input className="inp text-xs" readOnly value={Array.isArray(seo.tags) ? seo.tags.join(", ") : (seo.tags || "")} /></div>
            </div>
          ) : <p className="text-[11px] text-slate-500">Bấm "Sinh SEO", hoặc để trống — khi Dựng app tự sinh &amp; lưu <code className="text-slate-400">_seo.txt</code>.</p>}
        </section>
      )}

      <section className="card">
        <div className="lbl">Nhật ký</div>
        <div ref={logRef} className="h-32 overflow-auto rounded-xl bg-ink-950/70 border border-white/5 p-3 text-xs font-mono text-slate-300 space-y-0.5">
          {log.length === 0 ? <div className="text-slate-600">Chưa có hoạt động.</div> : log.map((l, i) => <div key={i}>{l}</div>)}
        </div>
      </section>
      </>
      </div>

      {showConfig && (
        <ChannelConfigModal value={channel} onChange={(next) => setChannels((cs) => cs.map((c) => c.id === activeId ? next : c))}
          engines={engines} onClose={() => setShowConfig(false)} onSave={saveChannel} />
      )}
    </div>
  );
}

// Sub-tab "Kết hợp & Edit": ghép nhiều clip (video AI + clip thật + cảnh AI mới)
// thành 1 video — trộn, chèn cảnh, nối thành tập dài — rồi mở sang tab Video có sẵn.
let _cid = 0;
const _newId = () => `c${++_cid}`;
const FRAMES = [
  { id: "auto", label: "Tự động (theo clip đầu)" },
  { id: "16:9", label: "Ngang 16:9 (1280×720)", w: 1280, h: 720 },
  { id: "9:16", label: "Dọc 9:16 (720×1280)", w: 720, h: 1280 },
  { id: "1:1", label: "Vuông 1:1 (1080×1080)", w: 1080, h: 1080 },
];

function CombineEditPanel({ out, onSendToEdit, voices = [], defaults = {}, sig }) {
  const [clips, setClips] = useState([]);   // [{id, path, type:'clip'|'ai', mute}]
  const [transition, setTransition] = useState("cut");
  const [frame, setFrame] = useState("auto");
  const [bgm, setBgm] = useState("");
  const [outPath, setOutPath] = useState("");
  const [result, setResult] = useState(out || "");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);
  const [dragI, setDragI] = useState(null);
  // form "chèn cảnh AI"
  const [showAi, setShowAi] = useState(false);
  const [aiNar, setAiNar] = useState("");
  const [aiVis, setAiVis] = useState("");

  useEffect(() => { if (out) setResult(out); }, [out]);
  const addLog = (m) => setLog((p) => [...p.slice(-80), m]);
  const short = (p) => (p || "").split(/[\\/]/).pop();

  async function addClips() {
    const p = await pickOpen([{ name: "Video", extensions: ["mp4", "mkv", "mov", "avi", "webm"] }]);
    if (p) setClips((c) => [...c, { id: _newId(), path: p, type: "clip", mute: false }]);
  }
  function addPastedClip() {
    const p = (result || "").trim();
    if (p) setClips((c) => [...c, { id: _newId(), path: p, type: "clip", mute: false }]);
  }
  const remove = (id) => setClips((c) => c.filter((x) => x.id !== id));
  const toggleMute = (id) => setClips((c) => c.map((x) => x.id === id ? { ...x, mute: !x.mute } : x));
  function move(i, d) {
    setClips((c) => {
      const n = [...c]; const j = i + d;
      if (j < 0 || j >= n.length) return c;
      [n[i], n[j]] = [n[j], n[i]]; return n;
    });
  }
  // kéo-thả sắp xếp
  function onDrop(i) {
    setClips((c) => {
      if (dragI === null || dragI === i) return c;
      const n = [...c]; const [it] = n.splice(dragI, 1); n.splice(i, 0, it); return n;
    });
    setDragI(null);
  }

  function frameSize() {
    const f = FRAMES.find((x) => x.id === frame);
    return f && f.w ? { width: f.w, height: f.h } : {};
  }

  async function doAiScene() {
    if (!aiNar.trim()) return addLog("⚠ Cảnh AI cần lời đọc.");
    setBusy(true); addLog("🎨 Đang dựng cảnh AI…");
    try {
      const spec = {
        narration: aiNar.trim(), visual: aiVis.trim(),
        engine_id: defaults.engine_id, image_provider: defaults.image_provider || "pollinations",
        image_api_key: defaults.image_api_key, tts_provider: defaults.tts_provider || "edge",
        tts_voice: defaults.tts_voice, tts_api_key: defaults.tts_api_key,
        transitions: transition !== "cut", ...frameSize(),
      };
      const p = await aiSceneClip(spec, addLog, sig?.());
      setClips((c) => [...c, { id: _newId(), path: p, type: "ai", mute: false }]);
      setAiNar(""); setAiVis(""); setShowAi(false);
      addLog("✅ Đã thêm cảnh AI vào danh sách.");
    } catch (e) { if (e.name !== "AbortError") addLog("❌ " + e.message); } finally { setBusy(false); }
  }

  async function doCombine() {
    if (clips.length < 1) return addLog("⚠ Chưa có clip nào.");
    let op = outPath;
    if (!op) {
      op = await pickSave("video_ghep.mp4", [{ name: "Video", extensions: ["mp4"] }]);
      if (!op) return addLog("⚠ Đã huỷ chọn nơi lưu — chưa ghép.");
      setOutPath(op);
    }
    setBusy(true); setLog([]); addLog("🎬 Bắt đầu ghép " + clips.length + " clip…");
    try {
      const spec = {
        clips: clips.map((c) => ({ path: c.path, mute: c.mute })),
        transition, out_path: op || undefined, bgm: bgm || undefined,
        ...frameSize(),
      };
      const o = await combineVideos(spec, addLog, sig?.());
      setResult(o); addLog("✅ Xong: " + o);
    } catch (e) { if (e.name !== "AbortError") addLog("❌ " + e.message); } finally { setBusy(false); }
  }

  return (
    <>
      <section className="card">
        <div className="flex items-center justify-between mb-1">
          <div className="lbl !mb-0">🎞️ Ghép &amp; kết hợp video</div>
          <div className="flex gap-2">
            <button className="btn-ghost text-xs" onClick={addClips} disabled={busy}>＋ Thêm clip</button>
            <button className="btn-ghost text-xs" onClick={() => setShowAi((v) => !v)} disabled={busy}>✨ Chèn cảnh AI</button>
            {result && <button className="btn-ghost text-xs" onClick={addPastedClip} disabled={busy}>＋ Thêm video vừa ghép/dựng</button>}
          </div>
        </div>
        <p className="text-[11px] text-slate-500 mb-3">
          Thêm video AI, clip quay thật hoặc cảnh AI mới → sắp xếp (kéo-thả) → ghép thành 1 video. Rồi mở sang tab <b className="text-slate-300">Video có sẵn</b> để lồng tiếng / hậu kỳ.
        </p>

        {showAi && (
          <div className="rounded-xl border border-brand-500/30 bg-brand-600/5 p-3 mb-3 space-y-2">
            <div className="text-xs text-slate-300">Cảnh AI mới (ảnh sinh từ mô tả + giọng đọc):</div>
            <textarea rows={2} className="inp py-2" value={aiNar} onChange={(e) => setAiNar(e.target.value)} placeholder="Lời đọc tiếng Việt cho cảnh…" />
            <input className="inp py-1.5 text-xs text-slate-400" value={aiVis} onChange={(e) => setAiVis(e.target.value)} placeholder="Mô tả hình (tiếng Anh) — vd: a calm sunrise over mountains, cinematic" />
            <div className="flex gap-2">
              <button className="btn-brand text-xs" onClick={doAiScene} disabled={busy || !aiNar.trim()}>🎨 Dựng &amp; thêm</button>
              <button className="btn-ghost text-xs" onClick={() => setShowAi(false)}>Đóng</button>
            </div>
          </div>
        )}

        {clips.length === 0 ? (
          <div className="text-sm text-slate-500 py-4 text-center border border-dashed border-white/10 rounded-xl">
            Chưa có clip. Bấm <b className="text-slate-300">＋ Thêm clip</b> hoặc <b className="text-slate-300">✨ Chèn cảnh AI</b>.
          </div>
        ) : (
          <div className="space-y-1.5">
            {clips.map((c, i) => (
              <div key={c.id} draggable onDragStart={() => setDragI(i)}
                onDragOver={(e) => e.preventDefault()} onDrop={() => onDrop(i)}
                className="flex items-center gap-2 rounded-xl border border-white/5 bg-ink-900/60 px-3 py-2">
                <span className="cursor-grab text-slate-600 select-none">⠿</span>
                <span className="text-xs font-mono text-slate-500 w-5">{i + 1}</span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded ${c.type === "ai" ? "bg-brand-600/20 text-brand-300" : "bg-ink-700 text-slate-400"}`}>{c.type === "ai" ? "AI" : "clip"}</span>
                <span className="flex-1 text-sm text-slate-300 truncate" title={c.path}>{short(c.path)}</span>
                <button className={`text-xs px-1.5 ${c.mute ? "text-red-400" : "text-slate-500"}`} title="Tắt/bật tiếng gốc" onClick={() => toggleMute(c.id)}>{c.mute ? "🔇" : "🔊"}</button>
                <button className="text-slate-500 hover:text-slate-200 text-xs" onClick={() => move(i, -1)} disabled={i === 0}>▲</button>
                <button className="text-slate-500 hover:text-slate-200 text-xs" onClick={() => move(i, 1)} disabled={i === clips.length - 1}>▼</button>
                <button className="text-red-400 hover:text-red-300 text-sm" onClick={() => remove(c.id)}>✕</button>
              </div>
            ))}
          </div>
        )}

        <div className="grid sm:grid-cols-3 gap-3 mt-4">
          <div>
            <div className="lbl">Chuyển cảnh</div>
            <select className="inp" value={transition} onChange={(e) => setTransition(e.target.value)}>
              <option value="cut">Cắt thẳng (nhanh)</option>
              <option value="fade">Mờ chồng (crossfade)</option>
            </select>
          </div>
          <div>
            <div className="lbl">Khung hình</div>
            <select className="inp" value={frame} onChange={(e) => setFrame(e.target.value)}>
              {FRAMES.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </div>
          <div>
            <div className="lbl">Nhạc nền (tuỳ chọn)</div>
            <div className="flex gap-1.5">
              <input className="inp text-xs" value={bgm} onChange={(e) => setBgm(e.target.value)} placeholder="…mp3" />
              <button className="btn-ghost text-xs whitespace-nowrap" onClick={async () => { const p = await pickOpen([{ name: "Nhạc", extensions: ["mp3", "wav", "m4a", "aac", "ogg"] }]); if (p) setBgm(p); }}>Chọn</button>
              {bgm && <button className="btn-ghost text-xs" onClick={() => setBgm("")}>✕</button>}
            </div>
          </div>
        </div>

        <div className="flex gap-2 mt-3">
          <input className="inp" value={outPath} onChange={(e) => setOutPath(e.target.value)} placeholder="Nơi lưu video ghép (.mp4) — để trống sẽ hỏi khi ghép" />
          <button className="btn-ghost whitespace-nowrap" onClick={async () => { const p = await pickSave(outPath || "video_ghep.mp4", [{ name: "Video", extensions: ["mp4"] }]); if (p) setOutPath(p); }}>Chọn…</button>
        </div>
        <button className="btn-brand w-full py-3 mt-3" onClick={doCombine} disabled={busy || clips.length === 0}>
          {busy ? "⏳ Đang xử lý…" : `🎬  Ghép ${clips.length || ""} clip thành 1 video`}
        </button>
      </section>

      {log.length > 0 && (
        <section className="card">
          <div className="lbl">Nhật ký</div>
          <div className="h-24 overflow-auto rounded-xl bg-ink-950/70 border border-white/5 p-3 text-xs font-mono text-slate-300 space-y-0.5">
            {log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
        </section>
      )}

      {result && (
        <section className="card">
          <div className="flex items-center justify-between mb-2">
            <div className="lbl !mb-0">Xem lại</div>
            <button className="btn-brand text-xs" onClick={() => onSendToEdit && onSendToEdit(result)}>✂️ Mở để lồng tiếng / hậu kỳ</button>
          </div>
          <video key={result} src={mediaUrl(result)} controls className="w-full max-h-[420px] rounded-xl bg-black" />
        </section>
      )}
    </>
  );
}
