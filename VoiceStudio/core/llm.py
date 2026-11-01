"""Gọi LLM để dịch phụ đề và viết kịch bản thuyết minh.

Hỗ trợ OpenAI và Gemini (qua REST). Nếu không có API key, các hàm sẽ báo lỗi
rõ ràng để UI hiển thị. Riêng dịch có thể trả về nguyên văn khi provider='none'.
"""
from __future__ import annotations

import json
import os
import re
import time

import requests

from .subtitles import Segment


# ---------- DỊCH ----------

def _has_cjk(text: str) -> bool:
    """Có chữ Hán (CJK) không — dùng phát hiện bản dịch còn lẫn tiếng gốc."""
    return any("一" <= c <= "鿿" for c in text or "")


# Ngân sách độ dài để lời DỊCH đọc lên vừa khít thời lượng cảnh gốc (khớp hình
# sát hơn, đỡ phải nén/kéo giọng). Tiếng Việt TTS ~4.2 âm tiết/giây.
_SYL_PER_SEC = 4.2
_LEN_SLACK = 1.15      # nới 15% cho tự nhiên; conform hấp thụ phần dư nhỏ
_MIN_BUDGET = 4        # câu cực ngắn vẫn cần đủ chữ giữ nghĩa


def _syllable_budget(seg: Segment) -> int:
    return max(_MIN_BUDGET, round(seg.duration * _SYL_PER_SEC * _LEN_SLACK))


def _syl_count(text: str) -> int:
    """Đếm âm tiết tiếng Việt xấp xỉ = số 'tiếng' (token có chữ)."""
    return sum(1 for t in re.split(r"\s+", (text or "").strip()) if re.search(r"\w", t))


def translate_segments(
    segments: list[Segment],
    target_lang: str = "Tiếng Việt",
    *,
    provider: str = "openai",       # openai | gemini | none
    api_key: str | None = None,
    model: str | None = None,
    batch_size: int = 40,
    genre: str = "",                # gợi ý thể loại: phim/review/thể thao/game…
    concise: bool = True,           # dịch cô đọng theo ngân sách âm tiết (khớp hình)
    progress=None,
) -> list[Segment]:
    """Dịch text của từng Segment, ghi vào .translated. Dịch theo lô, giữ số thứ tự.
    concise=True: gắn ngân sách [≤N] âm tiết mỗi câu theo thời lượng cảnh gốc để
    lời dịch đọc lên vừa khít hình (đỡ phải nén/kéo giọng)."""
    if provider == "none":
        for s in segments:
            s.translated = s.text
        return segments

    genre_hint = (f" Bối cảnh: nội dung thể loại '{genre}', chọn giọng điệu hợp."
                  if genre else "")
    target_cjk = _has_cjk(target_lang)   # đích là Trung/Nhật? thì cho phép chữ Hán
    budget_rule = (
        "- Mỗi câu mở đầu bằng nhãn [≤N] = SỐ ÂM TIẾT TỐI ĐA. Viết NGẮN GỌN sao cho "
        "số âm tiết ≤ N (mỗi 'tiếng' cách nhau dấu cách tính 1 âm tiết, vd \"tôi rất "
        "vui\"=3). Rút gọn bằng cách bỏ từ đệm/khách sáo/lặp thừa, chọn từ đồng nghĩa "
        "ngắn. NHƯNG GIỮ TRỌN ý chính + sắc thái; nếu buộc phải chọn thì GIỮ Ý, viết "
        "gọn nhất, ĐỪNG cắt thông tin cốt lõi. KHÔNG in lại nhãn [≤N] trong kết quả.\n"
    ) if concise else ""

    def _prompt(numbered: str, extra: str = "") -> str:
        return (
            f"Bạn là dịch giả phụ đề LỒNG TIẾNG. Dịch các câu dưới đây sang "
            f"{target_lang} sao cho đọc thành tiếng vừa khít thời lượng cảnh gốc."
            f"{genre_hint}\n"
            f"YÊU CẦU BẮT BUỘC:\n"
            f"- Kết quả PHẢI hoàn toàn bằng {target_lang}. TUYỆT ĐỐI KHÔNG giữ lại "
            f"chữ Hán / tiếng gốc — phải DỊCH HẾT, kể cả tên riêng, thuật ngữ.\n"
            f"{budget_rule}"
            f"- Giữ nguyên số thứ tự, mỗi câu một dòng ('SỐ. bản dịch'), KHÔNG giải thích.\n"
            f"- Dịch tự nhiên, khẩu ngữ, hợp lời thoại.{extra}\n\n"
            f"{numbered}"
        )

    def _numbered(batch):
        if concise:
            return "\n".join(f"{j + 1}. [≤{_syllable_budget(s)}] {s.text}"
                             for j, s in enumerate(batch))
        return "\n".join(f"{j + 1}. {s.text}" for j, s in enumerate(batch))

    for i in range(0, len(segments), batch_size):
        batch = segments[i:i + batch_size]
        numbered = _numbered(batch)
        out = _chat(_prompt(numbered), provider=provider, api_key=api_key, model=model)
        _apply_numbered(batch, out)
        # LƯỚI 1 — CÒN CHỮ HÁN: LLM đôi khi "chỉnh lại" chữ gốc thay vì dịch -> Kokoro
        # đọc thành âm rác. Gọi lại 1 lần gắt hơn.
        if not target_cjk and any(_has_cjk(s.translated) for s in batch):
            out2 = _chat(_prompt(numbered,
                                 "\n- Bản dịch TRƯỚC bị lỗi CÒN CHỮ HÁN; lần này "
                                 f"phải dịch HẾT sang {target_lang}, không để sót chữ nào."),
                         provider=provider, api_key=api_key, model=model)
            _apply_numbered(batch, out2, keep_existing=True)
        # LƯỚI 2 — QUÁ DÀI so với ngân sách: câu vượt >35% ngân sách -> gọi lại rút gọn.
        if concise:
            over = [j for j, s in enumerate(batch)
                    if _syl_count(s.translated) > _syllable_budget(s) * 1.35]
            if over:
                hint = ", ".join(f"câu {j + 1} (≤{_syllable_budget(batch[j])} âm tiết)"
                                 for j in over)
                out3 = _chat(_prompt(numbered,
                                     f"\n- Các câu SAU còn DÀI quá ngân sách, viết NGẮN "
                                     f"lại (giữ ý): {hint}."),
                             provider=provider, api_key=api_key, model=model)
                _apply_numbered(batch, out3, keep_existing=True)
        if progress:
            progress(f"Đã dịch {min(i + batch_size, len(segments))}/{len(segments)} câu…")
    return segments


