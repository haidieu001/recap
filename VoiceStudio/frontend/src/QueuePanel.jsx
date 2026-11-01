import React, { useEffect, useRef, useState } from "react";
import {
  clearQueue, getQueue, getBatch, batchRetry, batchRemove, batchClear,
  setBatchConcurrency,
} from "./api.js";

const STATUS = {
  queued: { label: "Đang chờ", cls: "text-slate-400" },
  running: { label: "Đang dựng", cls: "text-brand-400" },
  done: { label: "✅ Xong", cls: "text-emerald-400" },
  failed: { label: "❌ Lỗi", cls: "text-red-400" },
};
const STEP_LABEL = { download: "Tải", prepare: "Nhận dạng & dịch", synthesize: "Đọc & khớp hình" };
const KIND_LABEL = { dub: "Lồng tiếng", recap: "Recap", narrate: "Thuyết minh", subtitle: "Đọc phụ đề" };
const base = (p) => (p || "").split(/[\\/]/).pop();

// Một ô bước: bấm vào bước bị lỗi để chạy lại từ đúng bước đó.
function StepChip({ step, state, onRetry }) {
  const cls = {
    pending: "bg-ink-800 border-white/5 text-slate-500",
    running: "bg-brand-600/20 border-brand-500 text-brand-200 animate-pulse",
    done: "bg-emerald-500/10 border-emerald-500/40 text-emerald-300",
    failed: "bg-red-500/15 border-red-500/50 text-red-300",
  }[state] || "bg-ink-800 border-white/5 text-slate-500";
  const clickable = state === "failed" && onRetry;
  return (
    <button disabled={!clickable} onClick={onRetry}
      title={clickable ? "Chạy lại từ bước này" : STEP_LABEL[step]}
      className={`text-[10px] px-2 py-0.5 rounded-full border ${cls} ${clickable ? "cursor-pointer hover:brightness-125" : "cursor-default"}`}>
      {STEP_LABEL[step] || step}{state === "done" ? " ✓" : state === "failed" ? " ✗" : ""}
    </button>
  );
}

function BatchItem({ it, onRetry, onRemove }) {
  const st = STATUS[it.status] || STATUS.queued;
  return (
    <div className="card !py-3 space-y-2">
      <div className="flex items-center gap-3">
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-ink-700 text-slate-400 whitespace-nowrap">
          {KIND_LABEL[it.kind] || it.kind}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm text-slate-200 truncate">{it.title}</div>
          <div className="text-[11px] text-slate-500 truncate">
            {it.last || (it.out_path ? base(it.out_path) : "")}
          </div>
        </div>
        <div className={`text-xs whitespace-nowrap ${st.cls}`}>
          {it.status === "running" ? `${it.pct || 0}%` : st.label}
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        {(it.steps || []).map((s, i) => (
          <React.Fragment key={s}>
            {i > 0 && <span className="text-slate-600 text-[10px]">›</span>}
            <StepChip step={s} state={it.step_status?.[s]}
              onRetry={it.status === "failed" ? () => onRetry(it.id, s) : null} />
          </React.Fragment>
        ))}
        <span className="flex-1" />
        {it.status === "failed" && (
          <button className="text-[11px] text-brand-300 hover:text-brand-200"
            onClick={() => onRetry(it.id, null)}>↻ Thử lại</button>
        )}
        {(it.status === "done" || it.status === "failed") && (
          <button className="text-[11px] text-slate-500 hover:text-red-300"
            onClick={() => onRemove(it.id)}>Xoá</button>
        )}
      </div>

      {it.status === "running" && (
        <div className="h-1 rounded-full bg-ink-800 overflow-hidden">
          <div className="h-1 rounded-full bg-brand-500 transition-[width] duration-500"
            style={{ width: `${it.pct || 0}%` }} />
        </div>
      )}
    </div>
  );
}

