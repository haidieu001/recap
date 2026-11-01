# Channel Engines — "Bộ não AI" cho từng kiểu kênh YouTube

> Mỗi file trong thư mục này là **một "channel engine"** = một system-prompt hoàn chỉnh dạy AI cách *nghĩ ý tưởng → viết kịch bản → sinh prompt ảnh cho Google Flow → viết metadata YouTube* theo đúng DNA của một **ngách (niche) + phong cách hình ảnh** cụ thể.
>
> Đây là tài sản **quyết định chất lượng** của tính năng **AI Studio** (xem [ai-studio-automation-plan-v2.2.md](../ai-studio-automation-plan-v2.2.md)). Khi user tạo **profile kênh**, họ chọn 1 engine ở đây làm "bộ não"; engine đó được nạp làm system prompt cho `ideation_service` (Idea Chain) và step `script` / `storyboard` / `flow_generate`.

## 1. Engine plug vào đâu trong app

```
Tạo profile kênh ──► chọn 1 Channel Engine (file .md này)
        │
        ▼
frontmatter  ──► fields máy-đọc (style_anchor, style_lock, palette, aspect, voice…)
                 → nạp nhanh vào ScheduleConfig.channel_profile + config Flow/TTS
body (system prompt) ──► nạp vào make_primary_client() cho:
   • Idea Chain   (Stage 1 — sinh ý tưởng theo Viral Topic Angles của ngách)
   • step `script`   (Stage 2 — viết kịch bản đúng Script DNA)
   • step `storyboard`+`flow_generate` (Stage 3 — sinh image prompt đúng Visual Style DNA)
   • metadata     (Stage 4 — title/description/tags)
```

> **Khác với prompt H2DEV gốc (chạy thủ công trong ChatGPT, chờ user reply từng stage):** trong app, 4 stage được pipeline tự chạy nối tiếp (preset `ai_studio_full`). Phần "wait for user reply / download file / paste timestamp" ở prompt gốc → thay bằng *bước duyệt trên Dashboard/Telegram* và *truyền dữ liệu giữa các step qua DB*, KHÔNG hỏi lại user giữa chừng. Body engine vẫn giữ đủ 4 stage để: (a) chạy được standalone trong ChatGPT/Gemini nếu cần, (b) làm nguồn chân lý cho từng step trích đúng phần của mình.

## 2. Cấu trúc chuẩn của MỖI engine (skeleton — bắt buộc giống nhau)

Mọi file engine PHẢI theo đúng khung này (xem [_TEMPLATE.md](_TEMPLATE.md) và bản mẫu [01-ancient-humans-doodle.md](01-ancient-humans-doodle.md)):

```
--- (YAML frontmatter: id, name, niche, style_anchor, style_lock, palette, voice, aspect…) ---

# <Tên engine>

## CHANNEL KNOWLEDGE BASE (Pre-loaded — Do Not Ask Again)
   ### CONTENT & SCRIPT DNA      (niche, format, hook formula, rhythm, narrative arc, evidence rule)
   ### PROVEN VIRAL TOPIC ANGLES (5–7 mẫu tiêu đề viral của ngách)
   ### VISUAL STYLE DNA          (art style, nhân vật/chủ thể, background theo cảm xúc, on-screen text,
                                  signature devices, color palette hex, aspect ratio)

## STAGE 1 — GENERATE 5 VIRAL TOPIC IDEAS        (bảng 5 ý tưởng)
## STAGE 2 — GENERATE FULL NARRATION SCRIPT      (rule độ dài/giọng/nhịp/evidence/hook/ending)
## STAGE 3 — GENERATE IMAGE PROMPTS PER TIMESTAMP (style anchor đầu + style lock cuối + batching 20)
## STAGE 4 — GENERATE FINAL VIRAL METADATA       (title <70 ký tự, description+hashtags, tags)

## OPERATOR RULES (Always Active)
```