def _apply_numbered(batch: list[Segment], out: str, *,
                    keep_existing: bool = False) -> None:
    """keep_existing=True (các lượt RETRY): chỉ ghi đè dòng CÓ trong kết quả,
    dòng thiếu GIỮ bản dịch hiện tại — tránh lượt retry trả thiếu dòng làm
    mất bản dịch tốt của lượt trước (quay về nguyên văn gốc)."""
    lines = [ln.strip() for ln in out.splitlines() if ln.strip()]
    by_idx: dict[int, str] = {}
    for ln in lines:
        m = re.match(r"^(\d+)\s*\.\s*(.*)", ln)   # chấp nhận cả '1.Nội dung' không space
        if not m:
            continue
        txt = re.sub(r"^\s*\[[^\]]*\]\s*", "", m.group(2).strip())  # bỏ nhãn [≤N] nếu bị in lại
        by_idx[int(m.group(1))] = txt.strip()
    for j, s in enumerate(batch):
        if keep_existing:
            s.translated = by_idx.get(j + 1, s.translated or s.text)
        else:
            s.translated = by_idx.get(j + 1, s.text)


# ---------- VIẾT KỊCH BẢN THUYẾT MINH ----------

def write_narration(
    segments: list[Segment],
    *,
    style: str = "kể lại hấp dẫn, ngắn gọn, giọng thuyết minh phim",
    target_lang: str = "Tiếng Việt",
    provider: str = "openai",
    api_key: str | None = None,
    model: str | None = None,
    progress=None,
) -> str:
    """Từ transcript video, viết một kịch bản thuyết minh liền mạch."""
    transcript = "\n".join(s.text for s in segments)
    if len(transcript) > 12000:
        transcript = transcript[:12000] + "\n…(cắt bớt)"
    prompt = (
        f"Dưới đây là lời thoại/nội dung một video. Hãy viết lại thành một bài "
        f"THUYẾT MINH bằng {target_lang} theo phong cách: {style}. "
        "Chỉ trả về phần lời đọc, không tiêu đề, không chú thích, "
        "viết thành đoạn văn liền mạch để đọc thành giọng nói.\n\n"
        f"NỘI DUNG VIDEO:\n{transcript}"
    )
    if progress:
        progress("Đang viết kịch bản thuyết minh…")
    return _chat(prompt, provider=provider, api_key=api_key, model=model)


# ---------- LÕI GỌI API ----------

def _chat(prompt: str, *, provider: str, api_key: str | None,
          model: str | None) -> str:
    if provider == "openai":
        return _openai_chat(prompt, api_key, model or "gpt-4o-mini")
    if provider == "gemini":
        return _gemini_chat(prompt, api_key, model or "gemini-2.0-flash")
    if provider == "gemini_web":
        return _gemini_web_chat(prompt, api_key)
    if provider == "deepseek":
        return _deepseek_chat(prompt, api_key, model or "deepseek-chat")
    raise ValueError(f"Provider LLM không hỗ trợ: {provider}")


