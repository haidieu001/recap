import React, { useEffect, useRef, useState } from "react";
import { genVeo, getConfig } from "./api.js";

function copy(text) {
  try { navigator.clipboard.writeText(text); } catch (e) { /* ignore */ }
}

export default function VeoDramaPanel() {
  const [product, setProduct] = useState("");
  const [desc, setDesc] = useState("");
  const [nScenes, setNScenes] = useState(6);
  const [market, setMarket] = useState("Việt Nam");
  const [audience, setAudience] = useState("");
  const [llm, setLlm] = useState("deepseek");
  const [keys, setKeys] = useState({});
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const [err, setErr] = useState("");
  const [copiedAll, setCopiedAll] = useState(false);
  const outRef = useRef(null);

  useEffect(() => {
    getConfig().then((c) => {
      setKeys({ gemini_key: c.gemini_key || "", openai_key: c.openai_key || "",
        deepseek_key: c.deepseek_key || "", gemini_web_psid: c.gemini_web_psid || "",
        gemini_web_psidts: c.gemini_web_psidts || "" });
      if (c.llm_provider) setLlm(c.llm_provider);
    }).catch(() => {});
  }, []);

  const llmKey = () =>
    llm === "gemini_web"
      ? (keys.gemini_web_psid
          ? keys.gemini_web_psid + String.fromCharCode(31) + (keys.gemini_web_psidts || "")
          : "")
      : llm === "openai" ? keys.openai_key
      : llm === "deepseek" ? keys.deepseek_key : keys.gemini_key;

  async function doGen() {
    if (!product.trim()) return setErr("⚠ Nhập tên sản phẩm.");
    if (!llmKey()) return setErr("⚠ Cần API key LLM (" + llm + ") ở Cài đặt.");
    setBusy(true); setErr(""); setRes(null); setCopiedAll(false);
    try {
      const r = await genVeo({ product: product.trim(), description: desc.trim(),
        n_scenes: Number(nScenes), market, audience,
        llm_provider: llm, llm_api_key: llmKey() });
      setRes(r);
      setTimeout(() => outRef.current?.scrollIntoView({ behavior: "smooth" }), 60);
    } catch (e) { setErr("❌ " + e.message); } finally { setBusy(false); }
  }

  function copyAll() {
    if (!res) return;
    copy((res.veo_prompts || []).join("\n\n"));
    setCopiedAll(true); setTimeout(() => setCopiedAll(false), 1500);
  }

  return (
    <div className="p-7 space-y-5 max-w-4xl mx-auto">
      <section className="card">
        <div className="lbl">🎭 Kịch bản nhân vật + prompt Veo (drama bán hàng 3D)</div>
        <p className="text-xs text-slate-400 mb-3">
          Sinh storyboard đa nhân vật kiểu Pixar + prompt Veo GIỮ NHẤT QUÁN nhân vật &amp; sản phẩm
          để dán thẳng vào Google Flow/Veo. Hợp video affiliate TikTok/Reels.
        </p>
        <div className="space-y-3">
          <input className="inp" value={product} onChange={(e) => setProduct(e.target.value)}
            placeholder="Tên sản phẩm (vd: Bột Mầm Đậu Nành Amabi 500G Đắk Lắk nguyên xơ)" />
          <textarea className="inp min-h-[80px]" value={desc} onChange={(e) => setDesc(e.target.value)}
            placeholder="Mô tả / dữ liệu sản phẩm THẬT (thành phần, công dụng, cách dùng) — app không bịa, chỉ dùng dữ liệu này." />
          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <div className="lbl">Số cảnh</div>
              <input type="number" min={4} max={10} className="inp" value={nScenes}
                onChange={(e) => setNScenes(e.target.value)} />
            </div>
            <div>
              <div className="lbl">Thị trường</div>
              <input className="inp" value={market} onChange={(e) => setMarket(e.target.value)} />
            </div>
            <div>
              <div className="lbl">Đối tượng</div>
              <input className="inp" value={audience} onChange={(e) => setAudience(e.target.value)}
                placeholder="vd: phụ nữ 25-40" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button className="btn-brand px-6 py-2.5" onClick={doGen} disabled={busy}>
              {busy ? "⏳ Đang viết…" : "🎬 Sinh kịch bản + prompt Veo"}
            </button>
            <span className="text-xs text-slate-500">LLM: {llm} (đổi ở Cài đặt)</span>
          </div>
          {err && <p className="text-sm text-amber-400">{err}</p>}
        </div>
      </section>

      {res && (
        <div ref={outRef} className="space-y-5">
          {/* META */}
          <section className="card space-y-2">
            <div className="lbl">Metadata</div>
            <Row label="Cover" value={res.cover} />
            <Row label="Caption" value={res.caption} multiline />
            <Row label="Hashtag" value={(res.hashtags || []).join(" ")} />
            <Row label="Thẻ sản phẩm" value={res.product_tag} mono />
          </section>

          {/* Storyboard thoại */}
          <section className="card">
            <div className="flex items-center justify-between mb-2">
              <div className="lbl !mb-0">Storyboard — thoại từng cảnh ({res.scenes?.length || 0})</div>
              <span className="text-xs text-slate-500">Nhân vật: {(res.cast || []).map((c) => c.name).join(", ")}</span>
            </div>
            <div className="space-y-2">
              {(res.scenes || []).map((s, i) => (
                <div key={i} className="grid grid-cols-[28px_1fr] gap-2 text-sm">
                  <div className="text-xs font-mono text-slate-500 pt-0.5">{i + 1}</div>
                  <div>
                    <span className="text-brand-300 font-medium">[{s.speaker}]</span>{" "}
                    <span className="text-slate-200">{s.dialogue}</span>
                    <span className="text-[11px] text-slate-500"> ({s.word_count} từ · {s.mood})</span>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Veo prompts — copy được */}
          <section className="card">
            <div className="flex items-center justify-between mb-2">
              <div className="lbl !mb-0">🎬 Prompt Veo/Flow — dán thẳng vào từng cảnh</div>
              <button className="btn-brand text-xs py-1.5" onClick={copyAll}>
                {copiedAll ? "✓ Đã copy tất cả" : "📋 Copy tất cả"}
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mb-2">
              Cảnh 1 chứa MASTER STYLE (định nghĩa nhân vật). Các cảnh sau dùng thẻ [character:…] + @sản phẩm để Veo giữ nhất quán.
            </p>
            <div className="space-y-2">
              {(res.veo_prompts || []).map((p, i) => (
                <div key={i} className="rounded-xl bg-ink-950/70 border border-white/5 p-3">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] text-slate-500">Cảnh {i + 1}</span>
                    <button className="text-xs text-brand-300 hover:text-brand-200" onClick={() => copy(p)}>📋 Copy</button>
                  </div>
                  <div className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-40 overflow-auto">{p}</div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function Row({ label, value, multiline, mono }) {
  const [c, setC] = useState(false);
  return (
    <div className="flex items-start gap-2">
      <div className="w-24 shrink-0 text-xs text-slate-500 pt-1.5">{label}</div>
      <div className={`inp flex-1 !py-1.5 ${mono ? "font-mono text-xs" : "text-sm"} ${multiline ? "whitespace-pre-wrap" : "truncate"}`}>{value}</div>
      <button className="text-xs text-brand-300 hover:text-brand-200 pt-1.5"
        onClick={() => { copy(value); setC(true); setTimeout(() => setC(false), 1200); }}>
        {c ? "✓" : "📋"}
      </button>
    </div>
  );
}
