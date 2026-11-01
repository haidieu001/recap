import React, { useEffect, useRef, useState } from "react";
import {
  exportVoice,
  getConfig,
  getVoices,
  getVoiceProStatus,
  openExternal,
  pickFolder,
  pickOpen,
  previewVoice,
  startVoiceProCaptcha,
  startVoiceProMinimax,
} from "./api.js";

const PROVIDERS = [
  { id: "edge", label: "Edge-TTS — Miễn phí hoàn toàn (Microsoft Azure)", desc: "Giọng đọc mượt mà từ đám mây Microsoft. Không cần API key, không cần captcha." },
  { id: "kokoro", label: "Kokoro — Miễn phí, chạy offline (14 giọng Việt)", desc: "Chạy offline, tốc độ nhanh, chuẩn dấu thanh điệu." },
  { id: "elevenlabs", label: "ElevenLabs — Cần API key (Cực kỳ cảm xúc)", desc: "Chất lượng giọng nói hàng đầu thế giới. Nhập xi-api-key để dùng." },
  { id: "minimax", label: "MiniMax — Cần API key (Siêu tự nhiên & đọc truyện)", desc: "Công nghệ T2A mới nhất, giọng đọc truyền cảm số 1 Châu Á." },
  { id: "openai", label: "OpenAI — Cần API key (Alloy, Echo, Nova...)", desc: "Giọng đọc AI tiêu chuẩn từ OpenAI TTS-1." },
  { id: "vixtts", label: "viXTTS — Clone giọng (Offline)", desc: "Clone giọng đọc từ file audio mẫu 10-20s." },
];

const SAMPLE_TEXTS = {
  narrate: "Chào mừng các bạn đã quay trở lại với kênh. Hôm nay chúng ta sẽ cùng khám phá một câu chuyện đầy bí ẩn và bất ngờ mà ít người từng được nghe kể.",
  story: "Màn đêm buông xuống tĩnh mịch, bao trùm lên ngôi làng cổ kính một màu xám xịt. Từ đằng xa, tiếng bước chân chầm chậm vang lên giữa làn sương lạnh giá.",
  news: "Bản tin hôm nay: Thị trường công nghệ tiếp tục chứng kiến sự bùng nổ mạnh mẽ của các giải pháp trí tuệ nhân tạo thế hệ mới với hiệu suất vượt trội.",
  review: "Nhìn chung, đây là một tác phẩm được đầu tư vô cùng chỉn chu từ mặt hình ảnh cho đến âm thanh, mang lại trải nghiệm mãn nhãn cho người xem.",
};

