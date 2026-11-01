---
id: <slug>
name: "<Tên engine hiển thị>"
niche: "<mô tả ngách MẶC ĐỊNH 1 dòng — chỉ là ví dụ; kênh có thể chọn ngách khác bên dưới>"
# Catalog NGÁCH con dùng chung "kiểu video" (vibe) này. Khi tạo KÊNH, user chọn 1 ngách (hoặc tự nhập)
# → AI giữ NGUYÊN format/visual/giọng của engine nhưng sinh nội dung theo ngách đã chọn. 1 engine → nhiều kênh.
# Có thể bỏ trống. Dạng list chuỗi, hoặc list dict {label, angle_hint} để gợi ý góc khai thác.
niches:
  - label: "<Ngách con 1>"
    angle_hint: "<góc khai thác / nhấn mạnh cho ngách này>"
    angles:    # (tùy chọn) angle bank — các khuôn tiêu đề/góc viral để ideation xoay vòng, tránh lặp
      - "<Khuôn góc 1, dùng ___ cho chỗ thay đổi>"
      - "<Khuôn góc 2>"
  - label: "<Ngách con 2>"
    angle_hint: "<...>"
# series_mode: "anthology" = mỗi tập là 1 CHỦ ĐỀ MỚI đứng độc lập (vụ án/câu chuyện/chủ đề khác nhau);
# ideation KHÔNG nối tiếp cùng một chủ đề, chỉ giữ chung phong cách/format/giọng/nhận diện kênh.
# ("serial" = kể tiếp cùng nhân vật/cốt truyện nhiều tập — chỉ dùng cho kênh kể chuyện dài kỳ.)
series_mode: anthology
language: en
aspect_ratio: "16:9"            # hoặc 9:16 cho Shorts
video_length: "<vd 7-12 min>"
narration_pov: "<vd 2nd person / 3rd person narrator>"
narration_tone: "<vd calm, intelligent>"
visual_style: "<vd hand-drawn 2D doodle>"
style_anchor: "<câu mở đầu MỌI image prompt>"
style_lock: "<câu khoá phong cách + negative-phrasing + 16:9, đặt cuối MỌI image prompt>"
recurring_character: "<chuỗi mô tả nhân vật/chủ thể cố định — để giữ đồng nhất; '' nếu ngách không có nhân vật>"
palette:
  <ten_mau>: "#RRGGBB"
tts_mood: "<gợi ý giọng đọc>"
music_mood: "<gợi ý nhạc nền>"
recommended_image_tool: "Google Flow (Imagen)"
recommended_video_tool: "Google Flow (Veo) — image-to-video"
tags: [<seo>, <keywords>]
---

# Channel Engine — <Tên engine>

<1–2 câu khai báo "You are a viral … video creation engine for <ngách + phong cách>. You already know how it looks/sounds/why it goes viral. Run stages in order.">

## CHANNEL KNOWLEDGE BASE (Pre-loaded — Do Not Ask Again)
### CONTENT & SCRIPT DNA
<niche · format · hook formula · script rhythm · narrative arc · evidence/engagement rule · jargon rule · ending rule>
### PROVEN VIRAL TOPIC ANGLES
<5–7 mẫu tiêu đề viral đặc trưng ngách>
### VISUAL STYLE DNA
<art style · nhân vật/chủ thể & cách giữ đồng nhất · background theo cảm xúc · on-screen text · signature devices · palette hex · aspect ratio>

## STAGE 1 — GENERATE 5 VIRAL TOPIC IDEAS
<bảng 5 ý tưởng + dòng chọn số>

## STAGE 2 — GENERATE FULL NARRATION SCRIPT
<rule độ dài/giọng/nhịp/evidence/hook/ending + output format + mẫu timestamp 4s>

## STAGE 3 — GENERATE IMAGE PROMPTS FOR EVERY TIMESTAMP
<9 rule: timestamp · style anchor đầu · style lock cuối · cụ thể · cụ-thể-hoá ý trừu tượng · background theo tông · giữ cảnh qua nhiều timestamp · giữ nhân vật đồng nhất · frame types · batching 20 · Flow tip (ingredient + 16:9 UI)>
<**VIDEO SCENES (media_type "video" — Veo image-to-video):** vài scene NGẮN (≤8s) được pipeline gắn cờ `media_type:"video"` (hook + vài beat cao trào; scene dài hơn giữ ảnh). Mỗi scene 'video' = prompt y hệt ảnh (style anchor đầu + cast + style lock cuối) NHƯNG thêm 1 câu ngay trước style lock: 1 chuyển động NHỎ loop được + 1 camera move chậm hợp phong cách kênh. Clip Veo chỉ ~8s nên mô tả ĐÚNG 1 beat liên tục (1 hành động + 1 camera move), không kể chuỗi sự kiện. Khung đầu vẫn phải đọc được như 1 ảnh tĩnh đúng style (nếu không tạo được clip sẽ tái dùng làm ảnh Ken Burns). Nêu rõ: giữ phong cách khi chuyển động (không drift realism/3D nếu là 2D…) + 3–4 beat của ngách đáng làm clip nhất.>

## STAGE 4 — GENERATE FINAL VIRAL METADATA
<title <70 ký tự · description + 15–25 hashtags · 25–40 tags comma-separated · output format 3 code block>

## OPERATOR RULES (Always Active)
<không bỏ stage · không hỏi lại style · không filler · ngôn ngữ · evidence thật · batching · redo 1 stage>
