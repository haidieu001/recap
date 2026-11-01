import React, { useState } from "react";

const TABS = [
  { id: "mixer", label: "🎚 Bộ trộn" },
  { id: "bgm", label: "🎵 Nhạc nền" },
  { id: "color", label: "🎨 Màu" },
  { id: "fx", label: "✨ Hiệu ứng" },
  { id: "sub", label: "🔠 Phụ đề" },
  { id: "rights", label: "🛡️ Bản quyền" },
];

const PRESETS = {
  "Gốc": { brightness: 0, contrast: 0, saturation: 0, temperature: 0, gamma: 0 },
  "Điện ảnh": { brightness: -3, contrast: 15, saturation: -10, temperature: -8, gamma: -5 },
  "Ấm": { brightness: 3, contrast: 5, saturation: 8, temperature: 30, gamma: 0 },
  "Lạnh": { brightness: 0, contrast: 5, saturation: -5, temperature: -30, gamma: 0 },
  "Rực rỡ": { brightness: 4, contrast: 12, saturation: 35, temperature: 0, gamma: 0 },
  "Đen trắng": { brightness: 0, contrast: 10, saturation: -100, temperature: 0, gamma: 0 },
};

function Slider({ label, value, min = -100, max = 100, step = 1, onChange, suffix = "" }) {
  return (
    <div>
      <div className="flex justify-between text-xs text-slate-400 mb-1">
        <span>{label}</span><span className="text-slate-300 tabular-nums">{value}{suffix}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-brand-500" />
    </div>
  );
}

