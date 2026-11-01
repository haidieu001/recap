# VoiceStudio

App desktop **lồng tiếng & tạo thuyết minh cho video có sẵn**, cộng **tải video**
từ YouTube / TikTok / Douyin. Giao diện **Tauri 2 + React + Tailwind + Vite** (dark theme),
backend xử lý bằng Python FastAPI sidecar.

## Chạy

Double-click **`VoiceStudio.bat`** (tự cài thư viện lần đầu, build UI, mở app với Tauri 2).

Yêu cầu: **Node.js** (đã có), **Rust** và Python đã cài `requirements.txt`.

```bat
# lần đầu, cài backend Python:
pip install -r requirements.txt
# rồi mở app:
VoiceStudio.bat
```

## Chức năng

| Nhóm | Chi tiết |
|---|---|
| **Tải video** | YouTube / TikTok / Douyin — theo link hoặc cả kênh; chọn độ phân giải; tải xong bấm "Dùng làm video nguồn →" |
| **1 · Thuyết minh / Kể lại** | Nghe video → AI viết kịch bản thuyết minh mới → đọc thành giọng |
| **2 · Lồng tiếng dịch** | Nhận diện lời gốc → dịch → đọc lại, khớp thời gian từng câu |
| **3 · Đọc phụ đề / kịch bản** | Đưa .srt/.vtt hoặc dán kịch bản → app đọc & ghép |
| **Xem trước kịch bản** | Sửa nội dung trước khi đọc (bật mặc định) |
| **Giọng đọc** | Edge (miễn phí) · OpenAI · ElevenLabs — có nút nghe thử |
| **Tiếng nền** | Tự hạ (ducking) · thay hẳn · trộn cố định |

## Kiến trúc

```
VoiceStudio/
  server.py         # backend FastAPI (cổng 8765), đẩy tiến trình qua SSE
  core/             # lõi xử lý (dùng chung)
    downloader.py     tải video (yt-dlp)
    transcribe.py     speech-to-text (faster-whisper, local)
    llm.py            dịch + viết kịch bản (Gemini/OpenAI)
    tts.py            text-to-speech (Edge/OpenAI/ElevenLabs)
    pipeline.py       điều phối các chế độ
    ffmpeg_utils.py   ghép/ducking/khớp thời gian
  frontend/         # app Tauri 2 + React + Tailwind + Vite (xem frontend/README.md)
    src-tauri/      # Rust core Tauri 2: quản lý cửa sổ, spawn/kill Python sidecar
    src/            # React UI components & api layer
```

Frontend gọi backend qua REST + SSE. Tauri 2 (Rust) tự khởi động tiến trình Python sidecar `server.py` và tự dọn dẹp sạch sẽ toàn bộ cây tiến trình khi đóng app.

## Đóng gói .exe

Xem hướng dẫn trong [frontend/README.md](frontend/README.md) — `npm run build:tauri`.

## Bảo mật & đóng gói (cập nhật 2026-09-08)

**Token API.** `server.py` chỉ nhận request kèm đúng `VOICESTUDIO_TOKEN` (header
`X-VS-Token` hoặc `?token=`), và mọi `/api/*` chỉ chấp nhận Origin của vỏ app
(`tauri://localhost`, `http(s)://tauri.localhost`, `localhost/127.0.0.1`,
`null`/`file://`). Vỏ Tauri sinh token, ghi vào `.vs_token` ở thư mục gốc app và
tiêm qua biến môi trường; khi tái dùng server đang chạy sẵn nó đọc lại token từ
file này. **Đừng chia sẻ `.vs_token`** — ai có token đó thì đọc được
`/api/config` (chứa API key). Chạy `python server.py` trực tiếp (không có biến
môi trường) thì bỏ qua kiểm tra token nhưng vẫn chặn Origin lạ.

**Voice Pro (cổng 5055)** nghe trên `127.0.0.1`, không mở ra LAN. Muốn đổi thì
đặt `VOICE_PRO_HOST` — chỉ làm khi thực sự cần vì dịch vụ này không có xác thực.

**Đóng gói.** Bản electron-builder (`frontend/package.json → extraResources`) đã
gộp `voice_pro` và loại trừ `browser_profile/`, `profiles/`, `output/`,
`uploads/`. **Tuyệt đối không đóng gói `browser_profile/`**: 226 MB và chứa
phiên đăng nhập ElevenLabs của người dùng. Bản Tauri (`tauri.conf.json`) hiện
CHƯA khai báo `resources` — `tauri build` mới chỉ ra app vỏ, backend Python phải
đặt cạnh file .exe hoặc trong `resources/` (hàm `get_project_root` trong
`src-tauri/src/lib.rs` đã tìm cả hai chỗ này). Việc còn lại: khai báo `resources`
theo đúng danh sách như trên rồi build thử.
