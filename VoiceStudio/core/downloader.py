"""Tải video từ YouTube / TikTok / Douyin bằng yt-dlp.

Hỗ trợ: tải 1 link video, hoặc tải nhiều video theo kênh/playlist.
Tự dùng ffmpeg đi kèm để ghép hình+tiếng và xuất MP4.
"""
from __future__ import annotations

import os
import re
import time
from pathlib import Path

from .ffmpeg_utils import find_ffmpeg


def _ffmpeg_dir() -> str:
    return str(Path(find_ffmpeg()).parent)


def normalize_url(url: str) -> str:
    """Chuẩn hoá link về dạng yt-dlp hiểu được.

    Douyin: trang xem (jingxuan/discover/user) mang video ở tham số
    ?modal_id=<id> — yt-dlp KHÔNG nhận dạng này, phải đổi sang /video/<id>.
    """
    url = (url or "").strip()
    m = re.search(r"douyin\.com/.*[?&]modal_id=(\d+)", url)
    if m:
        return f"https://www.douyin.com/video/{m.group(1)}"
    # link 'kết quả tìm kiếm/khám phá' có aweme trong path
    m = re.search(r"douyin\.com/(?:video|note)/(\d+)", url)
    if m:
        return f"https://www.douyin.com/video/{m.group(1)}"
    return url


def _cookie_opts(cookies_browser: str = "", cookies_file: str = "") -> dict:
    """Tuỳ chọn cookie cho yt-dlp. Douyin/Bilibili nay bắt buộc cookie thật.

    - cookies_file: đường dẫn cookies.txt (Netscape) — vd app tự lấy khi
      'Đăng nhập Douyin'.
    - cookies_browser: tên trình duyệt (chrome/edge/firefox/brave) để yt-dlp
      tự đọc cookie — CHỈ chạy khi trình duyệt đó ĐÃ ĐÓNG (đang mở sẽ khoá DB).
    """
    if cookies_file and os.path.exists(cookies_file):
        return {"cookiefile": cookies_file}
    if cookies_browser:
        return {"cookiesfrombrowser": (cookies_browser.strip().lower(),)}
    return {}


def _base_opts() -> dict:
    return {
        "quiet": True,
        "no_warnings": True,
        "ffmpeg_location": _ffmpeg_dir(),
        # cookiesfrombrowser có thể thêm sau nếu cần cho video riêng tư.
    }


def probe(url: str, *, cookies_browser: str = "", cookies_file: str = "") -> dict:
    """Xem nhanh link là gì: 1 video hay kênh/playlist, tiêu đề, số lượng."""
    import yt_dlp

    url = normalize_url(url)
    opts = {**_base_opts(), "skip_download": True, "extract_flat": "in_playlist",
            **_cookie_opts(cookies_browser, cookies_file)}
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)

    entries = info.get("entries")
    if entries is not None:
        entries = [e for e in entries if e]
        return {
            "kind": "channel",
            "title": info.get("title") or info.get("uploader") or url,
            "uploader": info.get("uploader", ""),
            "count": len(entries),
            "extractor": info.get("extractor_key", ""),
        }
    return {
        "kind": "video",
        "title": info.get("title") or url,
        "uploader": info.get("uploader", ""),
        "duration": info.get("duration"),
        "count": 1,
        "extractor": info.get("extractor_key", ""),
    }


def expand(url: str, *, limit: int | None = None,
           cookies_browser: str = "", cookies_file: str = "") -> list[str]:
    """Mở rộng 1 link KÊNH/PLAYLIST thành danh sách URL video con (KHÔNG tải).
    Link video đơn -> trả [url]. Dùng để 'dán 1 link kênh -> nạp nhiều video'."""
    import yt_dlp
    url = normalize_url(url)
    opts = {**_base_opts(), "skip_download": True, "extract_flat": "in_playlist",
            **_cookie_opts(cookies_browser, cookies_file)}
    if limit:
        opts["playlistend"] = int(limit)
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info:
        return []
    entries = info.get("entries")
    if not entries:
        return [url]     # link video đơn
    out = []
    for e in entries:
        if not e:
            continue
        u = e.get("webpage_url") or e.get("url")
        # extract_flat đôi khi chỉ trả id trần -> dựng lại URL theo extractor
        if u and not str(u).startswith("http"):
            ie = (e.get("ie_key") or "").lower()
            if "youtube" in ie:
                u = f"https://www.youtube.com/watch?v={u}"
            else:
                u = None
        if u:
            out.append(u)
    return out or [url]