export default function EditorPanel({ post, setPost, browseBgm }) {
  const [tab, setTab] = useState("mixer");
  // Mặc định phòng khi preset cũ / config sửa tay thiếu 1 nhóm (tránh crash trắng app).
  const cg = post.color_grade || {}, fx = post.effects || {},
    ss = post.subtitle_style || {}, og = post.originality || {};
  const setCG = (k, v) => setPost((p) => ({ ...p, color_grade: { ...p.color_grade, [k]: v } }));
  const setFX = (k, v) => setPost((p) => ({ ...p, effects: { ...p.effects, [k]: v } }));
  const setSub = (k, v) => setPost((p) => ({ ...p, subtitle_style: { ...p.subtitle_style, [k]: v } }));
  const setOG = (k, v) => setPost((p) => ({ ...p, originality: { ...p.originality, [k]: v } }));

  return (
    <div>
      <div className="flex gap-1.5 mb-3 flex-wrap">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`text-xs px-2.5 py-1.5 rounded-lg ${tab === t.id
              ? "bg-brand-500/20 text-brand-200" : "bg-ink-800 text-slate-400 hover:text-slate-200"}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === "mixer" && (
        <div className="space-y-3">
          <Slider label="🎙️ Thuyết minh (giọng đọc)" value={Math.round((post.voiceover_volume ?? 1) * 100)}
            min={0} max={200} suffix="%" onChange={(v) => setPost((p) => ({ ...p, voiceover_volume: v / 100 }))} />
          <Slider label="🎬 Tiếng gốc nền (khi trộn)" value={Math.round((post.original_audio_volume ?? 0.15) * 100)}
            min={0} max={100} suffix="%" onChange={(v) => setPost((p) => ({ ...p, original_audio_volume: v / 100 }))} />
          <Slider label="🎵 Nhạc nền" value={Math.round((post.bgm_volume ?? 0.12) * 100)}
            min={0} max={100} suffix="%" onChange={(v) => setPost((p) => ({ ...p, bgm_volume: v / 100 }))} />
          <p className="text-xs text-slate-500">Âm lượng giọng đọc so với gốc. Tiếng gốc nền áp dụng khi chọn kiểu trộn "giữ nhỏ dưới giọng".</p>
        </div>
      )}

      {tab === "bgm" && (
        <div className="space-y-3">
          <div className="flex gap-2">
            <input className="inp flex-1" value={post.bgm} placeholder="Chọn file nhạc nền (.mp3/.wav)…"
              onChange={(e) => setPost((p) => ({ ...p, bgm: e.target.value }))} />
            <button className="btn-ghost text-xs px-3" onClick={browseBgm}>Chọn…</button>
            {post.bgm && <button className="btn-ghost text-xs px-3"
              onClick={() => setPost((p) => ({ ...p, bgm: "" }))}>Xoá</button>}
          </div>
          <p className="text-xs text-slate-500">Nhạc nền phát nhỏ dưới giọng đọc, tự lặp cho đủ độ dài video. Chỉnh <b className="text-slate-400">âm lượng nhạc nền</b> ở tab 🎚 Bộ trộn.</p>
        </div>
      )}

      {tab === "color" && (
        <div className="space-y-3">
          <div className="flex gap-1.5 flex-wrap">
            {Object.keys(PRESETS).map((name) => (
              <button key={name} onClick={() => setPost((p) => ({ ...p, color_grade: { ...PRESETS[name] } }))}
                className="text-xs px-2.5 py-1 rounded-lg bg-ink-800 text-slate-300 hover:bg-ink-700">
                {name}
              </button>
            ))}
          </div>
          <div className="grid sm:grid-cols-2 gap-x-4 gap-y-2">
            <Slider label="Độ sáng" value={cg.brightness} onChange={(v) => setCG("brightness", v)} />
            <Slider label="Tương phản" value={cg.contrast} onChange={(v) => setCG("contrast", v)} />
            <Slider label="Bão hòa" value={cg.saturation} onChange={(v) => setCG("saturation", v)} />
            <Slider label="Nhiệt màu (ấm/lạnh)" value={cg.temperature} onChange={(v) => setCG("temperature", v)} />
            <Slider label="Gamma" value={cg.gamma} onChange={(v) => setCG("gamma", v)} />
          </div>
        </div>
      )}

      {tab === "fx" && (
        <div className="grid sm:grid-cols-2 gap-x-4 gap-y-2">
          <Slider label="Vignette (tối viền)" value={fx.vignette} min={0} max={100} onChange={(v) => setFX("vignette", v)} />
          <Slider label="Hạt phim (grain)" value={fx.grain} min={0} max={100} onChange={(v) => setFX("grain", v)} />
          <Slider label="Làm nét" value={fx.sharpen} min={0} max={100} onChange={(v) => setFX("sharpen", v)} />
          <Slider label="Làm mềm (blur)" value={fx.blur} min={0} max={100} onChange={(v) => setFX("blur", v)} />
          <div>
            <div className="text-xs text-slate-400 mb-1">Khung điện ảnh (letterbox)</div>
            <select className="inp py-1.5 text-sm" value={fx.letterbox} onChange={(e) => setFX("letterbox", e.target.value)}>
              <option value="none">Tắt</option>
              <option value="16:9">16:9</option>
              <option value="2.35">2.35 (điện ảnh)</option>
              <option value="2.39">2.39</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="text-xs text-slate-400 mb-1">Fade đầu (ms)</div>
              <input type="number" min="0" max="3000" step="100" className="inp py-1.5 text-sm"
                value={fx.fade_in_ms} onChange={(e) => setFX("fade_in_ms", Number(e.target.value))} />
            </div>
            <div>
              <div className="text-xs text-slate-400 mb-1">Fade cuối (ms)</div>
              <input type="number" min="0" max="3000" step="100" className="inp py-1.5 text-sm"
                value={fx.fade_out_ms} onChange={(e) => setFX("fade_out_ms", Number(e.target.value))} />
            </div>
          </div>
        </div>
      )}

      {tab === "sub" && (
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <div className="text-xs text-slate-400 mb-1">Cỡ chữ</div>
            <input type="number" min="12" max="60" className="inp py-1.5 text-sm"
              value={ss.font_size} onChange={(e) => setSub("font_size", Number(e.target.value))} />
          </div>
          <div>
            <div className="text-xs text-slate-400 mb-1">Vị trí</div>
            <select className="inp py-1.5 text-sm" value={ss.position} onChange={(e) => setSub("position", e.target.value)}>
              <option value="bottom">Dưới</option>
              <option value="center">Giữa</option>
              <option value="top">Trên</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400">Màu chữ</span>
            <input type="color" value={ss.text_color} onChange={(e) => setSub("text_color", e.target.value)}
              className="w-10 h-8 rounded bg-transparent cursor-pointer" />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400">Màu viền</span>
            <input type="color" value={ss.outline_color} onChange={(e) => setSub("outline_color", e.target.value)}
              className="w-10 h-8 rounded bg-transparent cursor-pointer" />
          </div>
          <p className="sm:col-span-2 text-xs text-slate-500">
            Áp dụng khi bật ghi phụ đề vào video (chế độ Lồng tiếng / Recap).
          </p>
        </div>
      )}

      {tab === "rights" && (
        <div className="space-y-2.5">
          <label className="flex items-center gap-2 text-sm text-slate-200 cursor-pointer">
            <input type="checkbox" checked={og.flip} onChange={(e) => setOG("flip", e.target.checked)} />
            Lật gương ngang (tránh trùng khớp bản quyền)
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-200 cursor-pointer">
            <input type="checkbox" checked={og.strip_metadata} onChange={(e) => setOG("strip_metadata", e.target.checked)} />
            Xoá metadata gốc
          </label>
          <p className="text-xs text-slate-500">Giúp tránh nhận diện trùng khi đăng lại nội dung.</p>
        </div>
      )}
    </div>
  );
}
