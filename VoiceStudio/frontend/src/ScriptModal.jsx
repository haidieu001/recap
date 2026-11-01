import React, { useMemo, useState } from "react";

function fmt(t) {
  const m = Math.floor(t / 60);
  const s = (t % 60).toFixed(1).padStart(4, "0");
  return `${String(m).padStart(2, "0")}:${s}`;
}

const CHIP = [
  "bg-sky-500/15 text-sky-300", "bg-rose-500/15 text-rose-300",
  "bg-emerald-500/15 text-emerald-300", "bg-amber-500/15 text-amber-300",
  "bg-violet-500/15 text-violet-300", "bg-cyan-500/15 text-cyan-300",
];

// prepared: {kind, total, text, segments, edit_translated}
// voices: [{id,label}] của provider hiện tại ; provider: id provider
// onConfirm(editedPrepared incl. cast) / onCancel()
export default function ScriptModal({ prepared, voices = [], provider, onConfirm, onCancel }) {
  const [text, setText] = useState(prepared.text || "");
  const [segs, setSegs] = useState(() =>
    (prepared.segments || []).map((s) => ({ ...s }))
  );
  const timed = prepared.kind === "timed";
  const et = prepared.edit_translated;

  // danh sách nhân vật hiện có (theo thứ tự gặp)
  const speakers = useMemo(() => {
    const seen = [];
    for (const s of segs) {
      const sp = (s.speaker || "").trim();
      if (sp && !seen.includes(sp)) seen.push(sp);
    }
    return seen;
  }, [segs]);
  const castable = timed && speakers.length > 0;

  // cast: {speaker: voiceId}. Mặc định chia vòng các giọng có sẵn.
  const [cast, setCast] = useState(() => {
    const c = {};
    speakers.forEach((sp, i) => { c[sp] = voices[i % Math.max(1, voices.length)]?.id || ""; });
    return c;
  });
  const chipFor = (sp) => CHIP[Math.max(0, speakers.indexOf(sp)) % CHIP.length];

  function setSpoken(i, v) {
    setSegs((prev) => {
      const next = [...prev];
      next[i] = et ? { ...next[i], translated: v } : { ...next[i], text: v };
      return next;
    });
  }
  function setSegSpeaker(i, v) {
    setSegs((prev) => { const n = [...prev]; n[i] = { ...n[i], speaker: v }; return n; });
  }
  function setCastVoice(sp, v) { setCast((c) => ({ ...c, [sp]: v })); }

  function confirm() {
    const castOut = {};
    for (const sp of speakers) castOut[sp] = { provider, voice: cast[sp] || "" };
    onConfirm({ ...prepared, text: text.trim(), segments: segs,
      cast: castable ? castOut : {} });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
      <div className="w-full max-w-3xl max-h-[85vh] flex flex-col card !p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-white/5 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              Xem trước &amp; sửa kịch bản
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {castable ? "Gán giọng cho từng nhân vật, sửa lời & vai từng câu."
                : timed ? "Sửa cột “Lời đọc”. Cột thời gian giữ nguyên."
                : "Sửa nội dung tuỳ ý rồi bấm “Đọc kịch bản này”."}
            </p>
          </div>
          {prepared.source_lang ? (
            <span className="text-xs px-2.5 py-1 rounded-lg bg-ink-700 text-slate-300">
              nguồn: {prepared.source_lang}
            </span>
          ) : null}
        </div>

        {castable && (
          <div className="px-6 py-3 border-b border-white/5 bg-ink-800/40">
            <div className="text-xs font-medium text-slate-300 mb-2">
              🎭 Phân vai — gán giọng ({speakers.length} nhân vật)
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              {speakers.map((sp) => (
                <div key={sp} className="flex items-center gap-2">
                  <span className={`text-xs px-2 py-1 rounded-md whitespace-nowrap ${chipFor(sp)}`}>{sp}</span>
                  <select className="inp py-1.5 text-sm flex-1"
                    value={cast[sp] || ""} onChange={(e) => setCastVoice(sp, e.target.value)}>
                    <option value="">(giọng chung)</option>
                    {voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex-1 overflow-auto p-6">
          {!timed ? (
            <textarea
              className="inp min-h-[320px] font-sans leading-relaxed"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          ) : (
            <div className="space-y-2">
              {segs.map((s, i) => (
                <div key={i} className="grid grid-cols-[110px_1fr] gap-3 items-start">
                  <div className="text-xs font-mono text-slate-500 pt-2.5">
                    {fmt(s.start)}
                    <br />
                    <span className="text-slate-600">{fmt(s.end)}</span>
                  </div>
                  <div>
                    {et && (
                      <div className="text-xs text-slate-500 mb-1 line-clamp-2">
                        {s.text}
                      </div>
                    )}
                    {castable && (
                      <select className="inp py-1 text-xs mb-1 max-w-[180px]"
                        value={s.speaker || ""} onChange={(e) => setSegSpeaker(i, e.target.value)}>
                        {speakers.map((sp) => <option key={sp} value={sp}>{sp}</option>)}
                      </select>
                    )}
                    <textarea
                      rows={2}
                      className="inp py-2 resize-y"
                      value={et ? s.translated || "" : s.text || ""}
                      onChange={(e) => setSpoken(i, e.target.value)}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-white/5 flex justify-end gap-3">
          <button className="btn-ghost" onClick={onCancel}>
            Huỷ
          </button>
          <button className="btn-brand" onClick={confirm}>
            ✔ {castable ? "Lồng tiếng đa giọng" : "Đọc kịch bản này"}
          </button>
        </div>
      </div>
    </div>
  );
}