def _collect_files(info: dict) -> list[str]:
    """Lấy đường dẫn file cuối cùng từ kết quả yt-dlp."""
    out: list[str] = []
    if not info:
        return out

    def grab(node: dict):
        for rd in node.get("requested_downloads", []) or []:
            fp = rd.get("filepath") or rd.get("_filename")
            if fp and os.path.exists(fp):
                out.append(fp)

    if info.get("entries"):
        for e in info["entries"]:
            if e:
                grab(e)
    else:
        grab(info)
    return out


def download(
    url: str,
    out_dir: str,
    *,
    mode: str = "video",          # "video" (1 link) | "channel" (kênh/playlist)
    limit: int | None = None,     # số video tối đa khi tải kênh
    audio_only: bool = False,
    max_height: int = 1080,       # giới hạn độ phân giải (tránh file 4K nặng)
    cookies_browser: str = "",    # đọc cookie từ trình duyệt (đã đóng)
    cookies_file: str = "",       # hoặc cookies.txt (app tự lấy khi đăng nhập)
    progress=None,
) -> list[str]:
    """Tải video về out_dir. Trả về danh sách file đã tải."""
    import yt_dlp

    url = normalize_url(url)
    os.makedirs(out_dir, exist_ok=True)
    p = progress or (lambda *_: None)

    seen = {"last": ""}

    def hook(d):
        if d["status"] == "downloading":
            pct = d.get("_percent_str", "").strip()
            name = os.path.basename(d.get("filename", ""))
            spd = d.get("_speed_str", "").strip()
            msg = f"⬇ {name}  {pct}  {spd}"
            if msg != seen["last"]:
                seen["last"] = msg
                p(msg)
        elif d["status"] == "finished":
            p(f"✓ Xong tải: {os.path.basename(d.get('filename', ''))} — đang xử lý…")

    if audio_only:
        fmt = "bestaudio/best"
        merge = "mp3"
    else:
        # ưu tiên mp4 h264+aac, giới hạn độ phân giải để tránh file quá nặng.
        h = int(max_height)
        fmt = (f"bv*[height<={h}][ext=mp4]+ba[ext=m4a]/"
               f"bv*[height<={h}]+ba/b[height<={h}]/b")
        merge = "mp4"

    opts = {
        **_base_opts(),
        **_cookie_opts(cookies_browser, cookies_file),
        "outtmpl": os.path.join(out_dir, "%(title).80s [%(id)s].%(ext)s"),
        "format": fmt,
        "merge_output_format": merge,
        "restrictfilenames": False,
        "windowsfilenames": True,
        "ignoreerrors": True,
        "progress_hooks": [hook],
        "noplaylist": mode == "video",
        "concurrent_fragment_downloads": 4,
        # KHÔNG lùi mtime file về ngày upload (mặc định của yt-dlp) — để
        # fallback quét thư mục theo mtime bên dưới nhận đúng file VỪA tải.
        "updatetime": False,
    }
    if mode == "channel" and limit:
        opts["playlistend"] = int(limit)
    if audio_only:
        opts["postprocessors"] = [{
            "key": "FFmpegExtractAudio",
            "preferredcodec": "mp3",
            "preferredquality": "192",
        }]

    p(f"Bắt đầu tải ({'kênh' if mode == 'channel' else 'video'})…")
    t_start = time.time()      # mốc bắt đầu — fallback chỉ nhận file mới hơn mốc này
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)

    # ignoreerrors=True → extract_info trả None khi bóc tách thất bại (link sai,
    # chặn vùng, cần cookie). Báo lỗi rõ thay vì để _collect_files vỡ vì None.
    if info is None:
        raise RuntimeError(
            "Tải thất bại — website yêu cầu xác minh đăng nhập hoặc cookie đã "
            "hết hạn. Với YouTube, vào Cài đặt → Chung → Đăng nhập YouTube, "
            "sau đó bấm Chạy lại. Kiểm tra thêm link và giới hạn vùng nếu cần.")

    files = _collect_files(info)
    if not files:
        # fallback: quét thư mục lấy file vừa tạo (đuôi merge), mới nhất trước.
        # CHỈ nhận file có mtime SAU mốc bắt đầu tải (trừ 5s trễ đồng hồ/FS) —
        # tránh nhận vơ file CŨ đã có sẵn trong out_dir là "vừa tải".
        import glob
        cand = sorted((f for f in glob.glob(os.path.join(out_dir, f"*.{merge}"))
                       if os.path.getmtime(f) >= t_start - 5),
                      key=os.path.getmtime, reverse=True)
        files = cand[:1] if mode == "video" else cand
        if files:
            p("⚠ Lấy file từ quét thư mục (yt-dlp không trả đường dẫn).")
    p(f"✅ Đã tải {len(files)} video vào: {out_dir}")
    return files
