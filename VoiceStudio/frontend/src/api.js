import { invoke } from "@tauri-apps/api/core";

// Lớp gọi backend FastAPI. Trong Tauri 2 / Electron, tự trỏ tới localhost.
let BASE =
  (typeof window !== "undefined" && window.vs && window.vs.api) ||
  "http://127.0.0.1:8765";

let TOKEN =
  (typeof window !== "undefined" && window.vs && window.vs.token) || "";

export const isTauri = typeof window !== "undefined" && (!!window.__TAURI__ || !!window.__TAURI_INTERNALS__);
export const hasNative = typeof window !== "undefined" && (!!window.vs || isTauri);

let _initPromise = null;
export async function ensureBackend() {
  if (typeof window === "undefined") return;
  if (!_initPromise) {
    _initPromise = (async () => {
      try {
        if (window.vs?.api) {
          BASE = window.vs.api;
          TOKEN = window.vs.token || "";
          return;
        }
        const info = await invoke("get_backend_info").catch(() => null);
        if (info?.api) BASE = info.api;
        if (info?.token) TOKEN = info.token;
      } catch (_) {}
    })();
  }
  await _initPromise;
}

// Khởi chạy ngay khi load module
ensureBackend();

function _auth(opts = {}) {
  if (!TOKEN) return opts;
  return { ...opts, headers: { ...(opts.headers || {}), "X-VS-Token": TOKEN } };
}
const _tokQ = (url) =>
  TOKEN ? url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(TOKEN) : url;

async function j(path, opts) {
  await ensureBackend();
  const r = await fetch(BASE + path, _auth(opts));
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  return r.json();
}

// Trả về [{id, label}]; chuẩn hoá cả trường hợp cũ (mảng chuỗi).
// lang = mã ngôn ngữ đích (vi/en/zh/ja) để lọc giọng cho khớp lời sẽ đọc.
export const getVoices = (provider, lang = "") =>
  j(`/api/voices?provider=${encodeURIComponent(provider)}&lang=${encodeURIComponent(lang)}`)
    .then((d) => (d.voices || []).map((v) => (typeof v === "string" ? { id: v, label: v } : v)));

// URL phát video/audio local qua backend (hỗ trợ tua). Dùng cho <video> preview.
export const mediaUrl = (path) =>
  _tokQ(`${BASE}/api/media?path=${encodeURIComponent(path || "")}`);

export const getConfig = () => j("/api/config");
export const saveConfig = (cfg) =>
  j("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });

export async function previewVoice(body) {
  const r = await fetch(BASE + "/api/preview", _auth({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  if (!r.ok) throw new Error((await r.text()) || "preview lỗi");
  return URL.createObjectURL(await r.blob());
}

export const exportVoice = (body) =>
  j("/api/tts/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const startPrepare = (job) =>
  j("/api/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(job),
  });

export const startSynthesize = (job, prepared) =>
  j("/api/synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ job, prepared }),
  });

// Theo dõi tiến trình 1 job qua SSE. onProgress(msg), trả về Promise<result>.
export function trackJob(jobId, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(_tokQ(`${BASE}/api/events/${jobId}`));
    // done(): đóng EventSource + gỡ listener rồi settle — dùng chung cho mọi lối
    // thoát (kết quả / lỗi / abort khi component unmount) -> không rò kết nối.
    const done = (settle) => {
      es.close();
      if (signal) signal.removeEventListener("abort", onAbort);
      settle();
    };
    function onAbort() {
      const err = new Error("aborted"); err.name = "AbortError";
      done(() => reject(err));
    }
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener("abort", onAbort);
    }
    es.onmessage = (ev) => {
      let d;
      try { d = JSON.parse(ev.data); } catch { return; }  // bỏ qua dòng không phải JSON
      if (d.type === "progress") onProgress(d.message);
      else if (d.type === "error") onProgress("❌ " + d.message);
      else if (d.type === "result")
        done(() => (d.error ? reject(new Error(d.error)) : resolve(d.result)));
    };
    es.onerror = () => {
      // Đứt thoáng qua: EventSource tự kết nối lại (readyState = CONNECTING) — chờ tiếp,
      // job backend vẫn chạy. Chỉ fail khi kết nối đã đóng hẳn (CLOSED).
      if (es.readyState === EventSource.CLOSED)
        done(() => reject(new Error("Mất kết nối tới backend.")));
    };
  });
}

export const probeUrl = (url) =>
  j("/api/download/probe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });

export const startDownload = (body) =>
  j("/api/download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

// Mở rộng link kênh/playlist -> danh sách URL video con. Trả { urls, count }.
export const expandUrl = (url, limit) =>
  _post("/api/download/expand", { url, limit });

// ---------- AI Studio ----------
export const getEngines = () => j("/api/aistudio/engines").then((d) => d.engines);

export const genIdeas = (body) =>
  j("/api/aistudio/ideas", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then((d) => d.ideas);

export const genScenes = (body) =>
  j("/api/aistudio/scenes", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }); // trả { scenes, script }

export const genSeo = (body) =>
  j("/api/aistudio/seo", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const startBuild = (body) =>
  j("/api/aistudio/build", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

// Ghép nhiều clip thành 1 video (chuẩn hoá + cut/crossfade + nhạc nền)
export const startCombine = (spec) =>
  j("/api/combine", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(spec),
  });
export const combineVideos = (spec, onProgress, signal) =>
  startCombine(spec).then(({ job_id }) => trackJob(job_id, onProgress, signal));

// Sinh 1 cảnh AI (ảnh + giọng) -> clip mp4 để chèn vào danh sách ghép
export const startAiSceneClip = (spec) =>
  j("/api/aistudio/scene-clip", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(spec),
  });
export const aiSceneClip = (spec, onProgress, signal) =>
  startAiSceneClip(spec).then(({ job_id }) => trackJob(job_id, onProgress, signal));

// Recap video dài -> clip ngắn (condense): tải/nghe video, AI tóm cốt truyện,
// đọc giọng mới + caption + khung dọc. Trả đường dẫn mp4 khi xong.
export const startCondense = (body) => _post("/api/condense", body);
export const condenseVideo = (body, onProgress, signal) =>
  startCondense(body).then(({ job_id }) => trackJob(job_id, onProgress, signal));

// Kịch bản nhân vật + prompt Veo (drama bán hàng 3D)
export const genVeo = (body) =>
  j("/api/aistudio/veo", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const queueAdd = (body) =>
  j("/api/queue/add", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

// AI Studio — lịch tự sản xuất
export const produceNow = (channel_id) =>
  j("/api/aistudio/schedule/produce-now", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ channel_id }),
  });
export const scheduleStatus = () => j("/api/aistudio/schedule/status");
export const getQueue = () => j("/api/queue").then((d) => d.items);
export const clearQueue = () => j("/api/queue/clear", { method: "POST" });

// ---------- Hàng đợi dựng (lồng tiếng/recap) — thử lại theo bước ----------
const _post = (path, body) =>
  j(path, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {}) });

