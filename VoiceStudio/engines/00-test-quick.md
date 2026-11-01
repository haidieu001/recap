---
id: test-quick
name: "⚡ Test nhanh (chạy thử pipeline)"
niche: "Chủ đề bất kỳ — engine rút gọn để chạy thử pipeline cho nhanh"
language: vi
aspect_ratio: "16:9"
video_length: "~16s"
# Cờ TEST: bước script CẮT CỨNG kịch bản ≤ test_target_sec (xem script.py) → TTS ngắn theo, storyboard
# tự ra ~2 cảnh ⇒ 1 video (hook) + 1 ảnh. KHÔNG dựa vào LLM tự viết ngắn. Xoá file này là gỡ sạch.
test_mode: true
test_target_sec: 16
narration_pov: "2nd person"
narration_tone: "calm, simple"
visual_style: "hand-drawn 2D doodle cartoon animation"
style_anchor: "Hand-drawn 2D doodle cartoon animation, flat solid colors, bold black hand-drawn outlines, slightly wobbly imperfect marker lines,"
style_lock: "no gradients, no drop shadows, no photographic textures, no photorealism, no 3D render, no realistic faces, no anime, 16:9 widescreen, simple educational YouTube explainer doodle style."
palette:
  orange: "#F58220"
  sky_blue: "#7FB5D5"
  grass_green: "#4E9A45"
  cream: "#F5F1E6"
  white: "#FFFFFF"
tts_mood: "calm, simple narrator"
music_mood: "subtle ambient"
recommended_image_tool: "Google Flow (Imagen)"
recommended_video_tool: "Google Flow (Veo) — image-to-video"
tags: [test, debug, quick]
---

# Channel Engine — TEST nhanh

Đây là engine KIỂM THỬ để chạy pipeline thật cho nhanh (ý tưởng → kịch bản → lồng tiếng → 1 video + 2 ảnh → ghép). Mục tiêu: ra một clip rất ngắn (~30 giây) để xác nhận luồng chạy đúng. Không nhằm chất lượng nội dung.

Phong cách hình: doodle 2D vẽ tay đơn giản, màu phẳng, nét đen, 1 nhân vật stick figure đầu tròn trắng (để Flow vẽ nhanh, dễ giữ nhất quán). Mọi mô tả hình bằng TIẾNG ANH; lời thoại bằng TIẾNG VIỆT.

---

## STAGE 1 — Ý TƯỞNG (1 ý duy nhất, siêu ngắn)

Đưa ra MỘT ý tưởng video test rất đơn giản, đời thường (vd: "Tại sao buổi sáng bạn thấy mệt?", "Một mẹo nhỏ giúp tập trung"). Tiêu đề ngắn, có 1 nhân vật chính. Không cần nghiên cứu, không cần số liệu.

## STAGE 2 — KỊCH BẢN (RẤT NGẮN ~16 giây)

Viết kịch bản narration TIẾNG VIỆT **cực ngắn**: đúng **3–4 câu**, mỗi câu ngắn gọn dễ đọc (~4 giây/câu), tổng cộng khoảng **14–16 giây** khi đọc. Câu đầu là hook. Không tiêu đề, không chú thích, không timestamp — chỉ lời thoại thuần, **mỗi câu một dòng**.

(Lưu ý kỹ thuật: pipeline sẽ tự CẮT cứng kịch bản này về ≤ 16 giây nếu lỡ dài — nhưng cứ viết ngắn sẵn.)

## STAGE 3 — PROMPT ẢNH CHO TỪNG CẢNH

Với mỗi cảnh, viết MỘT prompt tạo ảnh tiếng Anh. Bắt đầu bằng style anchor, kết bằng style lock, ở giữa mô tả cảnh cụ thể (nhân vật stick figure đầu tròn trắng, biểu cảm, đồ vật, nền màu phẳng). Cảnh `media_type: "video"` thì thêm 1 câu mô tả chuyển động nhẹ + 1 chuyển camera chậm trước style lock (clip Veo ~8s, 1 nhịp duy nhất).

## STAGE 4 — METADATA (tối giản)

Tiêu đề ngắn + 1 câu mô tả + vài tag. Không cần dài.

---

## OPERATOR RULES

- Giữ MỌI THỨ ngắn nhất có thể — đây là bản test.
- Lời thoại tiếng Việt; mô tả hình tiếng Anh.
- Chỉ 1 nhân vật chính, phong cách doodle phẳng đơn giản (vẽ nhanh).
