import React, { useEffect, useRef, useState } from "react";
import {
  getConfig,
  getVoices,
  pickOpen,
  pickSave,
  previewVoice,
  saveConfig,
  startDownload,
  startPrepare,
  startSynthesize,
  trackJob,
  openExternal,
  loginGemini,
  loginYoutube,
  batchAdd,
  expandUrl,
  getPresets,
  savePreset,
  deletePreset,
  modelsStatus,
  modelsDownload,
  getVoiceProStatus,
  startVoiceProCaptcha,
  startVoiceProMinimax,
} from "./api.js";
import ScriptModal from "./ScriptModal.jsx";
import TimelineEditor from "./TimelineEditor.jsx";
import DownloadPanel from "./DownloadPanel.jsx";
import AiStudioPanel from "./AiStudioPanel.jsx";
import CondensePanel from "./CondensePanel.jsx";
import VeoDramaPanel from "./VeoDramaPanel.jsx";
import QueuePanel from "./QueuePanel.jsx";
import EditorPanel from "./EditorPanel.jsx";
import VoiceStudioPanel from "./VoiceStudioPanel.jsx";
import logo from "./logo.png";

const MODES = [
  { id: "recap", label: "Recap phim / Tóm tắt",
    hint: "App nghe cả phim → AI chọn cảnh chính + viết lời review → cắt ghép thành video recap ngắn có giọng kể mới (kiểu Revo)." },
  { id: "narrate", label: "Thuyết minh / Kể lại",
    hint: "App nghe video → AI viết kịch bản thuyết minh mới → đọc thành giọng." },
  { id: "dub", label: "Lồng tiếng dịch",
    hint: "Nhận diện lời gốc → dịch → đọc lại, khớp thời gian từng câu." },
  { id: "subtitle", label: "Đọc phụ đề / kịch bản",
    hint: "Bạn đưa .srt/.vtt hoặc dán kịch bản — app đọc & ghép vào video." },
];
// Tất cả cách xử lý VIDEO CÓ SẴN gom về một tab (recap/thuyết minh/lồng tiếng/phụ đề).
const MODES_BY_SECTION = {
  recap: MODES,
};

// Ngôn ngữ ĐÍCH của lời đọc. `code` dùng để LỌC giọng TTS cho khớp (tránh giọng
// Việt đọc lời tiếng Anh); `label` là tên gửi cho LLM để viết đúng ngôn ngữ.
const LANGS = [
  { code: "vi", label: "Tiếng Việt" },
  { code: "en", label: "English" },
  { code: "zh", label: "Tiếng Trung" },
  { code: "ja", label: "Tiếng Nhật" },
];
const langCode = (label) => (LANGS.find((l) => l.label === label) || {}).code || "";