export const batchAdd = (items) => _post("/api/batch/add", { items });
// Trả { items, concurrency }.
export const getBatch = () => j("/api/batch");
export const setBatchConcurrency = (n) => _post("/api/batch/concurrency", { n });
export const batchRetry = (id, step) => _post("/api/batch/retry", { id, step });
export const batchRemove = (id) => _post("/api/batch/remove", { id });
export const batchClear = () => _post("/api/batch/clear", {});

// ---------- Model nặng: trạng thái & tự tải ----------
export const modelsStatus = () => j("/api/models/status");
export const modelsDownload = () => _post("/api/models/download", {});

// ---------- Preset cấu hình ----------
export const getPresets = () => j("/api/presets").then((d) => d.presets || []);
export const savePreset = (name, config) => _post("/api/presets", { name, config });
export const deletePreset = (name) => _post("/api/presets/delete", { name });

// Hộp thoại file (Tauri 2 / Electron / Web)
export async function pickOpen(filters) {
  try {
    const res = await invoke("pick_open", { filters });
    if (res) return res;
  } catch (_) {}
  if (window.vs?.pickOpen) return window.vs.pickOpen({ filters });
  return prompt("Nhập đường dẫn file:") || null;
}

export async function pickSave(defaultPath, filters) {
  try {
    const res = await invoke("pick_save", { filters, defaultPath: defaultPath || null });
    if (res) return res;
  } catch (_) {}
  if (window.vs?.pickSave) return window.vs.pickSave({ defaultPath, filters });
  return prompt("Nhập đường dẫn lưu:", defaultPath || "") || null;
}

export async function pickFolder() {
  try {
    const res = await invoke("pick_folder");
    if (res) return res;
  } catch (_) {}
  if (window.vs?.pickFolder) return window.vs.pickFolder();
  return prompt("Nhập đường dẫn thư mục lưu:") || null;
}

// Mở link bằng trình duyệt hệ thống (Tauri 2 / Electron / Web)
export async function openExternal(url) {
  try {
    await invoke("open_external", { url });
    return;
  } catch (_) {}
  if (window.vs?.openExternal) {
    window.vs.openExternal(url);
    return;
  }
  window.open(url, "_blank", "noopener");
}

// Đăng nhập Google cho Gemini -> app tự lấy cookie. Trả {ok, psid, psidts} hoặc {ok:false}.
export function loginGemini() {
  if (window.vs?.loginGemini) return window.vs.loginGemini();
  return Promise.resolve({ ok: false, error: "Chỉ dùng được trong app (không phải trình duyệt)." });
}

// Đăng nhập YouTube trong session riêng và xuất cookies.txt cho yt-dlp.
export function loginYoutube() {
  if (window.vs?.loginYoutube) return window.vs.loginYoutube();
  return Promise.resolve({ ok: false, error: "Chỉ dùng được trong app (không phải trình duyệt)." });
}

// Vào Douyin lấy cookie -> {ok, cookies_file, count, logged_in} hoặc {ok:false}.
export function loginDouyin() {
  if (window.vs?.loginDouyin) return window.vs.loginDouyin();
  return Promise.resolve({ ok: false, error: "Chỉ dùng được trong app (không phải trình duyệt)." });
}

// Voice Pro No-API (engine tích hợp trong voice_pro/)
export async function getVoiceProStatus() {
  try {
    return await j("/api/voicepro/status");
  } catch (_) {
    try {
      const r = await fetch("http://127.0.0.1:5055/api/status");
      if (r.ok) {
        const s = await r.json();
        return {
          running: true,
          captcha: s.captcha || {},
          minimax_scraper: s.minimax_scraper || {},
        };
      }
    } catch (__) {}
    return { running: false, captcha: {}, minimax_scraper: {} };
  }
}

export async function startVoiceProCaptcha() {
  try {
    return await j("/api/voicepro/captcha/start", { method: "POST" });
  } catch (err) {
    try {
      const r = await fetch("http://127.0.0.1:5055/api/captcha/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ headless: false }),
      });
      if (r.ok) return await r.json();
    } catch (_) {}
    throw err;
  }
}

export async function startVoiceProMinimax() {
  try {
    return await j("/api/voicepro/minimax/start", { method: "POST" });
  } catch (err) {
    try {
      const r = await fetch("http://127.0.0.1:5055/api/minimax_scraper/start", { method: "POST" });
      if (r.ok) return await r.json();
    } catch (_) {}
    throw err;
  }
}
