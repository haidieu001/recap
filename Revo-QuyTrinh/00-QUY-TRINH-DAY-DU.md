# Revo Studio — Toàn bộ quy trình & cách thức (rút từ chính app)

Tài liệu này mô tả đầy đủ cách Revo Studio hoạt động, dựng lại từ code đã giải nén
(backend Python + frontend Electron/React + các file "bộ não" gốc). Dùng làm bản
thiết kế nếu bạn muốn tái tạo.

Kèm theo trong thư mục này:
- `channel_engines/` — 27 "bộ não" gốc (system prompt cho từng ngách video faceless)
- `aff_engines/` — 18 engine cho video quảng cáo sản phẩm/affiliate
- `channel_engines/_TEMPLATE.md` + `README.md` — khung chuẩn + cách hệ thống nạp engine

---

## 0. Kiến trúc tổng thể

| Lớp | Công nghệ | Vai trò |
|---|---|---|
| UI | Electron + React + Tailwind + Zustand | Giao diện, dashboard, hàng đợi |
| Backend | Python FastAPI (PyInstaller) | Điều phối pipeline, job queue, DB |
| STT | faster-whisper + ctranslate2 | Nhận diện giọng (Recap) |
| Tách nhạc/giọng | Demucs | Bóc voice khỏi nhạc nền (Recap) |
| Sinh hình/clip | **Google Flow (Veo/Imagen), Meta AI, ChatGPT** | Tạo ảnh + video mỗi cảnh — qua **trình duyệt nhúng** |
| Sinh chữ (LLM) | Gemini AI Studio (+ tuỳ chọn khác) | Ý tưởng, kịch bản, storyboard, SEO |
| TTS | Kokoro (local, có VN), ElevenLabs, Azure, Gemini TTS, OmniVoice/OpenVoice (clone) | Giọng đọc |
| Nhạc nền | Pexels/Pixabay + kho nhạc | Nhạc + footage |
| Dựng phim | PyAV (ffmpeg) | Ghép ảnh/clip + giọng + nhạc + phụ đề |
| Tải video | yt-dlp + crawler TikTok/Douyin/Bilibili | Nguồn cho Recap |

**Cơ chế kinh tế cốt lõi:** Revo KHÔNG mua API sinh ảnh/video. Nó **tự động hoá tài
khoản Google Flow miễn phí của người dùng** qua một Chromium nhúng (profile
`flow-chrome`, mục "Tài khoản Flow"). App mở Flow/AI Studio trong tab ẩn, dán prompt,
đợi Veo/Imagen render, tải kết quả. Hỗ trợ nhiều tài khoản để xoay vòng quota.

---

## 1. Hai loại project (pipeline)

### A) RECAP — làm lại video có sẵn
Chuỗi bước (job steps, đọc trực tiếp từ code):

```
Tải video (yt-dlp)
  → Tách audio
  → Tách giọng/nhạc (Demucs)          ← giữ lại nhạc nền gốc, bỏ giọng cũ
  → Nhận diện giọng (faster-whisper)  ← ra phụ đề có timestamp
  → Dịch phụ đề (LLM)
  → Nâng cấp Premium (tuỳ chọn)
  → Tạo giọng đọc (TTS)               ← đọc bản dịch, khớp timestamp
  → Render Preview
  → Xuất video
```

### B) AI STUDIO — tạo video faceless từ số 0
Đây là phần "tạo kịch bản + tự động dựng video phối nhiều kiểu". Chi tiết ở mục 2–5.

```
Cấu hình kênh (chọn "bộ não")
  → Stage 1: Sinh 5 ý tưởng
  → (duyệt ý tưởng)
  → Stage 2: Viết kịch bản + cắt câu thành SubtitleSegment (có timestamp)
  → (duyệt kịch bản)
  → Stage 3: Sinh prompt ảnh/clip cho TỪNG timestamp (gắn cờ image | video)
  → Sinh hình: Google Flow (Imagen=ảnh, Veo=clip) / Meta / ChatGPT
  → Tạo giọng đọc (TTS)
  → Ghép nhạc nền (Pexels/Pixabay)
  → Dựng phim (PyAV: Ken Burns + transition + burn phụ đề + mix nhạc)
  → Stage 4: SEO (title/description/tags) + thumbnail
  → Xuất video
```

---

## 2. "Bộ não" (Channel Engine) — trái tim của AI Studio

Mỗi ngách (Tài chính, Khắc kỷ, True crime, Vũ trụ…) = **1 file .md** vừa là dữ liệu
máy-đọc (YAML frontmatter) vừa là **system prompt** cho LLM. Khi tạo kênh, user chọn
1 engine; engine đó được nạp cho cả 4 stage.

**Frontmatter (máy đọc)** — nạp vào cấu hình Flow/TTS:
- `style_anchor` — câu MỞ ĐẦU mọi prompt ảnh (khoá phong cách)
- `style_lock` — câu ĐÓNG mọi prompt ảnh, viết negative dạng khẳng định (vì Flow/Imagen
  không có ô negative): vd `"flat 2D, no photographic texture, 16:9"`
- `recurring_character` — chuỗi mô tả nhân vật/chủ thể cố định (giữ đồng nhất)
- `palette` (mã hex), `aspect_ratio`, `narration_pov`, `narration_tone`,
  `tts_mood`, `music_mood`, `series_mode` (anthology/serial)

**Body (system prompt)** gồm:
- **CHANNEL KNOWLEDGE BASE** — DNA nội dung + DNA hình ảnh (nạp sẵn, "đừng hỏi lại")
- **4 STAGE** (mục 3)
- **OPERATOR RULES** — luật bất biến