**Nguyên tắc bất biến (mọi engine đều có):**
- **Visual Style DNA + style-lock + character string** = nguồn chân lý duy nhất; MỌI image prompt ở Stage 3 phải kế thừa → cả kênh đồng nhất một phong cách (đây là cơ chế lõi của thể loại này).
- **Style anchor** mở đầu mỗi prompt ảnh; **style lock (negative phrasing)** đóng cuối — vì Google Flow/Imagen **không có ô negative**, exclusions phải viết dạng khẳng định ("flat 2D, no photographic texture").
- **Aspect ratio set trong UI Flow** (16:9 / 9:16), KHÔNG dùng cờ `--ar` (đó là cú pháp Midjourney).
- **Consistent character:** giữ một chuỗi mô tả nhân vật cố định + tạo 1 ảnh "character reference" làm *ingredient* trong Flow (tối đa 3 ref, đặt ảnh định-danh-mạnh-nhất đầu tiên).
- **Evidence/uy tín:** ngách kiến thức phải chèn nguồn/người/sự kiện CÓ THẬT (không bịa tên).

## 3. Catalog engine (mỗi dòng = 1 option khi tạo profile kênh)

| File | Ngách | Phong cách hình ảnh | Giọng/POV |
|---|---|---|---|
| [01-ancient-humans-doodle.md](01-ancient-humans-doodle.md) | Người cổ đại / tiền sử / tiến hoá | Doodle 2D vẽ tay | Ngôi 2, calm |
| [02-true-crime-cinematic.md](02-true-crime-cinematic.md) | True crime / điều tra / bí ẩn | Điện ảnh tả thực (reenactment) | Kể chuyện căng thẳng |
| [03-scary-horror-stories.md](03-scary-horror-stories.md) | Truyện kinh dị / nosleep | Minh hoạ horror tối, hạt phim | Thì thầm, rùng rợn |
| [04-space-cosmos-science.md](04-space-cosmos-science.md) | Vũ trụ / thiên văn / khoa học | Ảnh vũ trụ tả thực (JWST) | Trầm hùng, kỳ vĩ |
| [05-stoicism-philosophy.md](05-stoicism-philosophy.md) | Stoicism / triết học / động lực | Điện ảnh + tượng cổ, low-key | Ngôi 2, uy nghiêm |
| [06-personal-finance-money.md](06-personal-finance-money.md) | Tài chính cá nhân / tiền bạc | Motion-graphic phẳng / doodle | Rõ ràng, thực dụng |
| [07-fun-facts-listicle.md](07-fun-facts-listicle.md) | Sự thật thú vị / top-list | Vector phẳng / doodle vui | Nhanh, năng lượng cao |
| [08-mythology-folklore.md](08-mythology-folklore.md) | Thần thoại / dân gian | Tranh sơn dầu sử thi | Kể sử thi, trang trọng |
| [09-war-military-history.md](09-war-military-history.md) | Lịch sử quân sự / chiến tranh | Tư liệu vintage / điện ảnh | Tư liệu, nghiêm |
| [10-psychology-your-mind.md](10-psychology-your-mind.md) | Tâm lý học / não bộ / hành vi | Doodle / flat giải thích | Ngôi 2, thân mật |
| [11-sleep-bedtime-stories.md](11-sleep-bedtime-stories.md) | Truyện ngủ / thư giãn | Màu nước mơ màng, pastel | Rất chậm, êm |
| [12-kids-fairy-tales.md](12-kids-fairy-tales.md) | Truyện cổ tích trẻ em | Storybook màu nước / 3D mềm | Ấm áp, kể chuyện |
| [13-tech-ai-future.md](13-tech-ai-future.md) | Công nghệ / AI / tương lai | 3D sạch / futuristic phẳng | Sắc bén, hiện đại |
| [14-bible-faith-stories.md](14-bible-faith-stories.md) | Kinh thánh / đức tin | Sơn dầu điện ảnh, ánh sáng thần | Trầm ấm, thành kính |

> Danh sách mở rộng được: thêm engine mới = thêm 1 file theo `_TEMPLATE.md`, thêm 1 dòng vào bảng này. Gợi ý mở rộng tương lai: geography/comparison (infographic bản đồ), mythbusting/khoa học thường thức, lịch sử nghệ thuật, ẩm thực, true-history "weird facts", ASMR.

## 4. Quy ước file
- Tên: `NN-slug.md` (NN số thứ tự 2 chữ số). `_TEMPLATE.md` = khung trống.
- Frontmatter YAML chuẩn (giống mọi file) cho backend parse nhanh.
- Body = system prompt tiếng Anh (vì script/prompt/metadata đầu ra tiếng Anh; engine vẫn có thể override `language` ở frontmatter cho kênh tiếng Việt).
