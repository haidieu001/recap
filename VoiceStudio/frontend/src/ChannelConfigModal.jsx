import React from "react";

// value = channel object; onChange(next); engines=[{id,name}]; onClose/onSave
export default function ChannelConfigModal({ value, onChange, engines = [], onClose, onSave }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  const missing = !value.description?.trim() || !value.direction?.trim();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col card !p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-white/5 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-100">⚙️ Cấu hình kênh</h3>
            <p className="text-xs text-slate-400 mt-0.5">Bộ não quyết định chủ đề &amp; chất riêng của kênh — dùng cho mọi video mới.</p>
          </div>
          <button className="btn-ghost text-sm" onClick={onClose}>✕</button>
        </div>

        <div className="flex-1 overflow-auto p-6 space-y-5">
          <div>
            <div className="lbl">Tên kênh</div>
            <input className="inp" value={value.name || ""} onChange={(e) => set("name", e.target.value)}
              placeholder="Vd: Recap Phim Kiếm Hiệp" />
          </div>
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <div className="lbl">Kiểu video — “bộ não” AI</div>
              <select className="inp" value={value.engine_id} onChange={(e) => set("engine_id", e.target.value)}>
                {engines.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </div>
            <div>
              <div className="lbl">Ngách của kênh <span className="text-slate-500">(gõ cụ thể để khác biệt)</span></div>
              <input className="inp" value={value.niche} onChange={(e) => set("niche", e.target.value)}
                placeholder="Vd: Sinh tồn của thợ săn voi ma mút vùng Siberia" />
            </div>
          </div>

          <div>
            <div className="lbl">Định dạng video <span className="text-slate-500">(quyết định khung hình & kiểu kịch bản)</span></div>
            <select className="inp" value={value.fmt || "youtube_long"}
              onChange={(e) => {
                const fmt = e.target.value;
                const next = { ...value, fmt };
                // tự chỉnh độ dài hợp định dạng để tránh bẫy "short 4 phút"
                if (fmt === "tiktok_short" && (value.minutes || 4) > 1.75) next.minutes = 0.9;
                if (fmt === "youtube_long" && (value.minutes || 4) < 1.5) next.minutes = 4;
                onChange(next);
              }}>
              <option value="youtube_long">Video dài — ngang 16:9 (YouTube)</option>
              <option value="tiktok_short">Video ngắn — dọc 9:16 (TikTok / Reels / Shorts)</option>
            </select>
            {(value.fmt === "tiktok_short") && (
              <p className="text-[11px] text-slate-500 mt-1.5">
                Kịch bản theo cấu trúc short-form 5 phần: hook 1 giây → vấn đề &amp; hậu quả
                → bước ngoặt → giải pháp cụ thể → CTA + câu cuối lặp hook để loop; các câu
                nối mạch nhân-quả. Khung hình tự ép dọc 720×1280. Độ dài nên 45–90 giây
                (đặt 0.75–1.5 phút ở bước 2) để đủ chỗ giải thích.
              </p>
            )}
          </div>

          <div>
            <div className="lbl">Kiểu chuỗi tập <span className="text-slate-500">(chống trùng chủ đề)</span></div>
            <select className="inp" value={value.series_type} onChange={(e) => set("series_type", e.target.value)}>
              <option value="anthology">Tuyển tập — mỗi tập một chủ đề MỚI (khuyên dùng)</option>
              <option value="series">Nối tiếp — các tập cùng một mạch chủ đề</option>
            </select>
            <p className="text-[11px] text-slate-500 mt-1.5">
              {value.series_type === "anthology"
                ? "Mỗi video một vụ án/câu chuyện/chủ đề KHÁC HẲN — chỉ giữ chung phong cách & giọng kênh. Tránh 3 video cùng 1 vụ."
                : "Các video là các phần nối tiếp cùng một mạch nội dung, có tính liên tục."}
            </p>
          </div>

          {missing && (
            <p className="text-[12px] text-amber-400/90">
              ⚠ Bạn chưa nhập Mô tả &amp; Định hướng — ý tưởng sẽ dễ chung chung và trùng với kênh khác. Nên điền 2 ô dưới.
            </p>
          )}

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <div className="lbl">Mô tả chi tiết kênh <span className="text-slate-500">(nói cụ thể về gì)</span></div>
              <textarea className="inp min-h-[120px]" value={value.description}
                onChange={(e) => set("description", e.target.value)}
                placeholder="Vd: Kênh kể chuyện sinh tồn của người tiền sử ở vùng băng giá — tập trung vào kỹ năng săn bắt, giữ lửa, và đời sống bộ lạc." />
            </div>
            <div>
              <div className="lbl">Định hướng kênh <span className="text-slate-500">(thiên về điều gì hơn)</span></div>
              <textarea className="inp min-h-[120px]" value={value.direction}
                onChange={(e) => set("direction", e.target.value)}
                placeholder="Vd: Nghiêng về cảm xúc & kịch tính sinh tồn hơn là số liệu khoa học; khán giả phổ thông yêu thích lịch sử." />
            </div>
          </div>

          <div>
            <div className="lbl">Hook của kênh <span className="text-slate-500">(câu chốt thương hiệu — AI lồng sau đoạn mở đầu)</span></div>
            <textarea className="inp min-h-[70px]" value={value.hook}
              onChange={(e) => set("hook", e.target.value)}
              placeholder="Vd: Và tôi là Anh 3 Tài Chính - Người giúp bạn biến mọi thứ thành tiền." />
          </div>

          <div className="grid sm:grid-cols-3 gap-4">
            <div>
              <div className="lbl">Độ dài video mục tiêu (phút)</div>
              <input type="number" min={1} max={20} step={0.5} className="inp"
                value={value.minutes} onChange={(e) => set("minutes", Number(e.target.value))} />
            </div>
            <div>
              <div className="lbl">Số cảnh mỗi video</div>
              <input type="number" min={3} max={40} className="inp"
                value={value.n_scenes} onChange={(e) => set("n_scenes", Number(e.target.value))} />
            </div>
            <div>
              <div className="lbl">Nguồn hình</div>
              <select className="inp" value={value.image_provider} onChange={(e) => set("image_provider", e.target.value)}>
                <option value="pollinations">AI tạo hình — miễn phí</option>
                <option value="pexels">Pexels — ảnh thật (cần key)</option>
              </select>
            </div>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-white/5 flex justify-between items-center">
          <p className="text-xs text-slate-500">Cấu hình áp dụng cho mọi ý tưởng / video mới.</p>
          <div className="flex gap-3">
            <button className="btn-ghost" onClick={onClose}>Đóng</button>
            <button className="btn-brand" onClick={onSave}>💾 Lưu cấu hình</button>
          </div>
        </div>
      </div>
    </div>
  );
}