// Nguồn video: tách nhiều dòng/nhiều link (mỗi dòng hoặc phẩy = 1 nguồn).
const parseSources = (text) =>
  (text || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
// Đoán link KÊNH/PLAYLIST (nạp nhiều video) vs link video đơn.
const isChannelLike = (u) =>
  /youtube\.com\/(@|channel\/|c\/|user\/|playlist)|[?&]list=|tiktok\.com\/@[^/]+\/?(\?|$)|douyin\.com\/user\//i.test(u || "");
const PROVIDERS = [
  { id: "kokoro", label: "Kokoro — Miễn phí, chạy máy (khuyên dùng)" },
  { id: "edge", label: "Edge — Miễn phí (Microsoft Azure)" },
  { id: "elevenlabs", label: "ElevenLabs — Trả phí (chất lượng cao nhất)" },
  { id: "minimax", label: "MiniMax — Trả phí (giọng siêu tự nhiên, đọc truyện)" },
  { id: "openai", label: "OpenAI — Trả phí" },
  { id: "vixtts", label: "viXTTS — Clone giọng Việt (offline)" },
];
const VIDEO_FILTER = [{ name: "Video", extensions: ["mp4", "mkv", "mov", "avi", "webm"] }];
const SUB_FILTER = [{ name: "Phụ đề", extensions: ["srt", "vtt"] }];

// Nhóm chức năng ở thanh bên (kiểu Revo)
const NAV = [
  { id: "aistudio", icon: "🎬", label: "AI Studio", sub: "Tạo & dựng video AI" },
  { id: "veo", icon: "🎭", label: "Kịch bản Veo", sub: "Nhân vật + prompt Flow" },
  { id: "recap", icon: "🎞️", label: "Video có sẵn", sub: "Recap · thuyết minh · lồng tiếng · phụ đề" },
  { id: "condense", icon: "🎞", label: "Recap dài", sub: "Video dài → clip ngắn viral" },
  { id: "download", icon: "⬇️", label: "Tải video", sub: "YouTube/TikTok/Douyin" },
  { id: "queue", icon: "📋", label: "Hàng đợi", sub: "Dựng nhiều video" },
  { id: "voices", icon: "🔊", label: "Giọng nói", sub: "Chọn & nghe thử" },
  { id: "settings", icon: "⚙️", label: "Cài đặt", sub: "API & tùy chọn" },
];
const SETTINGS_TABS = [
  { id: "ai", label: "AI Dịch & Viết" },
  { id: "voice", label: "Giọng nói" },
  { id: "chung", label: "Chung" },
];

export default function App() {
  const [video, setVideo] = useState("");
  const [out, setOut] = useState("");
  const [mode, setMode] = useState("narrate");

  // mode fields
  const [style, setStyle] = useState("kể lại hấp dẫn, ngắn gọn, giọng thuyết minh phim");
  const [narLang, setNarLang] = useState("Tiếng Việt");
  // recap
  const [recapMin, setRecapMin] = useState(8);
  const [recapSources, setRecapSources] = useState([]);   // nhiều tập -> 1 recap
  const [recapStyle, setRecapStyle] = useState("kể chuyện lôi cuốn, giọng review phim, có cao trào");
  const [recapMix, setRecapMix] = useState("replace");
  const [conformMode, setConformMode] = useState(true);
  const [conformMethod, setConformMethod] = useState("piecewise");
  const [globalSpeedup, setGlobalSpeedup] = useState(0);
  const [recapSub, setRecapSub] = useState(false);
  const [dubLang, setDubLang] = useState("Tiếng Việt");
  const [srcLang, setSrcLang] = useState("");
  const [dubKeepGaps, setDubKeepGaps] = useState(true);
  const [dubKeepTiming, setDubKeepTiming] = useState(true);
  const [separateAudio, setSeparateAudio] = useState(false);
  const [removeHardsub, setRemoveHardsub] = useState(false);
  const [subtitleBurn, setSubtitleBurn] = useState("none");
  const [genre, setGenre] = useState("");
  const [autoCast, setAutoCast] = useState(false);
  const [maxSpeakers, setMaxSpeakers] = useState(4);
  const [castMethod, setCastMethod] = useState("llm");
  // hậu kỳ (editor): nhạc nền, màu, hiệu ứng, phụ đề, bản quyền, bộ trộn
  const [post, setPost] = useState({
    bgm: "", bgm_volume: 0.12, voiceover_volume: 1.0, original_audio_volume: 0.15,
    color_grade: { brightness: 0, contrast: 0, saturation: 0, temperature: 0, gamma: 0 },
    effects: { vignette: 0, grain: 0, sharpen: 0, blur: 0, letterbox: "none", fade_in_ms: 0, fade_out_ms: 0 },
    subtitle_style: { font_size: 24, text_color: "#FFFFFF", outline_color: "#000000", position: "bottom" },
    originality: { flip: false, strip_metadata: false },
  });
  const [subFile, setSubFile] = useState("");
  const [subText, setSubText] = useState("");

  // tts — mặc định Edge-TTS: miễn phí hoàn toàn, không cần API key, nhiều giọng Việt.
  // ElevenLabs/MiniMax cần nhập API key trong Cài đặt để sử dụng.
  const [provider, setProvider] = useState("edge");
  const [voices, setVoices] = useState([]);
  const [voice, setVoice] = useState("");
  const [rate, setRate] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewText, setPreviewText] = useState(
    "Xin chào, đây là giọng đọc thử của VoiceStudio.");

  // mixing + keys
  const [mix, setMix] = useState("duck");
  const [llm, setLlm] = useState("gemini");
  const [keys, setKeys] = useState({ gemini_key: "", openai_key: "", elevenlabs_key: "",
    minimax_key: "", minimax_group_id: "",
    gemini_web_psid: "", gemini_web_psidts: "", deepseek_key: "" });
  const [whisper, setWhisper] = useState("small");

  const [section, setSection] = useState("recap"); // nhóm chức năng đang mở
  const [settingsTab, setSettingsTab] = useState("ai");
  const [previewScript, setPreviewScript] = useState(true);
  const [stage, setStage] = useState("idle"); // idle|download|prepare|preview|synth|done|error
  const [geminiLogin, setGeminiLogin] = useState("");   // trạng thái đăng nhập Google
  const [youtubeLogin, setYoutubeLogin] = useState(""); // cookie tải video YouTube
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState([]);
  const [modal, setModal] = useState(null); // {prepared, job}
  const [presets, setPresets] = useState([]);
  const [presetName, setPresetName] = useState("");   // preset đang chọn để áp
  const [newPresetName, setNewPresetName] = useState(""); // tên khi lưu preset mới
  const [modelInfo, setModelInfo] = useState(null);   // trạng thái model viXTTS
  const [modelBusy, setModelBusy] = useState(false);
  const [voicePro, setVoicePro] = useState(null);
  const [voiceProMsg, setVoiceProMsg] = useState("");
  const audioRef = useRef(null);
  const logRef = useRef(null);
  const abortRef = useRef(null);

  const refreshVoicePro = () => {
    getVoiceProStatus().then(setVoicePro).catch(() => {});
  };

  useEffect(() => {
    refreshVoicePro();
    const t = setInterval(refreshVoicePro, 3000);
    return () => clearInterval(t);
  }, []);

  // Dọn SSE khi App bị unmount hoặc khi bắt đầu job mới.
  useEffect(() => () => abortRef.current?.abort(), []);
  function newJobSignal() {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    return ac.signal;
  }

  // Blob URL của audio preview phải được thu hồi cả khi component bị unmount.
  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  useEffect(() => {
    getConfig().then((c) => {
      setKeys({
        gemini_key: c.gemini_key || "",
        openai_key: c.openai_key || "",
        elevenlabs_key: c.elevenlabs_key || "",
        minimax_key: c.minimax_key || "",
        minimax_group_id: c.minimax_group_id || "",
        gemini_web_psid: c.gemini_web_psid || "",
        gemini_web_psidts: c.gemini_web_psidts || "",
        deepseek_key: c.deepseek_key || "",
      });
      if (c.llm_provider) setLlm(c.llm_provider);
    }).catch(() => {});
    getPresets().then(setPresets).catch(() => {});
    modelsStatus().then(setModelInfo).catch(() => {});
  }, []);

  // Ngôn ngữ lời sẽ ĐỌC: dub -> ngôn ngữ dịch sang; recap/thuyết minh -> lời kể.
  const targetLang = mode === "dub" ? dubLang : narLang;
  const voiceLang = langCode(targetLang);

  useEffect(() => {
    // Lọc giọng theo NGÔN NGỮ đích: chọn English -> chỉ hiện giọng Anh
    // (trước đây Edge khoá cứng giọng Việt nên không lồng tiếng Anh được).
    let stale = false; // bỏ response về muộn khi đổi provider/ngôn ngữ nhanh
    getVoices(provider, voiceLang).then((vs) => {
      if (stale) return;
      setVoices(vs);
      // Giữ giọng đang chọn nếu còn hợp lệ (để áp preset không bị effect này ghi đè);
      // chỉ về giọng đầu khi giọng cũ không hợp nhà cung cấp/ngôn ngữ mới.
      setVoice((cur) => (vs.some((v) => v.id === cur) ? cur : (vs[0]?.id || "")));
    }).catch(() => { if (!stale) setVoices([]); });
    return () => { stale = true; };
  }, [provider, voiceLang]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  // Khi vào tab Video có sẵn, đảm bảo mode đang chọn hợp lệ
  useEffect(() => {
    const allowed = MODES_BY_SECTION[section];
    if (allowed && !allowed.some((m) => m.id === mode)) setMode(allowed[0].id);
  }, [section]); // eslint-disable-line react-hooks/exhaustive-deps

  const addLog = (m) => setLog((p) => [...p.slice(-400), m]); // giới hạn log, job dài không phình RAM

  function resolveOutPath(target, src, isUrl) {
    const trimmed = (target || "").trim();
    const baseName = (isUrl ? "video" : (src || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "")) + "_voicestudio.mp4";
    if (!trimmed) {
      return isUrl ? "" : (src ? src.replace(/\.[^.]+$/, "") + "_voicestudio.mp4" : "");
    }
    // Nếu là thư mục (kết thúc bằng / hoặc \ hoặc không có đuôi .mp4) -> ghép tên video vào thư mục đó
    if (trimmed.endsWith("/") || trimmed.endsWith("\\") || !trimmed.toLowerCase().endsWith(".mp4")) {
      const sep = trimmed.includes("/") ? "/" : "\\";
      return trimmed.replace(/[\\/]+$/, "") + sep + baseName;
    }
    return trimmed;
  }

  async function browseVideo() {
    const p = await pickOpen(VIDEO_FILTER);
    if (!p) return;
    // Thêm file thành 1 dòng (cùng danh sách với các link đã dán).
    setVideo((v) => {
      const cur = (v || "").trim();
      return cur ? cur + "\n" + p : p;
    });
  }
  async function browseOutDir() {
    const p = await pickFolder();
    if (p) setOut(p);
  }
  async function browseOutFile() {
    const p = await pickSave(out || "video_voicestudio.mp4", [{ name: "Video", extensions: ["mp4"] }]);
    if (p) setOut(p);
  }
  async function browseSub() {
    const p = await pickOpen(SUB_FILTER);
    if (p) setSubFile(p);
  }
  async function browseBgm() {
    const p = await pickOpen([{ name: "Âm thanh", extensions: ["mp3", "wav", "m4a", "aac", "ogg"] }]);
    if (p) setPost((v) => ({ ...v, bgm: p }));
  }

  function ttsApiKey() {
    if (provider === "openai") return keys.openai_key;
    if (provider === "elevenlabs") return keys.elevenlabs_key;
    if (provider === "minimax") return keys.minimax_key;
    return null;
  }

  // Khóa LLM: gemini_web đóng gói 2 cookie () thay cho API key.
  function llmKey() {
    if (llm === "gemini_web")
      return keys.gemini_web_psid
        ? keys.gemini_web_psid + String.fromCharCode(31) + (keys.gemini_web_psidts || "")
        : "";
    if (llm === "openai") return keys.openai_key;
    if (llm === "deepseek") return keys.deepseek_key;
    return keys.gemini_key;
  }

  async function doPreview() {
    if (provider === "openai" && !ttsApiKey()) {
      addLog("⚠ Giọng OpenAI cần API key (mục Cài đặt).");
      return;
    }
    setPreviewing(true);
    addLog("Đang tạo giọng thử…");
    try {
      const url = await previewVoice({
        provider, voice, rate: `${rate >= 0 ? "+" : ""}${rate}%`,
        api_key: ttsApiKey(),
        text: previewText.trim() || undefined,
      });
      // audio element có autoPlay + controls; đặt src là tự phát,
      // nếu trình duyệt chặn tự phát thì người dùng bấm nút play.
      setPreviewUrl((prev) => { if (prev) URL.revokeObjectURL(prev); return url; });
      addLog("▶ Đã tạo xong. Nếu không tự phát, bấm nút play trên thanh audio.");
    } catch (e) { addLog("❌ Nghe thử lỗi: " + e.message); }
    finally { setPreviewing(false); }
  }

  async function persistKeys() {
    await saveConfig({ ...keys, llm_provider: llm });
    addLog("💾 Đã lưu cài đặt.");
  }

  async function downloadModel() {
    setModelBusy(true);
    addLog("⬇ Bắt đầu tải model viXTTS (~1.8GB)…");
    try {
      const { job_id } = await modelsDownload();
      await trackJob(job_id, addLog, newJobSignal());
      const st = await modelsStatus();
      setModelInfo(st);
      addLog("✅ Tải model xong.");
    } catch (e) { addLog("❌ Tải model lỗi: " + e.message); }
    finally { setModelBusy(false); }
  }

  function buildJob() {
    const job = {
      video_path: video, out_path: out, mode,
      tts_provider: provider, tts_voice: voice,
      tts_rate: `${rate >= 0 ? "+" : ""}${rate}%`, tts_api_key: ttsApiKey(),
      llm_provider: llm,
      llm_api_key: llmKey(),
      whisper_model: whisper, mix_mode: mix,
      background_music: post.bgm, bgm_volume: post.bgm_volume,
      voiceover_volume: post.voiceover_volume, original_audio_volume: post.original_audio_volume,
      color_grade: post.color_grade, effects: post.effects,
      subtitle_style: post.subtitle_style, originality: post.originality,
      remove_hardsub: removeHardsub
        ? { enabled: true, mode: "crop_pad", band_frac: 0.14 } : {},
    };
    if (mode === "recap") {
      job.recap_style = recapStyle;
      job.recap_minutes = Number(recapMin) || 8;
      job.recap_sources = recapSources;
      job.target_lang = narLang;
      job.mix_mode = recapMix;      // recap: thay tiếng gốc, hoặc giữ nhỏ dưới giọng kể
      job.conform_mode = conformMode;
      job.conform_method = conformMethod;
      job.global_speedup = Number(globalSpeedup) || 0;
      job.subtitle_burn = recapSub ? "translated" : "none";
    } else if (mode === "narrate") { job.narrate_style = style; job.target_lang = narLang; }
    else if (mode === "dub") {
      job.target_lang = dubLang;
      job.source_lang = srcLang || null;
      job.genre = genre;
      job.conform_mode = conformMode;
      job.conform_method = conformMethod;
      job.global_speedup = Number(globalSpeedup) || 0;
      job.dub_keep_gaps = dubKeepGaps;
      job.dub_keep_timing = dubKeepTiming;
      job.separate_audio = separateAudio;
      job.subtitle_burn = subtitleBurn;
      job.auto_cast = autoCast;
      job.cast_method = castMethod;
      job.max_speakers = Number(maxSpeakers) || 4;
      job.cast = {};
    } else if (mode === "subtitle") {
      if (subFile) job.subtitle_path = subFile;
      else if (subText.trim()) job.script_text = subText.trim();
    }
    return job;
  }

  // ---- Preset cấu hình: chụp/áp toàn bộ thiết lập (KHÔNG gồm khoá bí mật &
  // đường dẫn file — những thứ riêng theo từng video). ----
  const SETTINGS = {
    section: [section, setSection], mode: [mode, setMode],
    style: [style, setStyle], narLang: [narLang, setNarLang],
    recapMin: [recapMin, setRecapMin], recapStyle: [recapStyle, setRecapStyle],
    recapMix: [recapMix, setRecapMix], conformMode: [conformMode, setConformMode],
    conformMethod: [conformMethod, setConformMethod],
    globalSpeedup: [globalSpeedup, setGlobalSpeedup], recapSub: [recapSub, setRecapSub],
    dubLang: [dubLang, setDubLang], srcLang: [srcLang, setSrcLang],
    dubKeepGaps: [dubKeepGaps, setDubKeepGaps], dubKeepTiming: [dubKeepTiming, setDubKeepTiming],
    separateAudio: [separateAudio, setSeparateAudio], removeHardsub: [removeHardsub, setRemoveHardsub],
    subtitleBurn: [subtitleBurn, setSubtitleBurn], genre: [genre, setGenre],
    autoCast: [autoCast, setAutoCast], maxSpeakers: [maxSpeakers, setMaxSpeakers],
    castMethod: [castMethod, setCastMethod], post: [post, setPost],
    provider: [provider, setProvider], voice: [voice, setVoice],
    rate: [rate, setRate], mix: [mix, setMix], whisper: [whisper, setWhisper],
  };
  const collectSettings = () =>
    Object.fromEntries(Object.entries(SETTINGS).map(([k, [v]]) => [k, v]));
  const applySettings = (s) => {
    if (!s) return;
    for (const [k, [, set]] of Object.entries(SETTINGS)) if (k in s) set(s[k]);
  };

  function applyPreset() {
    const p = presets.find((x) => x.name === presetName);
    if (!p) return;
    applySettings(p.config);
    addLog(`⚙ Đã áp preset “${p.name}”.`);
  }
  async function saveCurrentPreset() {
    const name = newPresetName.trim() || presetName.trim();
    if (!name) return addLog("⚠ Nhập tên để lưu preset.");
    try {
      const { presets: list } = await savePreset(name, collectSettings());
      setPresets(list || []);
      setPresetName(name);
      setNewPresetName("");
      addLog(`💾 Đã lưu preset “${name}”.`);
    } catch (e) { addLog("❌ Lưu preset lỗi: " + e.message); }
  }
  async function removePreset() {
    if (!presetName) return;
    try {
      const { presets: list } = await deletePreset(presetName);
      setPresets(list || []);
      setPresetName("");
      addLog("🗑 Đã xoá preset.");
    } catch (e) { addLog("❌ Xoá preset lỗi: " + e.message); }
  }

  // ---- Thêm (một hoặc NHIỀU) nguồn vào HÀNG ĐỢI dựng ----
  // Nhiều link / 1 link KÊNH đều gom về hàng đợi: mỗi video = 1 mục (chạy nền,
  // thử lại theo bước). Link kênh/playlist được MỞ RỘNG thành từng video trước.
  async function addToQueue() {
    const src = parseSources(video);
    if (!src.length) return addLog("⚠ Chưa dán link hoặc chọn video.");
    if (mode === "subtitle" && !subFile && !subText.trim())
      return addLog("⚠ Chọn file phụ đề hoặc dán kịch bản trước khi thêm.");
    // Mở rộng link kênh/playlist -> danh sách video con
    const list = [];
    for (const s of src) {
      if (isChannelLike(s)) {
        addLog("🔎 Mở link kênh/playlist: " + s);
        try {
          const { urls, count } = await expandUrl(s);
          addLog(`  → ${count} video`);
          list.push(...urls);
        } catch (e) { addLog("❌ Mở kênh lỗi: " + e.message); }
      } else list.push(s);
    }
    if (!list.length) return addLog("⚠ Không có video hợp lệ để thêm.");
    const single = list.length === 1;
    const items = list.map((s) => {
      const isUrl = /^https?:\/\//i.test(s);
      const job = buildJob();
      job.video_path = s;
      job.out_path = resolveOutPath(out, s, isUrl);
      job.title = (isUrl ? s : s.split(/[\\/]/).pop()) || "(video)";
      if (job.auto_cast) job.cast = {}; // hàng đợi không xem trước → dàn giọng mặc định
      return job;
    });
    try {
      await batchAdd(items);
      addLog(`📋 Đã thêm ${items.length} video vào hàng đợi. Mở tab “Hàng đợi” để theo dõi.`);
      setSection("queue");
    } catch (e) { addLog("❌ Thêm hàng đợi lỗi: " + e.message); }
  }

  function defaultCast(prepared) {
    const seen = [];
    for (const s of prepared.segments || []) {
      const sp = (s.speaker || "").trim();
      if (sp && !seen.includes(sp)) seen.push(sp);
    }
    const c = {};
    seen.forEach((sp, i) => {
      c[sp] = { provider, voice: voices[i % Math.max(1, voices.length)]?.id || "" };
    });
    return c;
  }

  async function doGeminiLogin() {
    setGeminiLogin("Đang mở cửa sổ đăng nhập Google… hãy đăng nhập tài khoản PHỤ.");
    try {
      const r = await loginGemini();
      if (r?.ok && r.psid) {
        setKeys((k) => ({ ...k, gemini_web_psid: r.psid, gemini_web_psidts: r.psidts || "" }));
        setGeminiLogin("✓ Đã tự lấy cookie. Bấm “Lưu cài đặt” để ghi nhớ.");
      } else if (r?.cancelled) {
        setGeminiLogin("Đã đóng cửa sổ — chưa lấy được cookie.");
      } else {
        setGeminiLogin("⚠ " + (r?.error || "Không lấy được cookie, thử lại."));
      }
    } catch (e) {
      setGeminiLogin("⚠ Lỗi: " + e.message);
    }
  }

  async function doYoutubeLogin() {
    setYoutubeLogin("Đang mở YouTube… hãy đăng nhập, sau đó đóng cửa sổ.");
    try {
      const r = await loginYoutube();
      if (r?.ok && r.cookies_file) {
        await saveConfig({ youtube_cookies_file: r.cookies_file });
        setYoutubeLogin(`✓ Đã lưu ${r.count} cookie YouTube. Có thể bấm Chạy lại job lỗi.`);
      } else {
        setYoutubeLogin("⚠ " + (r?.error || "Chưa lấy được cookie YouTube."));
      }
    } catch (e) {
      setYoutubeLogin("⚠ Lỗi: " + e.message);
    }
  }

  async function onStart() {
    const srcList = parseSources(video);
    if (!srcList.length) return addLog("⚠ Chưa dán link hoặc chọn video.");
    // Nhiều nguồn / link KÊNH → không xem trước từng cái, đưa hết vào hàng đợi.
    if (srcList.length > 1 || isChannelLike(srcList[0])) return addToQueue();
    if (mode === "subtitle" && !subFile && !subText.trim())
      return addLog("⚠ Chọn file phụ đề hoặc dán kịch bản.");

    const first = srcList[0];
    const isUrl = /^https?:\/\//i.test(first);
    const plainTyped = mode === "subtitle" && !subFile && !!subText.trim();
    setRunning(true);
    setLog([]);
    try {
      // BƯỚC 1: nếu nguồn là link -> tải về trước rồi dùng file đã tải (như Revo).
      let src = first;
      if (isUrl) {
        setStage("download");
        addLog("⬇ Đang tải video từ link (bước 1/…)…");
        const { job_id } = await startDownload({
          url: src, out_dir: "", mode: "video", max_height: 1080,
        });
        const files = await trackJob(job_id, addLog, newJobSignal());
        if (!files || !files.length) throw new Error("Tải video thất bại — kiểm tra lại link.");
        src = files[0];
        setVideo(src);
        addLog("✓ Đã tải: " + src);
      }
      // File xuất: dùng của người dùng (tự ghép tên nếu là thư mục), hoặc tự suy từ nguồn.
      let outPath = resolveOutPath(out, src, isUrl);

      const job = buildJob();
      job.video_path = src;         // dùng file local (đã tải nếu là link)
      job.out_path = outPath;

      // Dán kịch bản tay: không cần chuẩn bị, đọc thẳng.
      if (plainTyped) {
        await synth(job, {
          kind: "plain", total: 0, text: job.script_text,
          segments: [], edit_translated: false,
        });
        return;
      }
      // Giai đoạn tiếp: chuẩn bị kịch bản.
      setStage("prepare");
      addLog("Đang chuẩn bị kịch bản…");
      const { job_id } = await startPrepare(job);
      const prepared = await trackJob(job_id, addLog, abortRef.current?.signal);

      if (previewScript) {
        setRunning(false);
        setStage("preview");
        setModal({ prepared, job });     // chờ người dùng xem/sửa
      } else {
        // Không xem trước nhưng có phân vai: tự dựng dàn giọng mặc định
        // (chia vòng các giọng có sẵn cho từng nhân vật) để đa giọng vẫn chạy.
        if (job.auto_cast) job.cast = defaultCast(prepared);
        await synth(job, prepared);
      }
    } catch (e) {
      addLog("❌ " + e.message);
      setStage("error");
      setRunning(false);
    }
  }

  async function onModalConfirm(edited) {
    const job = {
      ...modal.job,
      cast: edited.cast || modal.job.cast || {},
      original_audio_regions: edited.original_audio_regions || modal.job.original_audio_regions || [],
    };
    setModal(null);
    setRunning(true);
    try { await synth(job, edited); }
    catch (e) { addLog("❌ " + e.message); setStage("error"); setRunning(false); }
  }

  async function synth(job, prepared) {
    setStage("synth");
    addLog("Đang đọc & ghép video…");
    const { job_id } = await startSynthesize(job, prepared);
    const outPath = await trackJob(job_id, addLog, newJobSignal());
    addLog("✅ Xong: " + outPath);
    setStage("done");
    setRunning(false);
  }

  const activeMode = MODES.find((m) => m.id === mode);
  const cur = NAV.find((n) => n.id === section) || NAV[0];
  const sources = parseSources(video);
  // "hàng loạt": nhiều nguồn, hoặc 1 link kênh (sẽ mở rộng thành nhiều video).
  const multiSource = sources.length > 1 || (sources.length === 1 && isChannelLike(sources[0]));

  // Card chọn giọng + nghe thử (dùng chung cho Lồng tiếng & Giọng nói)
  const voiceCard = (
    <section className="card">
      <div className="lbl">Giọng đọc (TTS)</div>
      <Field label="Nhà cung cấp">
        <select className="inp" value={provider} onChange={(e) => setProvider(e.target.value)}>
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </Field>
      <Field label="Giọng">
        <div className="flex gap-2">
          <select className="inp" value={voice} onChange={(e) => setVoice(e.target.value)}>
            {voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
          <button className="btn-ghost whitespace-nowrap" onClick={doPreview} disabled={previewing}>
            {previewing ? "⏳" : "🔊"} Nghe thử
          </button>
        </div>
        {provider === "kokoro" && (
          <p className="text-[11px] text-slate-400 mt-1.5">
            💡 14 giọng <b>vi_*</b> tiếng Việt: chạy offline, <b>nhanh</b>, thanh điệu
            <b> chuẩn</b>. Lựa chọn tốt nhất cho tiếng Việt.
          </p>
        )}
        {provider === "vixtts" && (
          <p className="text-[11px] text-slate-400 mt-1.5">
            🎙️ Clone giọng từ file mẫu (có sẵn <b>Adam</b>), tự nhận diện Anh/Việt.
            Thêm giọng: bỏ audio 10-20s vào
            <code className="text-slate-300"> models/viXTTS/refs/</code>. Chậm (CPU).
          </p>
        )}
        {provider === "elevenlabs" && (
          <div className="mt-2 space-y-1.5 bg-ink-800/60 p-2.5 rounded-lg border border-white/5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-emerald-300">
                ✨ No-API: {voicePro?.captcha?.has_auth_token ? `✓ Đã đăng nhập (${voicePro.captcha.expires_in}s)` : voicePro?.captcha?.has_token ? `✓ Có CAPTCHA token (${voicePro.captcha.expires_in}s)` : (voicePro?.captcha?.running ? "⏳ Đang xác thực..." : voicePro?.captcha?.has_saved_login ? "✓ Đã lưu phiên" : "Chưa đăng nhập")}
              </span>
              <button
                type="button"
                className="text-[11px] text-brand-300 hover:text-brand-200 underline"
                onClick={() => {
                  addLog("⏳ Đang xác thực phiên đăng nhập ElevenLabs…");
                  startVoiceProCaptcha()
                    .then(() => {
                      addLog("✅ Camoufox đang mở — app sẽ lưu và tự gia hạn phiên đăng nhập.");
                      refreshVoicePro();
                    })
                    .catch((e) => addLog("❌ Lỗi: " + e.message));
                }}
              >
                🔐 Xác thực phiên
              </button>
            </div>
            <p className="text-[10px] text-slate-400">
              {voicePro?.captcha?.has_saved_login
                ? "Phiên đăng nhập đã lưu; app sẽ tự gia hạn và dùng trực tiếp khi tạo giọng."
                : "Đăng nhập một lần bằng Camoufox để lưu phiên và dùng ElevenLabs No-API."}
            </p>
          </div>
        )}
        {provider === "minimax" && (
          <div className="mt-2 space-y-1.5 bg-ink-800/60 p-2.5 rounded-lg border border-white/5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-emerald-300">
                ✨ No-API: {voicePro?.minimax_scraper?.has_token ? "✓ Đã đăng nhập" : "Chưa có session"}
              </span>
              <button
                type="button"
                className="text-[11px] text-brand-300 hover:text-brand-200 underline"
                onClick={() => {
                  addLog("⏳ Đang mở cửa sổ đăng nhập MiniMax Web…");
                  startVoiceProMinimax()
                    .then(() => {
                      addLog("✅ Đã mở trình duyệt đăng nhập MiniMax.");
                      refreshVoicePro();
                    })
                    .catch((e) => addLog("❌ Lỗi: " + e.message));
                }}
              >
                🌐 Đăng nhập MiniMax
              </button>
            </div>
            <p className="text-[10px] text-slate-400">
              Giọng đọc siêu tự nhiên, truyền cảm số 1 Châu Á cho đọc truyện & review phim.
            </p>
          </div>
        )}
      </Field>
      <Field label="Nội dung lồng thử">
        <textarea className="inp min-h-[70px]" value={previewText}
          onChange={(e) => setPreviewText(e.target.value)}
          placeholder="Gõ nội dung muốn nghe thử bằng giọng đang chọn…" />
        <div className="flex justify-end mt-2">
          <button className="btn-brand" onClick={doPreview} disabled={previewing}>
            {previewing ? "⏳ Đang tạo…" : "🔊 Lồng thử nội dung"}
          </button>
        </div>
      </Field>
      <Field label={`Tốc độ: ${rate >= 0 ? "+" : ""}${rate}%`}>
        <input type="range" min={-50} max={50} value={rate} className="w-full accent-brand-500"
          onChange={(e) => setRate(Number(e.target.value))} />
      </Field>
      {previewUrl && (
        <audio ref={audioRef} src={previewUrl} controls autoPlay className="w-full mt-1 h-9" />
      )}
    </section>
  );

  return (
    <div className="h-screen flex">
      {/* ===== Thanh bên (nhóm chức năng) ===== */}
      <aside className="w-56 shrink-0 flex flex-col border-r border-white/5 bg-ink-900/40">
        <div className="px-4 py-4 flex items-center gap-2.5 border-b border-white/5">
          <img src={logo} alt="VoiceStudio" className="w-9 h-9 rounded-xl shadow-glow" />
          <div className="leading-tight">
            <div className="font-semibold text-slate-100 text-sm">VoiceStudio</div>
            <div className="text-[10px] text-slate-500">Lồng tiếng &amp; tạo video</div>
          </div>
        </div>
        <nav className="p-2 space-y-1 flex-1 overflow-auto">
          {NAV.map((n) => (
            <button key={n.id} onClick={() => setSection(n.id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition ${
                section === n.id
                  ? "bg-brand-600/20 border border-brand-500/30"
                  : "border border-transparent hover:bg-ink-800"}`}>
              <span className="text-lg">{n.icon}</span>
              <span className="min-w-0">
                <span className={`block text-sm ${section === n.id ? "text-slate-100" : "text-slate-300"}`}>{n.label}</span>
                <span className="block text-[10px] text-slate-500 truncate">{n.sub}</span>
              </span>
            </button>
          ))}
        </nav>
      </aside>

      {/* ===== Khu nội dung ===== */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="px-7 py-4 border-b border-white/5">
          <div className="text-lg font-semibold text-slate-100 flex items-center gap-2">
            <span>{cur.icon}</span> {cur.label}
          </div>
          <div className="text-xs text-slate-400">{cur.sub}</div>
        </header>

        {/* --- AI Studio --- */}
        {section === "veo" && (
          <main className="flex-1 overflow-auto"><VeoDramaPanel /></main>
        )}
        {section === "aistudio" && (
          <main className="flex-1 overflow-auto"><AiStudioPanel onSendToEdit={(f) => {
            setVideo(f);
            if (!out) setOut(f.replace(/\.[^.]+$/, "") + "_edit.mp4");
            setMode("dub");
            setSection("recap");
            addLog("Đã đưa video AI sang lồng tiếng/biên tập: " + f.split(/[\\/]/).pop());
          }} /></main>
        )}

        {/* --- Recap video dài -> clip ngắn --- */}
        {section === "condense" && (
          <main className="flex-1 overflow-auto p-7">
            <div className="max-w-3xl"><CondensePanel /></div>
          </main>
        )}

        {/* --- Hàng đợi --- */}
        {section === "queue" && (
          <main className="flex-1 overflow-auto"><QueuePanel /></main>
        )}

        {/* --- Tải video --- */}
        {section === "download" && (
          <main className="flex-1 overflow-auto p-7">
            <div className="max-w-3xl">
              <DownloadPanel onUseVideo={(f) => {
                setVideo(f);
                if (!out) setOut(f.replace(/\.[^.]+$/, "") + "_voicestudio.mp4");
                setSection("recap");
                addLog("Đã nạp video vào tab Video có sẵn: " + f.split(/[\\/]/).pop());
              }} />
            </div>
          </main>
        )}

        {/* --- Giọng nói (Studio TTS đa engine) --- */}
        {section === "voices" && (
          <main className="flex-1 overflow-auto">
            <VoiceStudioPanel onUseInProject={(txt) => {
              setSubText(txt);
              setMode("subtitle");
              setSection("recap");
              addLog("Đã chuyển văn bản sang tab Video có sẵn.");
            }} />
          </main>
        )}

        {/* --- Video có sẵn: recap / thuyết minh / lồng tiếng / phụ đề (chung một bộ máy) --- */}
        {section === "recap" && (
          <>
            <PipelineStrip stage={stage} lastLog={log[log.length - 1]} />
            <main className="flex-1 p-7 grid grid-cols-1 lg:grid-cols-5 gap-5 overflow-auto">
              <div className="lg:col-span-3 space-y-4">

                {/* PRESET: lưu/áp bộ thiết lập cho từng kênh */}
                <div className="card !py-2.5 flex items-center gap-2 flex-wrap">
                  <span className="lbl !mb-0 text-[11px] whitespace-nowrap">⚙ Preset kênh</span>
                  <select className="inp !py-1.5 text-sm flex-1 min-w-[140px]" value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}>
                    <option value="">— Chọn preset để áp —</option>
                    {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                  </select>
                  <button className="btn-ghost text-xs px-3 py-1.5" disabled={!presetName}
                    onClick={applyPreset}>Áp dụng</button>
                  {presetName && (
                    <button className="btn-ghost text-xs px-3 py-1.5 text-red-300"
                      onClick={removePreset}>🗑</button>
                  )}
                  <span className="w-px h-6 bg-white/10" />
                  <input className="inp !py-1.5 text-sm w-[130px]" value={newPresetName}
                    onChange={(e) => setNewPresetName(e.target.value)}
                    placeholder="Tên preset mới…" />
                  <button className="btn-ghost text-xs px-3 py-1.5" onClick={saveCurrentPreset}>💾 Lưu</button>
                </div>

                {/* 1 · NGUỒN & NGÔN NGỮ */}
                <Group n="1" title="Nguồn &amp; Ngôn ngữ" defaultOpen accent
                  summary={sources.length > 1 ? `${sources.length} nguồn`
                    : sources[0] ? sources[0].split(/[\\/]/).pop() : "chưa có nguồn"}>
                  <div className="space-y-2.5 mb-3">
                    <textarea className="inp min-h-[76px] text-xs leading-relaxed" value={video}
                      onChange={(e) => setVideo(e.target.value)}
                      placeholder={"Dán LINK video — MỖI DÒNG 1 link. Hoặc 1 link KÊNH / playlist (tự nạp nhiều video).\nYouTube · TikTok · Douyin"} />
                    <div className="flex items-center gap-2 flex-wrap">
                      <button className="btn-ghost text-xs px-3 py-1.5" onClick={browseVideo}>📁 Hoặc chọn file máy…</button>
                      {sources.length > 0 && (
                        <span className="text-[11px] text-slate-500">
                          📥 {sources.length} nguồn{sources.some(isChannelLike) ? " · có link kênh (sẽ mở rộng)" : ""}
                        </span>
                      )}
                      <span className="flex-1" />
                      {video && <button className="text-[11px] text-slate-500 hover:text-red-300"
                        onClick={() => setVideo("")}>Xoá hết</button>}
                    </div>

                    <div className="space-y-1">
                      <div className="flex gap-2">
                        <input className="inp text-xs" value={out}
                          onChange={(e) => setOut(e.target.value)}
                          placeholder="📁 Thư mục lưu (để trống: ~/VoiceStudio/output) hoặc file .mp4" />
                        <button className="btn-ghost text-xs whitespace-nowrap px-3 py-1.5" onClick={browseOutDir} title="Chọn thư mục lưu">
                          📁 Chọn thư mục…
                        </button>
                        <button className="btn-ghost text-xs whitespace-nowrap px-2.5 py-1.5 text-slate-400 hover:text-white" onClick={browseOutFile} title="Hoặc chỉ định tên file .mp4 cụ thể">
                          📄 File…
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {multiSource
                          ? `Đang có ${sources.length} nguồn → tất cả video xuất sẽ được lưu vào thư mục trên.`
                          : "Để trống: tự động đặt tên theo video nguồn."}
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2 mb-2 flex-wrap">
                    {MODES_BY_SECTION[section].map((m, i) => (
                      <button key={m.id} className={`pill ${mode === m.id ? "pill-on" : "pill-off"}`}
                        onClick={() => setMode(m.id)}>{i + 1} · {m.label}</button>
                    ))}
                  </div>
                  <p className="text-xs text-slate-400 mb-3">{activeMode?.hint}</p>

                  {mode === "recap" && (<>
                    <div className="rounded-xl bg-ink-800/60 p-3 mb-3">
                      <div className="flex items-center justify-between mb-1">
                        <div className="lbl !mb-0">📚 Gộp nhiều tập (tùy chọn)</div>
                        <button className="btn-ghost text-xs" onClick={async () => {
                          const f = await pickOpen(VIDEO_FILTER); if (f) setRecapSources((p) => [...p, f]);
                        }}>＋ Thêm tập</button>
                      </div>
                      <p className="text-[11px] text-slate-500 mb-2">Để trống = recap 1 video. Thêm nhiều tập → gộp cốt truyện XUYÊN các tập thành 1 recap có arc.</p>
                      {recapSources.map((f, i) => (
                        <div key={i} className="flex items-center gap-2 text-xs text-slate-300 py-0.5">
                          <span className="text-slate-500 w-5">{i + 1}</span>
                          <span className="flex-1 truncate" title={f}>{f.split(/[\\/]/).pop()}</span>
                          <button className="text-red-400 hover:text-red-300" onClick={() => setRecapSources((p) => p.filter((_, j) => j !== i))}>✕</button>
                        </div>
                      ))}
                    </div>
                    <div className="grid sm:grid-cols-2 gap-3">
                      <Field label="Độ dài recap (phút)"><input type="number" min="1" max="30" className="inp" value={recapMin} onChange={(e) => setRecapMin(e.target.value)} /></Field>
                      <Field label="Ngôn ngữ đích (lời kể)"><LangSelect value={narLang} onChange={setNarLang} /></Field>
                      <Field label="Phong cách kể"><input className="inp" value={recapStyle} onChange={(e) => setRecapStyle(e.target.value)} /></Field>
                    </div>
                  </>)}

                  {mode === "narrate" && (
                    <div className="grid sm:grid-cols-2 gap-3">
                      <Field label="Phong cách"><input className="inp" value={style} onChange={(e) => setStyle(e.target.value)} /></Field>
                      <Field label="Ngôn ngữ đích"><LangSelect value={narLang} onChange={setNarLang} /></Field>
                    </div>
                  )}

                  {mode === "dub" && (
                    <div className="grid sm:grid-cols-2 gap-3">
                      <Field label="Ngôn ngữ đích (dịch sang)"><LangSelect value={dubLang} onChange={setDubLang} /></Field>
                      <Field label="Ngôn ngữ nguồn (nhận dạng)">
                        <select className="inp" value={srcLang} onChange={(e) => setSrcLang(e.target.value)}>
                          <option value="">tự nhận diện</option>
                          {["zh", "en", "ja", "ko", "vi"].map((l) => <option key={l} value={l}>{l}</option>)}
                        </select>
                      </Field>
                      <Field label="Phụ đề ghi vào video">
                        <select className="inp" value={subtitleBurn} onChange={(e) => setSubtitleBurn(e.target.value)}>
                          <option value="none">Không</option>
                          <option value="translated">Bản dịch</option>
                          <option value="bilingual">Song ngữ (gốc + dịch)</option>
                        </select>
                      </Field>
                    </div>
                  )}

                  {mode === "subtitle" && (
                    <div className="space-y-3">
                      <Field label="Cách A — File phụ đề (khớp thời gian)"><FileRow value={subFile} onBrowse={browseSub} onChange={setSubFile} placeholder="Chọn .srt / .vtt" /></Field>
                      <Field label="Cách B — Dán kịch bản (đọc liền mạch)"><textarea className="inp min-h-[110px]" value={subText} onChange={(e) => setSubText(e.target.value)} placeholder="Dán lời thuyết minh vào đây…" /></Field>
                    </div>
                  )}
                </Group>

                {/* 2 · NHẬN DẠNG & XỬ LÝ NGUỒN (nâng cao) */}
                {mode !== "subtitle" && (
                  <Group n="2" title="Nhận dạng &amp; Xử lý nguồn" defaultOpen={false}
                    summary={`Whisper ${whisper}${mode === "dub" ? " · dịch cô đọng" : ""}`}>
                    <div className="grid sm:grid-cols-2 gap-3">
                      <Field label="Chất lượng nhận dạng (Whisper)">
                        <select className="inp" value={whisper} onChange={(e) => setWhisper(e.target.value)}>
                          {["tiny", "base", "small", "medium", "large-v3"].map((m) => (
                            <option key={m} value={m}>{m}{m === "large-v3" ? " · chuẩn nhất (chậm)" : m === "small" ? " · nhanh" : ""}</option>
                          ))}
                        </select>
                      </Field>
                      {mode === "dub" && (
                        <Field label="Thể loại (gợi ý dịch)">
                          <select className="inp" value={genre} onChange={(e) => setGenre(e.target.value)}>
                            <option value="">— tự động —</option>
                            {[["phim", "Phim / truyện"], ["review", "Review / bình luận"], ["thể thao", "Thể thao"], ["game", "Game"], ["hướng dẫn", "Hướng dẫn"], ["âm nhạc", "Âm nhạc"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        </Field>
                      )}
                    </div>
                    {mode === "dub" && (
                      <div className="space-y-2 mt-1">
                        <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
                          <input type="checkbox" className="mt-0.5" checked={separateAudio} onChange={(e) => setSeparateAudio(e.target.checked)} />
                          <span>🎵 Tách nhạc nền (Demucs) — <b className="text-slate-200">bỏ giọng gốc, GIỮ nhạc</b> rồi lồng tiếng lên → dub sạch. <span className="text-amber-400/80">Chậm hơn.</span></span>
                        </label>
                        <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
                          <input type="checkbox" className="mt-0.5" checked={removeHardsub} onChange={(e) => setRemoveHardsub(e.target.checked)} />
                          <span>🈳 Xóa phụ đề gốc (dán cứng) — cắt dải chữ đáy khung, ghi phụ đề Việt vào đó. Hợp video có phụ đề Trung burned-in.</span>
                        </label>
                      </div>
                    )}
                  </Group>
                )}

                {/* 4 · KHỚP HÌNH & NHỊP */}
                {mode !== "subtitle" && (
                  <Group n="4" title="Khớp hình &amp; Nhịp"
                    summary={conformMode ? `Khớp hình: Bật · ${conformMethod === "mci" ? "Mượt" : "Nhanh"}` : "Khớp hình: Tắt"}>
                    <label className="flex items-center gap-2 text-sm text-slate-200 cursor-pointer mb-1">
                      <input type="checkbox" checked={conformMode} onChange={(e) => setConformMode(e.target.checked)} />
                      <span className="font-medium">🎬 Khớp hình theo giọng</span>
                      <span className="text-xs text-slate-500">— co/giãn cảnh cho khít lời</span>
                    </label>
                    {conformMode && (
                      <div className="grid sm:grid-cols-2 gap-3 pl-6">
                        <Field label="Cách khớp"><select className="inp" value={conformMethod} onChange={(e) => setConformMethod(e.target.value)}><option value="piecewise">Nhanh — co giãn từng cảnh</option><option value="mci">Mượt nhất — nội suy khung (nặng CPU)</option></select></Field>
                        <Field label="Tăng tốc toàn video"><select className="inp" value={globalSpeedup} onChange={(e) => setGlobalSpeedup(Number(e.target.value))}>{[0, 5, 10, 15, 20].map((v) => <option key={v} value={v}>{v === 0 ? "Tắt" : `+${v}%`}</option>)}</select></Field>
                        {mode === "dub" && (<>
                          <label className="sm:col-span-2 flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
                            <input type="checkbox" className="mt-0.5" checked={dubKeepTiming} onChange={(e) => setDubKeepTiming(e.target.checked)} />
                            <span>⏱️ Giữ nhịp gốc — hình chạy tốc độ thật, nén giọng vừa đoạn (không kéo chậm hình).</span>
                          </label>
                          <label className="sm:col-span-2 flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                            <input type="checkbox" checked={dubKeepGaps} onChange={(e) => setDubKeepGaps(e.target.checked)} />
                            Giữ tiếng gốc ở khoảng lặng giữa các câu
                          </label>
                        </>)}
                      </div>
                    )}
                    <div className="mt-3 pt-3 border-t border-white/5">
                      <Field label="Xử lý tiếng gốc">
                        {mode === "recap" ? (
                          <select className="inp" value={recapMix} onChange={(e) => setRecapMix(e.target.value)}>
                            <option value="replace">Bỏ hẳn — chỉ còn giọng recap</option>
                            <option value="mix">Giữ nhỏ dưới giọng recap</option>
                          </select>
                        ) : (
                          <select className="inp" value={mix} onChange={(e) => setMix(e.target.value)}>
                            <option value="duck">Tự động hạ khi có giọng (ducking)</option>
                            <option value="replace">Thay hẳn bằng giọng đọc</option>
                            <option value="mix">Trộn với tiếng gốc giảm cố định</option>
                          </select>
                        )}
                      </Field>
                      {mode === "recap" && (
                        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                          <input type="checkbox" checked={recapSub} onChange={(e) => setRecapSub(e.target.checked)} />
                          Ghi lời kể thành phụ đề (kiểu chữ ở Hậu kỳ)
                        </label>
                      )}
                    </div>
                  </Group>
                )}

                {/* 5 · HẬU KỲ */}
                <Group n="5" title="Hậu kỳ &amp; Hiệu ứng" defaultOpen={false}
                  summary="màu · nhạc nền · phụ đề · bản quyền">
                  <EditorPanel post={post} setPost={setPost} browseBgm={browseBgm} />
                </Group>

                <section className="card">
                  <div className="lbl">Nhật ký</div>
                  <div ref={logRef}
                    className="h-32 overflow-auto rounded-xl bg-ink-950/70 border border-white/5 p-3 text-xs font-mono text-slate-300 space-y-0.5">
                    {log.length === 0
                      ? <div className="text-slate-600">Chưa có hoạt động.</div>
                      : log.map((l, i) => <div key={i}>{l}</div>)}
                  </div>
                </section>
              </div>

              {/* Cột phải: 3 · Giọng đọc */}
              <div className="lg:col-span-2 space-y-4">
                {voiceCard}
                {mode === "dub" && (
                  <Group n="3b" title="Phân vai đa giọng" defaultOpen={false} accent
                    summary={autoCast ? "Bật" : "Tắt (1 giọng)"}>
                    <label className="flex items-center gap-2 text-sm text-slate-200 cursor-pointer">
                      <input type="checkbox" checked={autoCast} onChange={(e) => setAutoCast(e.target.checked)} />
                      <span className="font-medium">🎭 Mỗi nhân vật một giọng</span>
                    </label>
                    {autoCast && (
                      <div className="grid gap-3 mt-2">
                        <Field label="Cách phân vai"><select className="inp" value={castMethod} onChange={(e) => setCastMethod(e.target.value)}><option value="llm">LLM — theo ngữ cảnh thoại</option><option value="acoustic">Âm học — theo cao độ (nhanh)</option><option value="hybrid">Kết hợp — gom giọng + LLM đặt tên</option></select></Field>
                        <Field label="Số nhân vật tối đa"><select className="inp" value={maxSpeakers} onChange={(e) => setMaxSpeakers(Number(e.target.value))}>{[2, 3, 4, 5, 6].map((v) => <option key={v} value={v}>{v}</option>)}</select></Field>
                        <p className="text-xs text-slate-500">AI nhận diện người nói; gán giọng từng nhân vật ở bước xem trước.</p>
                      </div>
                    )}
                  </Group>
                )}
              </div>
            </main>
            <footer className="px-7 py-4 border-t border-white/5 flex items-center gap-4">
              {!multiSource && (
                <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={previewScript} className="accent-brand-500"
                    onChange={(e) => setPreviewScript(e.target.checked)} />
                  Xem trước &amp; sửa kịch bản trước khi đọc
                </label>
              )}
              <span className="text-xs text-slate-500 hidden md:block">
                {multiSource ? `· ${sources.length} nguồn · ${mode}` : `· ${mode} · ${mode === "dub" ? dubLang : narLang} · ${(out || "tự đặt tên").split(/[\\/]/).pop()}`}
              </span>
              <div className="flex-1" />
              {multiSource ? (
                // Nhiều video: chỉ một CTA — thêm hết vào hàng đợi (không xem trước từng cái).
                <button className="btn-brand px-8 py-3 text-base whitespace-nowrap" onClick={addToQueue}>
                  ➕ Thêm {sources.length} video vào hàng đợi
                </button>
              ) : (
                <>
                  <button className="btn-ghost px-4 py-3 text-sm whitespace-nowrap" onClick={addToQueue}
                    title="Dựng nền, thử lại theo bước — xử lý nhiều video tuần tự/song song">
                    ➕ Thêm vào hàng đợi
                  </button>
                  <button className="btn-brand px-8 py-3 text-base" onClick={onStart} disabled={running}>
                    {running ? "⏳ Đang xử lý…" : "▶  Bắt đầu"}
                  </button>
                </>
              )}
            </footer>
          </>
        )}

        {/* --- Cài đặt (có tab như Revo) --- */}
        {section === "settings" && (
          <main className="flex-1 overflow-auto p-7">
            <div className="max-w-2xl space-y-5">
              <div className="flex gap-1 bg-ink-800 rounded-xl p-1 w-fit">
                {SETTINGS_TABS.map((t) => (
                  <button key={t.id} onClick={() => setSettingsTab(t.id)}
                    className={`pill ${settingsTab === t.id ? "pill-on" : "pill-off"}`}>{t.label}</button>
                ))}
              </div>

              {settingsTab === "ai" && (
                <section className="card">
                  <div className="lbl">AI dịch &amp; viết kịch bản (LLM)</div>
                  <Field label="Nhà cung cấp LLM">
                    <select className="inp" value={llm} onChange={(e) => setLlm(e.target.value)}>
                      <option value="deepseek">DeepSeek (API key — rẻ, ổn định, ít kiểm duyệt)</option>
                      <option value="gemini">Gemini (API key)</option>
                      <option value="gemini_web">Gemini web (cookie — miễn phí, không cần key)</option>
                      <option value="openai">OpenAI (API key)</option>
                      <option value="none">Không dùng (chỉ đọc, không dịch/viết)</option>
                    </select>
                  </Field>
                  {llm === "deepseek" ? (
                    <Field label="DeepSeek API Key">
                      <input type="password" className="inp" value={keys.deepseek_key}
                        onChange={(e) => setKeys({ ...keys, deepseek_key: e.target.value })}
                        placeholder="sk-… (lấy ở platform.deepseek.com)" />
                      <button type="button"
                        className="text-xs text-brand-300 hover:text-brand-200 mt-1.5 inline-flex items-center gap-1"
                        onClick={() => openExternal("https://platform.deepseek.com/api_keys")}>
                        🔑 Mở trang tạo API key DeepSeek ↗
                      </button>
                    </Field>
                  ) : llm === "gemini_web" ? (
                    <>
                      <button type="button" className="btn-brand w-full mb-2"
                        onClick={doGeminiLogin}>
                        🔐 Đăng nhập Google (app tự lấy cookie)
                      </button>
                      {geminiLogin && (
                        <p className="text-xs text-slate-300 mb-2">{geminiLogin}</p>
                      )}
                      <details className="mb-2">
                        <summary className="text-xs text-slate-500 cursor-pointer">Hoặc dán cookie thủ công</summary>
                        <div className="mt-2 space-y-2">
                          <Field label="Cookie: __Secure-1PSID">
                            <input type="password" className="inp" value={keys.gemini_web_psid}
                              onChange={(e) => setKeys({ ...keys, gemini_web_psid: e.target.value })}
                              placeholder="dán giá trị cookie __Secure-1PSID" />
                          </Field>
                          <Field label="Cookie: __Secure-1PSIDTS">
                            <input type="password" className="inp" value={keys.gemini_web_psidts}
                              onChange={(e) => setKeys({ ...keys, gemini_web_psidts: e.target.value })}
                              placeholder="dán giá trị cookie __Secure-1PSIDTS" />
                          </Field>
                        </div>
                      </details>
                      <p className="text-[11px] text-amber-400/90 -mt-1 mb-2">
                        ⚠ Nên dùng tài khoản Google PHỤ. Bấm nút trên để đăng nhập một lần —
                        app tự đọc cookie &amp; token, không cần thao tác F12. Miễn phí nhưng
                        endpoint không chính thức nên có rủi ro khóa tài khoản.
                      </p>
                    </>
                  ) : llm === "openai" ? (
                    <Field label="OpenAI key">
                      <input type="password" className="inp" value={keys.openai_key}
                        onChange={(e) => setKeys({ ...keys, openai_key: e.target.value })} />
                    </Field>
                  ) : llm === "gemini" ? (
                    <Field label="Gemini key">
                      <input type="password" className="inp" value={keys.gemini_key}
                        onChange={(e) => setKeys({ ...keys, gemini_key: e.target.value })} />
                    </Field>
                  ) : null}
                  <button className="btn-ghost w-full mt-1" onClick={persistKeys}>Lưu cài đặt</button>
                </section>
              )}

              {settingsTab === "voice" && (
                <section className="card space-y-3">
                  <div className="lbl">Giọng nói &amp; nhận diện</div>

                  {/* Khối quản lý Voice Pro No-API */}
                  <div className="rounded-xl bg-ink-800/80 border border-emerald-500/30 p-3.5 space-y-2.5 mb-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-base">🚀</span>
                        <div>
                          <div className="text-sm font-medium text-emerald-300">Voice Pro No-API Engine</div>
                          <div className="text-[11px] text-slate-400">Tích hợp từ <code className="text-slate-200">{voicePro?.dir ? voicePro.dir.split("\\").slice(-2).join("\\") : "voice_pro"}</code> (Cổng 5055)</div>
                        </div>
                      </div>
                      <span className="text-xs px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                        Đang hoạt động
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed">
                      Cung cấp giọng đọc <b>ElevenLabs</b> &amp; <b>MiniMax</b> chất lượng cao nhất mà không cần mua API key trả phí.
                    </p>

                    {voiceProMsg && (
                      <div className="text-xs p-2.5 rounded-lg border bg-brand-500/10 border-brand-500/30 text-brand-200 flex items-center justify-between">
                        <span>{voiceProMsg}</span>
                        <button className="text-[11px] text-slate-400 hover:text-white px-1.5" onClick={() => setVoiceProMsg("")}>✕</button>
                      </div>
                    )}

                    <div className="grid sm:grid-cols-3 gap-2 pt-1">
                      <button
                        type="button"
                        className="btn-ghost text-xs py-2 px-2.5 text-center flex flex-col items-center justify-center gap-0.5 hover:border-brand-500/40"
                        onClick={async () => {
                          setVoiceProMsg("⏳ Đang xác thực phiên ElevenLabs trong Camoufox...");
                          addLog("⏳ Đang xác thực phiên đăng nhập ElevenLabs…");
                          try {
                            await startVoiceProCaptcha();
                            setVoiceProMsg("⏳ Camoufox đang khôi phục phiên đăng nhập. Nếu trang yêu cầu đăng nhập, hãy hoàn tất trong cửa sổ này.");
                            addLog("✅ Đã kích hoạt xác thực phiên ElevenLabs.");
                            refreshVoicePro();
                          } catch (e) {
                            setVoiceProMsg("❌ Lỗi: " + e.message);
                            addLog("❌ Lỗi: " + e.message);
                          }
                        }}
                      >
                        <span className="font-medium text-slate-200">
                          {voicePro?.captcha?.has_auth_token ? `✓ Đã đăng nhập (${voicePro.captcha.expires_in}s)` : voicePro?.captcha?.has_token ? `✓ CAPTCHA token (${voicePro.captcha.expires_in}s)` : voicePro?.captcha?.has_saved_login ? "✓ Đã lưu phiên" : "🔐 Xác thực Camoufox"}
                        </span>
                        <span className="text-[10px] text-slate-500">Cho ElevenLabs No-API</span>
                      </button>

                      <button
                        type="button"
                        className="btn-ghost text-xs py-2 px-2.5 text-center flex flex-col items-center justify-center gap-0.5 hover:border-brand-500/40"
                        onClick={async () => {
                          setVoiceProMsg("⏳ Đang mở cửa sổ đăng nhập MiniMax Web...");
                          addLog("⏳ Đang mở cửa sổ đăng nhập MiniMax Web…");
                          try {
                            await startVoiceProMinimax();
                            setVoiceProMsg("✅ Đã mở trình duyệt đăng nhập MiniMax. Hãy đăng nhập và thử 1 câu để lấy cookie.");
                            addLog("✅ Đã mở trình duyệt đăng nhập MiniMax.");
                            refreshVoicePro();
                          } catch (e) {
                            setVoiceProMsg("❌ Lỗi: " + e.message);
                            addLog("❌ Lỗi: " + e.message);
                          }
                        }}
                      >
                        <span className="font-medium text-slate-200">
                          {voicePro?.minimax_scraper?.has_token ? "✓ Đã đăng nhập" : "🌐 Đăng nhập MiniMax"}
                        </span>
                        <span className="text-[10px] text-slate-500">Cho MiniMax No-API</span>
                      </button>

                      <button
                        type="button"
                        className="btn-ghost text-xs py-2 px-2.5 text-center flex flex-col items-center justify-center gap-0.5 hover:border-brand-500/40"
                        onClick={() => openExternal("http://localhost:5055")}
                      >
                        <span className="font-medium text-slate-200">↗ Bảng điều khiển</span>
                        <span className="text-[10px] text-slate-500">localhost:5055</span>
                      </button>
                    </div>
                  </div>

                  <Field label="ElevenLabs API Key (Tùy chọn — Để trống nếu dùng No-API ở trên)">
                    <input type="password" className="inp" value={keys.elevenlabs_key}
                      onChange={(e) => setKeys({ ...keys, elevenlabs_key: e.target.value })}
                      placeholder="Để trống để dùng No-API miễn phí (hoặc nhập xi-api-key…)" />
                    <p className="text-[11px] text-slate-500 mt-1">
                      ✨ Mặc định tự động tạo giọng qua engine No-API <code className="text-slate-300">{voicePro?.dir ? voicePro.dir.split("\\").slice(-2).join("\\") : "voice_pro"}</code> không cần API key.
                    </p>
                  </Field>

                  <Field label="MiniMax API Key (Tùy chọn — Để trống nếu dùng No-API ở trên)">
                    <input type="password" className="inp" value={keys.minimax_key}
                      onChange={(e) => setKeys({ ...keys, minimax_key: e.target.value })}
                      placeholder="Để trống để dùng No-API miễn phí (hoặc nhập ey…)" />
                    <p className="text-[11px] text-slate-500 mt-1">
                      ✨ Mặc định tự động tạo giọng qua engine No-API <code className="text-slate-300">{voicePro?.dir ? voicePro.dir.split("\\").slice(-2).join("\\") : "voice_pro"}</code> không cần API key.
                    </p>
                  </Field>

                  <Field label="OpenAI API Key (giọng OpenAI TTS)">
                    <input type="password" className="inp" value={keys.openai_key}
                      onChange={(e) => setKeys({ ...keys, openai_key: e.target.value })}
                      placeholder="sk-…" />
                    <p className="text-[11px] text-slate-500 mt-1">Dùng chung với key ở tab 🤖 AI (nếu chọn OpenAI làm LLM).</p>
                  </Field>

                  <Field label="Mô hình Whisper (nhận diện giọng nói từ video)">
                    <select className="inp" value={whisper} onChange={(e) => setWhisper(e.target.value)}>
                      <option value="small">small (Khuyên dùng — nhẹ, chuẩn tiếng Trung/Việt, không lo tràn RAM)</option>
                      <option value="base">base (Rất nhanh — phù hợp máy RAM khiêm tốn)</option>
                      <option value="medium">medium (Chính xác cao — cần ~2GB RAM)</option>
                      <option value="large-v3">large-v3 (Nặng nhất — cần &gt;4GB RAM hoặc GPU)</option>
                      <option value="tiny">tiny (Siêu nhẹ — tốc độ cao nhất)</option>
                    </select>
                  </Field>
                  <p className="text-[11px] text-slate-500 mb-2">
                    Giọng Kokoro &amp; Edge hoàn toàn miễn phí không cần key. Kokoro/Whisper tự tải model khi dùng lần đầu.
                  </p>

                  {/* Model viXTTS (~1.8GB) — không kèm sẵn, tải khi cần */}
                  <div className="rounded-xl bg-ink-800/60 p-3 mb-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm text-slate-200">🎙️ Model viXTTS <span className="text-[11px] text-slate-500">(giọng clone Việt · ~1.8GB)</span></div>
                        <div className="text-[11px] mt-0.5 truncate">
                          {modelInfo?.vixtts?.ready
                            ? <span className="text-emerald-400">✓ Đã cài</span>
                            : <span className="text-amber-400">Chưa cài — bấm tải nếu muốn dùng giọng viXTTS</span>}
                          {modelInfo?.vixtts?.dir && <span className="text-slate-600"> · {modelInfo.vixtts.dir}</span>}
                        </div>
                      </div>
                      {!modelInfo?.vixtts?.ready && (
                        <button className="btn-brand text-xs px-3 py-1.5 whitespace-nowrap"
                          onClick={downloadModel} disabled={modelBusy}>
                          {modelBusy ? "⏳ Đang tải…" : "⬇ Tải model"}
                        </button>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1.5">
                      Kokoro-VN (mặc định) đủ tốt & nhanh — chỉ tải viXTTS nếu cần clone giọng riêng.
                      Thêm giọng mẫu: bỏ audio 10-20s vào <code className="text-slate-300">refs/</code>.
                    </p>
                  </div>

                  <button className="btn-ghost w-full mt-1" onClick={persistKeys}>Lưu cài đặt</button>
                </section>
              )}

              {settingsTab === "chung" && (
                <section className="card">
                  <div className="lbl">Chung</div>
                  <Field label="Cookie tải video YouTube">
                    <button type="button" className="btn-brand w-full" onClick={doYoutubeLogin}>
                      🔐 Đăng nhập YouTube để tải video
                    </button>
                    {youtubeLogin && <p className="text-xs text-slate-300 mt-2">{youtubeLogin}</p>}
                    <p className="text-[11px] text-slate-500 mt-1.5">
                      Dùng khi YouTube báo “Sign in to confirm you’re not a bot”. Cookie được
                      áp dụng tự động cho Tải video, Recap dài và Hàng đợi.
                    </p>
                  </Field>
                  <Field label="Ngôn ngữ đích mặc định (thuyết minh/dịch)">
                    <LangSelect value={narLang}
                      onChange={(v) => { setNarLang(v); setDubLang(v); }} />
                  </Field>
                  <p className="text-[11px] text-slate-500">
                    VoiceStudio v1.0 · chạy offline (trừ tải video &amp; LLM/giọng trả phí).
                    Cấu hình lưu tại <code className="text-slate-300">~/.voicestudio.json</code>.
                  </p>
                </section>
              )}
            </div>
          </main>
        )}
      </div>

      {modal && (
        modal.prepared.kind === "timed" ? (
          <TimelineEditor prepared={modal.prepared}
            videoPath={modal.job.video_path} mode={modal.job.mode}
            voices={voices} provider={provider}
            onConfirm={onModalConfirm}
            onCancel={() => { setModal(null); setStage("idle"); addLog("Đã huỷ."); }} />
        ) : (
          <ScriptModal prepared={modal.prepared}
            voices={voices} provider={provider}
            onConfirm={onModalConfirm}
            onCancel={() => { setModal(null); setStage("idle"); addLog("Đã huỷ."); }} />
        )
      )}
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div className="mb-3">
      <div className="lbl">{label}</div>
      {children}
    </div>
  );
}

// Chọn ngôn ngữ ĐÍCH của lời đọc. Đổi ngôn ngữ -> danh sách giọng tự lọc theo
// ngôn ngữ đó (vd English -> giọng Anh), tránh giọng Việt đọc lời tiếng Anh.
function LangSelect({ value, onChange }) {
  return (
    <select className="inp" value={value} onChange={(e) => onChange(e.target.value)}>
      {LANGS.map((l) => <option key={l.code} value={l.label}>{l.label}</option>)}
      {!LANGS.some((l) => l.label === value) && <option value={value}>{value}</option>}
    </select>
  );
}

// Nhóm cấu hình gập được, có tiêu đề + dòng tóm tắt trạng thái (thay hộp vô danh).
function Group({ n, title, summary, defaultOpen = true, accent = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="card">
      <button className="w-full flex items-center gap-2 text-left" onClick={() => setOpen((v) => !v)}>
        {n != null && (
          <span className={`text-[11px] font-bold w-5 h-5 rounded-md grid place-items-center ${accent ? "bg-brand-600/25 text-brand-300" : "bg-ink-700 text-slate-400"}`}>{n}</span>
        )}
        <span className="lbl !mb-0">{title}</span>
        {summary && !open && <span className="text-[11px] text-slate-500 truncate flex-1">· {summary}</span>}
        <span className="flex-1" />
        <span className="text-xs text-slate-500">{open ? "▲" : "▼"}</span>
      </button>
      {open && <div className="mt-3.5">{children}</div>}
    </section>
  );
}

// Thanh pipeline 5 pha (Revo-style): lúc chạy sáng theo stage + dòng tiến trình.
const _STEPS = [
  { id: "source", label: "Nguồn", stages: ["download"] },
  { id: "asr", label: "Nhận dạng & Dịch", stages: ["prepare"] },
  { id: "voice", label: "Giọng đọc", stages: ["preview"] },
  { id: "conform", label: "Khớp hình & Hậu kỳ", stages: ["synth"] },
  { id: "export", label: "Xuất", stages: ["done"] },
];
const _STAGE_LABEL = {
  idle: "", download: "Tải video nguồn", prepare: "Nhận dạng & dịch/viết lời",
  preview: "Chờ xem trước & sửa", synth: "Đọc giọng & khớp hình", done: "Hoàn tất", error: "Lỗi",
};
// Dải % tổng cho từng pha; trong pha nội suy theo "X/Y" ở dòng log gần nhất.
const _STAGE_BAND = {
  download: [2, 10], prepare: [10, 45], preview: [45, 45], synth: [46, 98], done: [100, 100],
};
function _progressPct(stage, lastLog) {
  const band = _STAGE_BAND[stage];
  if (!band) return null;
  if (stage === "preview") return band[0]; // đang chờ bạn xem trước → đứng yên, không chạy
  const m = /(\d+)\s*\/\s*(\d+)/.exec(lastLog || "");
  if (!m) return null; // pha không đếm được (vd nhận dạng) → để thanh chạy động
  const frac = Math.min(1, Math.max(0, +m[1] / Math.max(1, +m[2])));
  return Math.round(band[0] + (band[1] - band[0]) * frac);
}
function PipelineStrip({ stage, lastLog }) {
  const order = ["idle", "download", "prepare", "preview", "synth", "done"];
  const at = order.indexOf(stage === "error" ? "idle" : stage);
  const running = !["idle", "done", "error"].includes(stage);
  const pct = running ? _progressPct(stage, lastLog) : null;
  const indeterminate = running && pct == null;
  return (
    <div className="px-7 pt-4 pb-2 border-b border-white/5">
      <div className="flex items-center gap-1.5 flex-wrap">
        {_STEPS.map((s, i) => {
          const active = s.stages.includes(stage);
          const done = at > order.indexOf(s.stages[0]);
          return (
            <React.Fragment key={s.id}>
              {i > 0 && <span className="text-slate-600 text-xs">›</span>}
              <span className={`text-[11px] px-2.5 py-1 rounded-full border ${
                active ? "bg-brand-600/20 border-brand-500 text-brand-200"
                : done ? "bg-emerald-500/10 border-emerald-500/40 text-emerald-300"
                : "bg-ink-800 border-white/5 text-slate-500"}`}>
                {i + 1} · {s.label}{done ? " ✓" : ""}
              </span>
            </React.Fragment>
          );
        })}
      </div>
      {(running || stage === "error") && (
        <div className="mt-2">
          <div className="h-1 rounded-full bg-ink-800 overflow-hidden">
            {stage === "error" ? (
              <div className="h-1 rounded-full bg-red-500" style={{ width: "100%" }} />
            ) : indeterminate ? (
              <div className="h-1 rounded-full bg-brand-500 animate-pulse" style={{ width: "40%" }} />
            ) : (
              <div className="h-1 rounded-full bg-brand-500 transition-[width] duration-500"
                style={{ width: `${pct}%` }} />
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 truncate">
            {pct != null && <span className="text-brand-300 font-medium tabular-nums">{pct}% · </span>}
            {_STAGE_LABEL[stage] || ""}{lastLog ? ` — ${lastLog}` : ""}
          </div>
        </div>
      )}
    </div>
  );
}

function FileRow({ value, onChange, onBrowse, placeholder }) {
  return (
    <div className="flex gap-2">
      <input className="inp" value={value} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)} />
      <button className="btn-ghost whitespace-nowrap" onClick={onBrowse}>Chọn…</button>
    </div>
  );
}