export default function VoiceStudioPanel({ onUseInProject }) {
  const [text, setText] = useState(
    "Xin chào! Đây là VoiceStudio — công cụ tạo giọng nói AI chất lượng cao với ElevenLabs, MiniMax, Kokoro và Edge."
  );
  const [provider, setProvider] = useState("edge");
  const [voices, setVoices] = useState([]);
  const [voice, setVoice] = useState("");
  const [customVoice, setCustomVoice] = useState("");
  const [rate, setRate] = useState(0);
  const [outputDir, setOutputDir] = useState("");
  const [previewUrl, setPreviewUrl] = useState(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState("");
  const [history, setHistory] = useState([]);
  const [keys, setKeys] = useState({});
  const [voicePro, setVoicePro] = useState(null);

  const audioRef = useRef(null);

  const refreshVoicePro = () => {
    getVoiceProStatus().then((st) => setVoicePro(st)).catch(() => {});
  };

  useEffect(() => {
    refreshVoicePro();
    const timer = setInterval(refreshVoicePro, 3000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    getConfig().then((c) => {
      setKeys(c || {});
      if (c?.voice_output_dir) setOutputDir(c.voice_output_dir);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    let stale = false;
    getVoices(provider, "").then((vs) => {
      if (stale) return;
      setVoices(vs || []);
      if (vs && vs.length > 0) {
        setVoice((cur) => (vs.some((v) => v.id === cur) ? cur : vs[0].id));
      } else {
        setVoice("");
      }
    }).catch(() => { if (!stale) setVoices([]); });
    return () => { stale = true; };
  }, [provider]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  function getApiKey() {
    if (provider === "elevenlabs") return keys.elevenlabs_key || "";
    if (provider === "minimax") return keys.minimax_key || "";
    if (provider === "openai") return keys.openai_key || "";
    return null;
  }

  const effectiveVoice = customVoice.trim() || voice;

  async function handlePreview() {
    if (!text.trim()) {
      setLog("⚠ Vui lòng nhập văn bản cần đọc.");
      return;
    }
    const key = getApiKey();
    if (provider === "openai" && !key) {
      setLog("⚠ OpenAI TTS cần API key. Vào Cài đặt → Giọng nói để nhập key.");
      return;
    }

    setBusy(true);
    setLog(`⏳ Đang tạo audio nghe thử (${provider.toUpperCase()}${!key ? " No-API" : ""})…`);
    try {
      const url = await previewVoice({
        provider,
        voice: effectiveVoice,
        rate: `${rate >= 0 ? "+" : ""}${rate}%`,
        api_key: key || undefined,
        text: text.trim(),
      });
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setLog("✅ Đã tạo xong giọng thử! Bấm phát trên thanh audio bên dưới.");
    } catch (e) {
      setLog("❌ Lỗi tạo giọng thử: " + e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleExport() {
    if (!text.trim()) {
      setLog("⚠ Vui lòng nhập văn bản cần đọc.");
      return;
    }
    const key = getApiKey();
    if (provider === "openai" && !key) {
      setLog("⚠ OpenAI TTS cần API key. Vào Cài đặt → Giọng nói để nhập key.");
      return;
    }

    setBusy(true);
    setLog(`⏳ Đang xuất file MP3 (${provider.toUpperCase()}${!key ? " No-API" : ""})…`);
    try {
      const res = await exportVoice({
        provider,
        voice: effectiveVoice,
        rate: `${rate >= 0 ? "+" : ""}${rate}%`,
        api_key: key || undefined,
        text: text.trim(),
        out_dir: outputDir.trim() || undefined,
      });
      if (res.ok && res.out_path) {
        setLog(`🎉 Xuất file thành công: ${res.out_path}`);
        setHistory((prev) => [
          { path: res.out_path, filename: res.filename, provider: `${provider}${!key ? " (No-API)" : ""}`, time: new Date().toLocaleTimeString() },
          ...prev.slice(0, 9),
        ]);
      } else {
        setLog("❌ Xuất file không thành công.");
      }
    } catch (e) {
      setLog("❌ Lỗi xuất audio: " + e.message);
    } finally {
      setBusy(false);
    }
  }

  async function browseOutDir() {
    const p = await pickFolder();
    if (p) setOutputDir(p);
  }

  const charCount = text.length;
  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;
  const estimatedSeconds = Math.round(wordCount / 2.8);

  const selectedProviderMeta = PROVIDERS.find((p) => p.id === provider);

  return (
    <div className="p-7 space-y-6 max-w-5xl mx-auto">
      {/* Header Studio */}
      <div className="flex items-center justify-between flex-wrap gap-4 pb-4 border-b border-white/5">
        <div>
          <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2">
            <span>🔊</span> Studio Tạo Giọng Nói AI (TTS)
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Tạo giọng đọc chuyên nghiệp từ văn bản với <b>ElevenLabs</b>, <b>MiniMax</b>, <b>Kokoro</b>, <b>Edge</b> và <b>viXTTS</b>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500 bg-ink-800 px-3 py-1.5 rounded-lg border border-white/5">
            📝 {charCount} ký tự · {wordCount} từ · ~{estimatedSeconds}s đọc
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Cột trái: Văn bản & Thao tác xuất */}
        <div className="lg:col-span-2 space-y-4">
          <div className="card space-y-3">
            <div className="flex items-center justify-between">
              <span className="lbl !mb-0 font-medium">Nội dung văn bản / Kịch bản đọc</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-ghost text-xs px-2.5 py-1"
                  onClick={() => setText(SAMPLE_TEXTS.narrate)}
                >
                  📄 Mẫu thuyết minh
                </button>
                <button
                  type="button"
                  className="btn-ghost text-xs px-2.5 py-1"
                  onClick={() => setText(SAMPLE_TEXTS.story)}
                >
                  📖 Mẫu đọc truyện
                </button>
                <button
                  type="button"
                  className="btn-ghost text-xs px-2.5 py-1 text-slate-500 hover:text-red-300"
                  onClick={() => setText("")}
                >
                  Xoá
                </button>
              </div>
            </div>

            <textarea
              className="inp min-h-[220px] text-sm leading-relaxed"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Dán hoặc gõ văn bản kịch bản bạn muốn AI đọc thành giọng nói…"
            />

            {/* Thư mục lưu audio */}
            <div className="pt-2 border-t border-white/5 space-y-2">
              <span className="lbl !mb-0 text-xs">Thư mục xuất file MP3</span>
              <div className="flex gap-2">
                <input
                  className="inp text-xs flex-1"
                  value={outputDir}
                  onChange={(e) => setOutputDir(e.target.value)}
                  placeholder="Mặc định: ~/VoiceStudio/output (để trống để tự lưu)"
                />
                <button
                  type="button"
                  className="btn-ghost text-xs px-3 py-1.5 whitespace-nowrap"
                  onClick={browseOutDir}
                >
                  📁 Chọn thư mục…
                </button>
              </div>
            </div>

            {/* Nút hành động chính */}
            <div className="flex items-center gap-3 pt-3 flex-wrap">
              <button
                type="button"
                className="btn-brand px-6 py-2.5 text-sm flex items-center gap-2 font-medium"
                onClick={handlePreview}
                disabled={busy}
              >
                {busy ? "⏳ Đang tạo…" : "▶ Nghe thử (Preview)"}
              </button>

              <button
                type="button"
                className="btn-ghost px-5 py-2.5 text-sm flex items-center gap-2 font-medium bg-brand-600/20 border border-brand-500/40 text-brand-200 hover:bg-brand-600/30"
                onClick={handleExport}
                disabled={busy}
              >
                ⬇ Xuất file MP3
              </button>

              {onUseInProject && (
                <button
                  type="button"
                  className="btn-ghost text-xs px-3 py-2 text-slate-400 hover:text-white"
                  onClick={() => onUseInProject(text)}
                >
                  🎬 Đưa sang Video có sẵn →
                </button>
              )}
            </div>

            {/* Thanh audio nghe thử */}
            {previewUrl && (
              <div className="pt-3 border-t border-white/5">
                <div className="text-xs text-slate-400 mb-1.5 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                  Trình phát âm thanh xem trước:
                </div>
                <audio ref={audioRef} src={previewUrl} controls autoPlay className="w-full h-10 rounded-lg" />
              </div>
            )}

            {/* Thông báo trạng thái */}
            {log && (
              <div className={`text-xs p-2.5 rounded-lg border ${
                log.startsWith("❌") ? "bg-red-500/10 border-red-500/30 text-red-300"
                : log.startsWith("⚠") ? "bg-amber-500/10 border-amber-500/30 text-amber-300"
                : "bg-brand-500/10 border-brand-500/30 text-slate-200"
              }`}>
                {log}
              </div>
            )}
          </div>

          {/* Lịch sử xuất file */}
          {history.length > 0 && (
            <div className="card space-y-2">
              <span className="lbl text-xs">📂 Các file MP3 vừa tạo trong phiên:</span>
              <div className="space-y-1.5 max-h-48 overflow-auto">
                {history.map((h, i) => (
                  <div key={i} className="flex items-center justify-between text-xs bg-ink-800/80 p-2 rounded-lg border border-white/5">
                    <div className="min-w-0 flex-1 pr-2">
                      <span className="font-mono text-brand-300">{h.filename}</span>
                      <span className="text-slate-500 text-[11px] block truncate">{h.path}</span>
                    </div>
                    <span className="text-[10px] text-slate-500 uppercase px-2 py-0.5 rounded bg-white/5">{h.provider} · {h.time}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Cột phải: Cấu hình giọng đọc */}
        <div className="space-y-4">
          <div className="card space-y-4">
            <div className="lbl">Thiết lập giọng đọc</div>

            {/* Nhà cung cấp */}
            <div>
              <label className="text-xs text-slate-400 block mb-1.5">Nhà cung cấp giọng (TTS Engine)</label>
              <select
                className="inp text-sm font-medium"
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value);
                  setCustomVoice("");
                }}
              >
                {PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
              {selectedProviderMeta?.desc && (
                <p className="text-[11px] text-slate-400 mt-1.5 leading-relaxed">
                  💡 {selectedProviderMeta.desc}
                </p>
              )}
            </div>

            {/* Chọn giọng */}
            <div>
              <label className="text-xs text-slate-400 block mb-1.5">Giọng đọc</label>
              <select
                className="inp text-sm mb-2"
                value={voice}
                onChange={(e) => setVoice(e.target.value)}
              >
                {voices.map((v) => (
                  <option key={v.id} value={v.id}>{v.label}</option>
                ))}
              </select>

              {/* Ô nhập Voice ID tùy chỉnh cho ElevenLabs & MiniMax */}
              {(provider === "elevenlabs" || provider === "minimax") && (
                <div className="space-y-1 mt-2 bg-ink-800/60 p-2.5 rounded-lg border border-white/5">
                  <span className="text-[11px] text-slate-400 block">Hoặc nhập Voice ID riêng (Clone voice):</span>
                  <input
                    className="inp text-xs"
                    value={customVoice}
                    onChange={(e) => setCustomVoice(e.target.value)}
                    placeholder={provider === "elevenlabs" ? "vd: pNInz6obpgDQGcFmaJgB" : "vd: male-qn-qingse"}
                  />
                  {customVoice && (
                    <span className="text-[10px] text-brand-300 block">✓ Đang dùng Voice ID tùy chỉnh: {customVoice}</span>
                  )}
                </div>
              )}
            </div>

            {/* Tốc độ đọc */}
            <div>
              <div className="flex justify-between text-xs text-slate-400 mb-1">
                <span>Tốc độ phát âm:</span>
                <span className="font-mono text-brand-300 font-bold">{rate >= 0 ? `+${rate}%` : `${rate}%`}</span>
              </div>
              <input
                type="range"
                min={-50}
                max={50}
                value={rate}
                className="w-full accent-brand-500"
                onChange={(e) => setRate(Number(e.target.value))}
              />
              <div className="flex justify-between text-[10px] text-slate-600 mt-0.5">
                <span>Chậm (-50%)</span>
                <span>Chuẩn (0%)</span>
                <span>Nhanh (+50%)</span>
              </div>
            </div>

            {/* Trạng thái API Key */}
            <div className="pt-3 border-t border-white/5">
              <span className="lbl text-xs !mb-1.5">Trạng thái xác thực &amp; API Key</span>
              {provider === "kokoro" || provider === "edge" ? (
                <div className="text-xs text-emerald-400/90 bg-emerald-500/10 p-2.5 rounded-lg border border-emerald-500/20 flex items-center gap-1.5">
                  <span>✓</span> Hoàn toàn miễn phí, không yêu cầu API key.
                </div>
              ) : provider === "elevenlabs" ? (
                <div className="space-y-2">
                  <div className="text-xs p-2.5 rounded-lg border bg-emerald-500/10 border-emerald-500/20 text-emerald-300 flex items-center justify-between">
                    <span>✨ Chế độ No-API ({voicePro?.dir ? voicePro.dir.split("\\").slice(-2).join("\\") : "voice_pro"})</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 font-medium">
                      {voicePro?.captcha?.has_api_key
                        ? "✓ Có API key"
                        : voicePro?.captcha?.has_auth_token
                        ? `✓ Đã đăng nhập (${voicePro.captcha.expires_in}s)`
                        : voicePro?.captcha?.has_token
                        ? `✓ CAPTCHA token (${voicePro.captcha.expires_in}s)`
                        : (voicePro?.captcha?.running
                          ? (voicePro.captcha.needs_login ? "🌐 Chờ đăng nhập..." : "⏳ Đang xử lý...")
                          : voicePro?.captcha?.has_saved_login
                          ? "✓ Đã lưu phiên"
                          : "Chưa đăng nhập")}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    {voicePro?.captcha?.has_api_key
                      ? `✅ Đã đăng nhập ElevenLabs (${voicePro.captcha.token_preview || "***"}). Bạn có thể tạo giọng ngay.`
                      : voicePro?.captcha?.has_auth_token
                      ? `✅ Phiên đăng nhập ElevenLabs đang hoạt động và sẽ được tự gia hạn. Bạn có thể tạo giọng ngay.`
                      : voicePro?.captcha?.has_token
                      ? `✅ hCaptcha token đang sẵn sàng (${voicePro.captcha.expires_in}s). Bạn có thể tạo giọng ngay.`
                      : voicePro?.captcha?.needs_login
                      ? "🌐 Cửa sổ Firefox đã mở — hãy đăng nhập tài khoản ElevenLabs của bạn..."
                      : voicePro?.captcha?.has_saved_login
                      ? "✅ Phiên ElevenLabs đã được lưu. App sẽ khôi phục và tự gia hạn phiên trong Camoufox."
                      : "Bấm 'Xác thực Camoufox' để đăng nhập và lưu phiên ElevenLabs."}
                  </p>
                  <div className="flex gap-2 flex-wrap">
                    {!voicePro?.captcha?.has_api_key && !voicePro?.captcha?.has_auth_token && !voicePro?.captcha?.has_token && (
                      <button
                        type="button"
                        className="btn-brand text-xs px-2.5 py-1.5 flex-1"
                        onClick={() => {
                          setLog("⏳ Đang mở một cửa sổ Camoufox để xác thực ElevenLabs…");
                          startVoiceProCaptcha()
                            .then(() => {
                              setLog("✅ Camoufox đã mở — phiên đăng nhập sẽ được lưu và tự gia hạn.");
                              refreshVoicePro();
                            })
                            .catch((e) => setLog("❌ Lỗi: " + e.message));
                        }}
                      >
                        {voicePro?.captcha?.has_saved_login ? "🔄 Khôi phục phiên" : "🔐 Xác thực Camoufox"}
                      </button>
                    )}
                    {(voicePro?.captcha?.has_api_key || voicePro?.captcha?.has_saved_login) && (
                      <button
                        type="button"
                        className="btn-ghost text-xs px-2.5 py-1.5 text-red-400 border border-red-500/30 hover:bg-red-500/10 flex-1"
                        onClick={() => {
                          fetch("http://localhost:5055/api/captcha/logout", { method: "POST" })
                            .then(() => { setLog("✅ Đã đăng xuất. Bấm 'Đăng nhập' để dùng tài khoản khác."); refreshVoicePro(); })
                            .catch((e) => setLog("❌ " + e.message));
                        }}
                      >
                        🚪 Đăng xuất
                      </button>
                    )}
                    <span
                      className="btn-ghost text-xs px-2.5 py-1.5 text-slate-500 cursor-default"
                      title="Voice Pro đang chạy nội bộ tại localhost:5055"
                    >
                      ✓ localhost:5055
                    </span>
                  </div>
                  {keys.elevenlabs_key && (
                    <span className="text-[10px] text-slate-500 block">✓ Đã lưu API key riêng (sẽ ưu tiên dùng key nếu có)</span>
                  )}
                </div>

              ) : provider === "minimax" ? (
                <div className="space-y-2">
                  <div className="text-xs p-2.5 rounded-lg border bg-emerald-500/10 border-emerald-500/20 text-emerald-300 flex items-center justify-between">
                    <span>✨ Chế độ No-API ({voicePro?.dir ? voicePro.dir.split("\\").slice(-2).join("\\") : "voice_pro"})</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 font-medium">
                      {voicePro?.minimax_scraper?.has_token ? "✓ Đã đăng nhập" : "Chưa có session"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    {voicePro?.minimax_scraper?.has_token
                      ? "Session MiniMax đang sẵn sàng, bạn có thể tạo giọng ngay."
                      : "Bấm nút dưới để mở trình duyệt đăng nhập MiniMax Web lấy cookie:"}
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="btn-brand text-xs px-2.5 py-1.5 flex-1"
                      onClick={() => {
                        setLog("⏳ Đang mở cửa sổ đăng nhập MiniMax Web…");
                        startVoiceProMinimax()
                          .then(() => {
                            setLog("✅ Đã mở trình duyệt đăng nhập MiniMax.");
                            refreshVoicePro();
                          })
                          .catch((e) => setLog("❌ Lỗi: " + e.message));
                      }}
                    >
                      🌐 Đăng nhập MiniMax
                    </button>
                    <span
                      className="btn-ghost text-xs px-2.5 py-1.5 text-slate-500 cursor-default"
                      title="Voice Pro đang chạy nội bộ tại localhost:5055"
                    >
                      ✓ localhost:5055
                    </span>
                  </div>
                  {keys.minimax_key && (
                    <span className="text-[10px] text-slate-500 block">✓ Đã lưu API key riêng (sẽ ưu tiên dùng key nếu có)</span>
                  )}
                </div>
              ) : provider === "openai" ? (
                <div className="space-y-2">
                  <div className={`text-xs p-2.5 rounded-lg border ${
                    keys.openai_key ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-300" : "bg-amber-500/10 border-amber-500/20 text-amber-300"
                  }`}>
                    {keys.openai_key ? "✓ Đã có OpenAI Key" : "⚠ Chưa có OpenAI API Key"}
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-400 bg-ink-800 p-2.5 rounded-lg">
                  Model viXTTS chạy local trên CPU.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