export default function QueuePanel() {
  const [batch, setBatch] = useState([]);
  const [items, setItems] = useState([]);
  const [conc, setConc] = useState(1);
  // User vừa đổi "luồng song song": response poll đang bay có thể mang giá trị cũ
  // -> bỏ qua setConc từ poll trong 3s để dropdown không nhảy ngược.
  const concTouchRef = useRef(0);

  useEffect(() => {
    let alive = true;
    const tick = () => {
      getBatch().then((d) => { if (alive) {
        setBatch(d.items || []);
        if (Date.now() - concTouchRef.current > 3000) setConc(d.concurrency || 1);
      } }).catch(() => {});
      getQueue().then((it) => alive && setItems(it)).catch(() => {});
    };
    tick();
    const id = setInterval(tick, 2000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  const refresh = () => getBatch().then((d) => { setBatch(d.items || []); setConc(d.concurrency || 1); }).catch(() => {});
  const doRetry = (id, step) => batchRetry(id, step).then(refresh).catch(() => {});
  const doRemove = (id) => batchRemove(id).then(refresh).catch(() => {});
  const changeConc = (n) => { concTouchRef.current = Date.now(); setConc(n); setBatchConcurrency(n).then(refresh).catch(() => {}); };

  const activeBatch = batch.filter((b) => ["queued", "running"].includes(b.status)).length;

  return (
    <div className="p-7 max-w-3xl space-y-6">
      {/* Hàng đợi dựng video (lồng tiếng / recap) */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <div>
            <div className="lbl !mb-0">📋 Hàng đợi dựng video</div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Lồng tiếng / Recap nhiều video. Thêm ở tab tương ứng → “➕ Thêm vào hàng đợi”.
              Bấm ô bước bị lỗi để chạy lại đúng bước đó.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-slate-400 whitespace-nowrap"
              title="Số video xử lý cùng lúc. 1 = tuần tự (an toàn nhất). Tăng 2-3 khi dùng TTS/LLM đám mây hoặc máy nhiều nhân + RAM dư; Whisper/ffmpeg nặng CPU nên tăng nhiều có thể chậm hơn & tốn RAM.">
              ⚙ Luồng song song
              <select className="inp !py-1 !px-1.5 text-xs !w-auto" value={conc}
                onChange={(e) => changeConc(Number(e.target.value))}>
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            {batch.some((b) => ["done", "failed"].includes(b.status)) && (
              <button className="btn-ghost text-xs py-1.5 whitespace-nowrap"
                onClick={() => batchClear().then(refresh).catch(() => {})}>Dọn xong/lỗi</button>
            )}
          </div>
        </div>
        {batch.length === 0 ? (
          <div className="card text-sm text-slate-600">Chưa có video nào trong hàng đợi.</div>
        ) : (
          <div className="space-y-2">
            {activeBatch > 0 && (
              <div className="text-[11px] text-slate-500">Đang xử lý {activeBatch} mục…</div>
            )}
            {batch.map((it) => (
              <BatchItem key={it.id} it={it} onRetry={doRetry} onRemove={doRemove} />
            ))}
          </div>
        )}
      </div>

      {/* Hàng đợi AI Studio (giữ nguyên) */}
      {items.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="lbl !mb-0">🎬 Hàng đợi AI Studio</div>
            <button className="btn-ghost text-xs py-1.5"
              onClick={() => clearQueue().then(() => setItems((p) =>
                p.filter((x) => ["queued", "running"].includes(x.status)))).catch(() => {})}>
              Dọn mục đã xong
            </button>
          </div>
          <div className="space-y-2">
            {items.map((it) => {
              const st = STATUS[it.status] || STATUS.queued;
              return (
                <div key={it.id} className="card !py-3 flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-slate-200 truncate">{it.idea}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {base(it.out_path)}
                      {it.status === "running" && it.last ? " · " + it.last : ""}
                      {it.status === "failed" && it.error ? " · " + it.error : ""}
                    </div>
                  </div>
                  <div className={`text-xs whitespace-nowrap ${st.cls}`}>{st.label}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
