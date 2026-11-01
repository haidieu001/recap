# Revo/RecapVid tạo kịch bản như thế nào — Nghiên cứu chi tiết

Rút từ giải nén thực tế (channel_engines đọc được + 28 prompt .enc đã GIẢI MÃ + string trong
backend.exe/app.dll + frontend JS). Trả lời 3 câu: giải quyết thế nào · luồng ra sao · có dùng prompt không.

---

## 0. Trả lời nhanh

- **CÓ dùng prompt — và cực kỳ tinh vi.** Toàn bộ việc tạo kịch bản là *prompt engineering* nhiều tầng, không phải model tự chế.
- Có **2 hệ tạo kịch bản riêng**:
  - **AI STUDIO** (Revo Studio, Electron): làm video faceless *từ số 0* → dùng **channel_engines/*.md** làm system prompt, 4 stage.
  - **RECAP** (RecapVid, app.dll): *làm lại video có sẵn* → dùng **28 prompt .enc mã hóa**, luồng "snowball".
- **Cách gọi LLM là mấu chốt kinh tế:** cả hai **KHÔNG dùng API key trả phí** để sinh kịch bản — mà xài **tài khoản Google/Gemini web miễn phí**. Chỉ DeepSeek (dịch/SEO) dùng API key thật.

---

## 1. AI STUDIO — tạo kịch bản video faceless

### Cơ chế: "channel engine" = system prompt
Mỗi ngách (true-crime, khắc kỷ, tài chính, chiến tranh...) = 1 file `.md` gồm:
- **YAML frontmatter** (máy đọc): niche, `angles:` (angle bank), series_mode, `factual`, video_length, narration_pov/tone, style_anchor, style_lock, recurring_character, palette hex, tts_mood, aspect_ratio → cấu hình Flow/TTS.
- **Body tiếng Anh** = system prompt chạy **4 STAGE nối tiếp** (preset `ai_studio_full`):

| Stage | Việc | Đầu ra |
|---|---|---|
| 1 · Ideation | Sinh đúng 5 tiêu đề viral theo "Proven Viral Topic Angles" | bảng markdown |
| 2 · Script | Viết narration đầy đủ theo Script DNA | kịch bản plain text |
| 3 · Storyboard | Mỗi dòng timestamp → 1 image prompt (Flow/Imagen + Veo) | batch ≤20 prompt |
| 4 · Metadata | Title <70 ký tự + description + 15-25 hashtag + 25-40 tag | SEO |

### Stage 2 (viết kịch bản) — chi tiết các RULE
Mở đầu *"Once a topic is selected, generate the full narration script using these rules:"* rồi:
1. **Độ dài theo số từ** khớp thời lượng, khác nhau mỗi ngách (finance 1.200-2.200 từ; true-crime 1.800-3.000; war 2.200-3.800). Luôn ghi "X-Y words (roughly N-min at [pace] pace)".
2. **PURE NARRATION ONLY** — cấm header/bullet/visual cue/ghi chú ngoặc. Chỉ lời đọc thuần.
3. **Giọng/POV cố định**: ngôi 2 (khắc kỷ "you/your fear", tài chính "your money"), ngôi 3 (true-crime/war narrator). True-crime dựng timeline ở **thì hiện tại**.
4. **Nhịp như nhạc**: *"Short sentence. Short sentence. One longer sentence that carries the weight."* + 1 câu hỏi tu từ mỗi 4-7 câu.
5. **Hook 4 dòng đầu "impossible to stop"** — công thức riêng mỗi ngách (khắc kỷ = "hard truth" rồi reframe; tài chính = sai lầm đắt giá → phá niềm tin sai → hứa 1 takeaway).
6. **Open-loop micro-hook** trước mỗi đoạn ("But there was one detail nobody could explain. We'll get to it.").
7. **Narrative arc** ép theo khuôn ngách.
8. **EVIDENCE RULE (bất khả xâm phạm, in đậm)**: chỉ dùng sự kiện/người/nguồn CÓ THẬT, cấm bịa tên/ngày/số liệu; kênh `factual:true` bật thêm **step research** tra cứu TRƯỚC khi viết.
9. **JARGON RULE**: mọi thuật ngữ giải nghĩa ngay.
10. **ENDING**: câu kết **echo lại dòng đầu** nhưng reframe, hướng tới 1 hành động làm được trong 24h.

### Điểm tinh vi về timestamp
LLM ở Stage 2 **KHÔNG tự bịa timestamp**. Timestamp `[00:00][00:04]...` sinh ở **bước TTS/căn phụ đề SAU** (SubtitleSegment ~4 giây/dòng). Engine chỉ nêu "mẫu" để model biết định dạng. Operator rule: video 10-18 phút phải ~120-220 dòng; <20 dòng = kịch bản lỗi.

### Kỹ thuật prompt engineering cốt lõi
- **Persona pre-load "Do Not Ask Again"**: *"You are a viral … engine. You have already analyzed this channel deeply… You do not need any input to get started."* → chặn model hỏi lại, ép tự chạy.
- **Script DNA / Visual Style DNA**: đóng gói "công thức viral" thành khối tái dùng (few-shot dạng khuôn).
- **Style-lock 2 đầu**: style_anchor mở đầu + style_lock (negative viết dạng khẳng định vì Flow không có ô negative) cuối MỌI image prompt → đồng nhất cả kênh.
- **Consistent character/motif**: chuỗi mô tả nhân vật cố định + ảnh "character reference" làm ingredient trong Flow.
- **Angle bank + series_mode:anthology**: chống lặp tiêu đề giữa các tập.
- **Stage-gating**: 4 stage tách bạch, mỗi cái OUTPUT FORMAT cứng; "redo only that stage".
- **Anti-filler**: cấm "sure!/great!", "Go straight to output".

---

## 2. RECAP — tạo kịch bản làm lại video (RecapVid)

### Prompt bị mã hóa — đã GIẢI MÃ (28 file)
- Định dạng tự chế **"RVP1"**: `[4B magic 'RVP1'][16B salt][XOR ciphertext]`.
- **XOR-stream**: keystream = nối `SHA256(secret + salt + counter)` với counter=0,1,2...
- **Key hardcode** trong app.dll: `b'RecapVid-prompt-vault-2026:snowball/mapping/polish'` (module `core/prompt_vault.py`). Dev chọn XOR thay AES để khỏi kéo DLL cryptography. Đã giải mã sạch cả 28 file.

### Luồng "snowball" (tiêu biểu)
Không phải xử lý transcript thuần — mà **cho AI XEM chính video gốc** (upload) qua Gemini Gem:
1. **stage1** — upload từng phần video → AI xuất `[SỔ TAY NHÂN VẬT]` + `[TỪ ĐIỂN CỐT TRUYỆN]` (mm:ss + thoại/cảnh) = transcript giàu có mốc giây; tích lũy "snowball" truyền sang phần sau.
2. **stage2** — gộp sổ tay các phần thành `[SỔ TAY CHỐT HẠ]` thống nhất tên.
3. **mapping-log** — app gửi Mapping Log (block → khoảng giây gốc), AI tra đúng dòng ở giây đó, viết câu review theo block SRT, **cấm kéo cảnh giây khác** (chống flash-forward).
4. **stage4-polish** — chỉ gửi SRT → kể lại liền mạch, ép độ dài block, chống bệnh "cụm phân từ + phẩy".
5. **find-hook** — chọn cảnh cao trào làm hook, trả JSON.

Có nhánh **series** (nhớ xuyên tập qua episode-summary/series-context) và **gemini-driven** (upload 1 video, để Gemini tự chọn cảnh, xuất SRT anchor `[SRC HH:MM:SS-HH:MM:SS]` để app cắt ghép).

---

## 3. CÁCH GỌI LLM (mấu chốt: KHÔNG dùng API key trả phí)

| | AI Studio (Revo) | Recap (RecapVid) |
|---|---|---|
| Cách gọi | **Endpoint web nội bộ Gemini** qua **cookie session** (không selenium) | **Selenium** lái Chrome thật trên gemini.google.com |
| Đăng nhập | "Sign in with Google, no API key needed" | Tài khoản Google web |
| Bằng chứng | `gm_warning: "Uses Gemini's unofficial internal endpoint… account risk"` | app.dll có 1098 chuỗi "selenium" + selector DOM `gem-icon-button` |
| Gemini Gems | KHÔNG tạo Gem — system prompt per-request qua `make_primary_client()` | **Tạo "master Gem"** nạp system prompt, chat trong Gem qua các stage |
| Model | "whichever model you selected on gemini.google.com" | như trên |

**API key thật chỉ dùng cho DeepSeek** (dịch + SEO). Cảnh báo của chính Revo: dùng endpoint không chính thức = **rủi ro khóa tài khoản Google**.

---

## 4. Luồng xử lý & truyền dữ liệu

- **AI Studio**: truyền qua **DB (SQLAlchemy/SQLite)**, chuỗi row `idea → post → video/scene`. Chốt duyệt: `/ideas/{id}/approve`, `/posts/{id}/approve|regenerate` (hiển thị Dashboard + **Telegram**). Preset `full_auto` (tự duyệt, chạy qua `/scheduler/tick`) vs `idea_only`. Job queue điều phối.
- **Recap**: "bộ nhớ" tích lũy ngay trong **cuộc hội thoại Gem** (snowball dồn context); mapping-log giữ đồng bộ nguồn↔recap; series-context mang ngữ cảnh xuyên tập.

---

## 5. Gợi ý áp dụng cho VoiceStudio

VoiceStudio đã có pipeline AI Studio cơ bản + LLM qua **API key** (sạch hơn, không rủi ro khóa account như Revo). Đáng "mượn":
1. **Nâng cấp channel engines**: học cấu trúc Script DNA (rule độ dài/POV/nhịp/hook/ending echo/evidence) — đây là phần làm kịch bản HAY. 25 engine đã copy sẵn ở `channel_engines/`.
2. **Tách timestamp khỏi LLM**: để TTS/căn phụ đề sinh timestamp, không bắt LLM bịa.
3. **Angle bank chống lặp** + persona "Do Not Ask Again".
4. **Evidence rule + step research** cho kênh tri thức (chống bịa).
5. **Chốt duyệt ý tưởng/kịch bản** trước khi dựng (VoiceStudio đã có "xem trước kịch bản" — mở rộng thành duyệt từng stage).
6. Có thể thêm **luồng Recap** (làm lại video) dùng chính prompt snowball đã giải mã làm tham khảo.