def _deepseek_chat(prompt: str, api_key: str | None, model: str) -> str:
    """DeepSeek — rẻ, ổn định, ít kiểm duyệt (API tương thích OpenAI).
    model: 'deepseek-chat' (V3, viết kịch bản) hoặc 'deepseek-reasoner' (R1, suy luận)."""
    key = api_key or os.environ.get("DEEPSEEK_API_KEY")
    if not key:
        raise RuntimeError("Thiếu DeepSeek API key (đặt ở Cài đặt hoặc biến DEEPSEEK_API_KEY).")
    from openai import OpenAI
    client = OpenAI(api_key=key, base_url="https://api.deepseek.com")
    resp = client.chat.completions.create(
        model=model,
        messages=[{"role": "user", "content": prompt}],
        temperature=0.7,
    )
    msg = resp.choices[0].message.content if resp.choices else None
    if not msg:
        raise RuntimeError("DeepSeek trả lời rỗng (có thể bị lọc nội dung). Thử lại hoặc đổi LLM.")
    return msg.strip()


# 2 cookie đóng gói trong 1 chuỗi bằng ký tự phân tách này (giữ nguyên đường ống)
COOKIE_SEP = "\x1f"


def _gemini_web_chat(prompt: str, packed: str | None) -> str:
    """Gọi Gemini qua ENDPOINT WEB KHÔNG CHÍNH THỨC bằng cookie đăng nhập
    (kiểu Revo — miễn phí, không cần API key, nhưng rủi ro khóa tài khoản).
    `packed` = 'Secure-1PSID' + COOKIE_SEP + 'Secure-1PSIDTS'."""
    import asyncio
    import enum

    # Python 3.10 chưa có enum.StrEnum mà gemini_webapi cần -> chèn shim.
    if not hasattr(enum, "StrEnum"):
        class _StrEnum(str, enum.Enum):
            def __str__(self):
                return str(self.value)

            @staticmethod
            def _generate_next_value_(name, start, count, last):
                return name.lower()
        enum.StrEnum = _StrEnum

    psid, _, psidts = (packed or "").partition(COOKIE_SEP)
    psid, psidts = psid.strip(), psidts.strip()
    if not psid:
        raise RuntimeError(
            "Thiếu cookie Gemini web (Secure-1PSID). Nhập cookie ở mục Cài đặt.")

    from gemini_webapi import GeminiClient
    from gemini_webapi.exceptions import AuthError

    async def _run():
        client = GeminiClient(psid, psidts or None)
        await client.init(timeout=60, auto_refresh=False, verbose=False)
        try:
            resp = await client.generate_content(prompt)
            return resp.text
        finally:
            try:
                await client.close()
            except Exception:
                pass

    try:
        return asyncio.run(_run()).strip()
    except AuthError as e:
        raise RuntimeError(
            "Cookie Gemini hết hạn / sai. Đăng nhập lại gemini.google.com rồi "
            f"lấy cookie mới. ({e})")
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"Gọi Gemini web thất bại: {e}")


def _openai_chat(prompt: str, api_key: str | None, model: str) -> str:
    key = api_key or os.environ.get("OPENAI_API_KEY")
    if not key:
        raise RuntimeError("Thiếu OpenAI API key (đặt trong Cài đặt hoặc biến OPENAI_API_KEY).")
    from openai import OpenAI
    client = OpenAI(api_key=key)
    resp = client.chat.completions.create(
        model=model,
        messages=[{"role": "user", "content": prompt}],
        temperature=0.7,
    )
    msg = resp.choices[0].message.content if resp.choices else None
    if not msg:
        raise RuntimeError("OpenAI trả lời rỗng (có thể bị lọc nội dung). Thử lại hoặc đổi LLM.")
    return msg.strip()


def _gemini_chat(prompt: str, api_key: str | None, model: str) -> str:
    key = api_key or os.environ.get("GEMINI_API_KEY")
    if not key:
        raise RuntimeError("Thiếu Gemini API key (đặt trong Cài đặt hoặc biến GEMINI_API_KEY).")
    # key truyền qua HEADER, không gắn vào URL — tránh lộ key trong thông báo
    # lỗi HTTPError (requests in nguyên URL) / log.
    url = (f"https://generativelanguage.googleapis.com/v1beta/models/"
           f"{model}:generateContent")
    # 429 (rate limit RPM) / 5xx là lỗi TẠM THỜI — retry với backoff thay vì
    # giết cả job dài chỉ vì 1 nhịp quota.
    r = None
    for wait in (0, 20, 45):
        if wait:
            time.sleep(wait)
        r = requests.post(url, headers={"x-goog-api-key": key}, json={
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.7},
        }, timeout=120)
        if r.status_code not in (429, 500, 502, 503):
            break
    r.raise_for_status()
    data = r.json()
    try:
        return data["candidates"][0]["content"]["parts"][0]["text"].strip()
    except (KeyError, IndexError, TypeError):
        fb = (data.get("promptFeedback") or {}).get("blockReason")
        raise RuntimeError(
            "Gemini không trả nội dung ("
            + (f"bị chặn: {fb}" if fb else "rỗng/không hợp lệ")
            + "). Thử đổi lời nhắc hoặc dùng LLM khác.")
