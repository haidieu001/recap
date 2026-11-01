# VoiceStudio — UI Tauri 2 / React / Vite

Giao diện desktop hiện đại (dark theme + Tailwind), nối với backend Python qua FastAPI. Kiến trúc: **Tauri 2 (Rust) + React + Tailwind + Vite**, backend xử lý video là **Python (FastAPI)** sidecar sử dụng `core/` của VoiceStudio.

## Kiến trúc

```
VoiceStudio/
  core/               # lõi xử lý (dùng chung, không đổi)
  server.py           # backend FastAPI (cổng 8765) — bọc core/
  frontend/           # ← app Tauri 2 / React ở đây
    src-tauri/        # Tauri 2 Rust backend:
      src/lib.rs      # tạo cửa sổ, tự spawn Python server.py, cấp token, taskkill khi đóng
      Cargo.toml      # cấu hình Rust dependencies & plugins
      tauri.conf.json # cấu hình cửa sổ, build target, permissions
    src/
      App.jsx         # màn hình chính
      ScriptModal.jsx # xem/sửa kịch bản trước khi đọc
      api.js          # gọi backend REST/SSE + invoke lệnh Tauri
      index.css       # theme Tailwind (Inter, gradient tím, card)
```

Frontend kết nối với backend qua REST + **SSE** (đẩy tiến trình realtime khi nhận dạng/dịch/đọc/ghép).

## Chạy khi phát triển

Cần Node 18+, Rust (Cargo) và Python đã cài `requirements.txt` của thư mục cha.

```bat
cd D:\2026\RECAP\VoiceStudio\frontend
npm install
npm run dev:tauri
```

`npm run dev:tauri` bật Vite + Tauri 2; Tauri 2 tự chạy `python server.py` nền và kết nối tự động.

## Đóng gói .exe

1. `npm run build` → tạo `frontend/dist` (UI tĩnh).
2. `npm run build:tauri` → Tauri 2 biên dịch release bundle ra file `.exe` độc lập nhẹ và tối ưu.