> Xem `channel_engines/_TEMPLATE.md` để có khung trống, và
> `channel_engines/05-stoicism-philosophy.md` để có 1 ví dụ hoàn chỉnh.

---

## 3. Cơ chế 4 Stage (prompt engine)

| Stage | Đầu vào | Việc | Đầu ra |
|---|---|---|---|
| **1 · Ý tưởng** | cấu hình kênh + Viral Topic Angles của ngách | sinh 5 chủ đề viral, tránh trùng | bảng 5 ý tưởng |
| **2 · Kịch bản** | ý tưởng đã chọn + Script DNA | viết lời thuyết minh theo hook/nhịp/giọng của ngách | script + **các câu có timestamp (~4s/câu)** |
| **3 · Storyboard** | script + timestamp + Visual Style DNA | mỗi timestamp → 1 prompt ảnh; vài beat gắn cờ `video` | list prompt (lô 20), mỗi cái tag `image`/`video` |
| **4 · SEO** | script | tiêu đề <70 ký tự + mô tả + 15–25 hashtag + 25–40 tag | metadata YouTube |

**Điểm mấu chốt của Stage 3 (đồng nhất phong cách):**
- MỌI prompt bắt đầu bằng `style_anchor`, kết thúc bằng `style_lock`.
- Nhân vật/chủ thể chèn `recurring_character` để mọi cảnh trông cùng thế giới.
- Aspect ratio đặt trong UI Flow (không dùng cờ `--ar` kiểu Midjourney).
- "Character reference": tạo 1 ảnh định danh làm *ingredient* trong Flow (tối đa 3).

**Trong app khác gì prompt gốc:** prompt gốc (chạy tay trong ChatGPT) chờ user reply
giữa từng stage. App biến 4 stage thành **pipeline tự nối tiếp** (preset
`ai_studio_full`): dữ liệu truyền giữa các step qua DB, chỗ "chờ user" → thay bằng
**bước duyệt** trên Dashboard/Telegram, không hỏi lại giữa chừng.

---

## 4. Cơ chế "phối kết hợp nhiều kiểu" (ảnh tĩnh + clip động)

Tùy chọn **Chế độ hình** (visual_mode):
- **Toàn bộ là video** — mọi cảnh thành clip Veo
- **Trộn ảnh + video (~50/50)** — cảnh động xen cảnh tĩnh ← "phối nhiều kiểu"
- **Toàn bộ là ảnh** — chỉ ảnh tĩnh + Ken Burns

Cách quyết định cảnh nào là clip: ở Stage 3, pipeline gắn cờ `media_type:"video"` cho
**cảnh mở đầu (hook) + vài beat cao trào** (clip Veo ~8s, chỉ mô tả ĐÚNG 1 chuyển động
nhỏ + 1 camera move chậm). Các cảnh còn lại là ảnh tĩnh. Khung đầu của clip vẫn phải
đọc được như 1 ảnh đúng style — nếu Veo lỗi thì tái dùng làm ảnh Ken Burns (fallback).

**Nhà cung cấp hình** (img_provider): Google Flow (Veo/Imagen) · Meta AI · ChatGPT
(chỉ ảnh → khoá về "toàn bộ ảnh"). Cộng **kho tư liệu** Pexels/Pixabay chèn footage thật.

---

## 5. Khâu "Dựng phim" (assembly, PyAV/ffmpeg)

Ghép theo **timeline của phụ đề** (mỗi SubtitleSegment = 1 mốc):
1. Đặt mỗi ảnh/clip vào đúng mốc thời gian câu narration của nó.
2. Ảnh tĩnh → **Ken Burns** (pan/zoom chậm); giữa các cảnh → **transition/crossfade**.
3. **Burn phụ đề** cứng vào khung hình.
4. Trộn **giọng đọc TTS** (tuyến chính) + **nhạc nền** (giảm nhỏ) — có thể ducking.
5. Xuất video + thumbnail + metadata SEO.

---

## 6. Đồng bộ, tự động hoá & duyệt

- **Đồng bộ nhân vật:** *cả kênh* (nhân vật cố định dùng lại mọi video, vd người dẫn)
  hoặc *trong video* (mỗi video một dàn nhân vật mới).
- **Chế độ duyệt:** *duyệt kịch bản trước* → *duyệt ý tưởng rồi chạy thẳng* →
  *tự động hoàn toàn*.
- **Lịch tự động:** đặt "giờ đề xuất" → app tự sản xuất video theo lịch (dây chuyền).
- **Hàng đợi (queue):** mỗi bước có trạng thái pending/queued/running/success/failed,
  có nút "Thử lại bước" / "Chỉ chạy bước này" → sửa lỗi từng khâu không chạy lại cả chuỗi.

---

## 7. Tuỳ chọn giọng đọc (TTS)

- **Kokoro** — local, miễn phí; có bản **Kokoro Việt Nam** (`contextboxai/Kokoro-Vietnamese`).
- **ElevenLabs / Azure / Gemini TTS** — chất lượng cao, cần key.
- **OmniVoice / OpenVoice** — clone giọng đa ngữ (OmniVoice cần GPU NVIDIA).
- Có Voice Design (tạo giọng từ mô tả) + clone từ mẫu.

---

## 8. Tóm tắt logic một dòng

Revo AI Studio = **prompt-engine 4 stage** (ý tưởng → kịch bản có timestamp → storyboard
ảnh/clip → SEO) + **robot-hoá trình duyệt Google Flow** để sinh hình miễn phí +
**ffmpeg ghép** ảnh/clip/giọng/nhạc/phụ đề, chạy tự động theo lịch với các chốt duyệt.
"Phối nhiều kiểu" = tham số trộn tỉ lệ ảnh-tĩnh/clip-động ở Stage 3 + assembly.
