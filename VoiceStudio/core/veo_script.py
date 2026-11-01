# -*- coding: utf-8 -*-
"""Sinh KỊCH BẢN NHÂN VẬT + PROMPT VEO cho video bán hàng affiliate 3D (Pixar).

Mang điểm mạnh của app KICH BAN sang VoiceStudio: storyboard đa nhân vật (thoại
đời thật, kịch tính) + prompt Veo/Flow GIỮ NHẤT QUÁN nhân vật & sản phẩm xuyên
cảnh (MASTER STYLE + [character:"..."] + @SanPham_1) + caption/hashtag/cover +
luật AN TOÀN chính sách. Ra prompt để DÁN thẳng vào Google Flow/Veo.
"""
from __future__ import annotations

import re

from . import aistudio
from .llm import _chat


def _safe_tag(name: str) -> str:
    """Tên sản phẩm -> thẻ nhất quán @Tag (ASCII, không dấu, không khoảng trắng)."""
    import unicodedata
    s = (name or "SanPham").replace("Đ", "D").replace("đ", "d")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"[^A-Za-z0-9]+", "", s)
    return (s[:36] or "SanPham")


_SCHEMA = (
    '{\n'
    '  "cover": "<tiêu đề cover 4-8 chữ, IN HOA, giật gân>",\n'
    '  "caption": "<caption TikTok có emoji + kể drama ngắn>",\n'
    '  "hashtags": ["#...", "#...", "#..."],\n'
    '  "master_style": "STYLE: Disney Pixar style 3D animation, ... vertical 9:16. '
    'WORLD: realistic Vietnamese domestic interior ... no anthropomorphized organs, '
    'no monster. CHARACTERS: \\"Tên1\\" = <mô tả ngoại hình + trang phục CỐ ĐỊNH>; '
    '\\"Tên2\\" = <...>",\n'
    '  "cast": [{"name": "Tên1", "desc": "..."}],\n'
    '  "scenes": [\n'
    '    {"goal": "<mục tiêu cảnh, EN>", "visual": "<VISUAL tiếng Anh cụ thể>", '
    '"action": "<ACTION EN>", "camera": "<CAMERA EN>", "mood": "<MOOD EN>", '
    '"speaker": "Tên nhân vật nói", "dialogue": "<thoại TIẾNG VIỆT đời thật, kịch '
    'tính, ~30-42 âm tiết>", "characters": ["Tên1", "Tên2"], "product_tag": false}\n'
    '  ]\n'
    '}'
)


def generate(product: str, description: str = "", *, n_scenes: int = 6,
             language: str = "Tiếng Việt", market: str = "Việt Nam",
             audience: str = "", extra: str = "",
             engine_id: str = "affiliate-veo-drama",
             provider: str = "gemini", api_key: str | None = None,
             progress=None) -> dict:
    """Trả về dict: cover/caption/hashtags/master_style/cast/scenes + veo_prompts
    (chuỗi prompt sẵn dán Flow) + storyboard_text (bảng để xem/sửa)."""
    p = progress or (lambda *_: None)
    engine = aistudio.load_engine(engine_id)
    tag = _safe_tag(product)

    prompt = (
        f"{engine.system_prompt}\n\n"
        f"═══════════════════════════════════════\n"
        f"NHIỆM VỤ — VIẾT KỊCH BẢN NHÂN VẬT + DỰNG PROMPT VEO:\n"
        f"SẢN PHẨM: {product}\n"
        f"MÔ TẢ/DỮ LIỆU SẢN PHẨM: {description or '(chưa có — diễn đạt bảo thủ, không bịa)'}\n"
        f"THỊ TRƯỜNG: {market}. ĐỐI TƯỢNG: {audience or 'phổ thông'}. {extra}\n"
        f"- Viết đúng {n_scenes} cảnh theo CÔNG THỨC DRAMA BÁN HÀNG của kênh.\n"
        f"- Cảnh có sản phẩm để \"product_tag\": true; app sẽ tự gắn thẻ @{tag}_1.\n"
        f"- Thoại {language}, ĐỜI THẬT & kịch tính; cảnh cuối là CTA bấm giỏ hàng.\n"
        f"- Tôn trọng AN TOÀN chính sách (không claim y khoa cứng, hình ảnh an toàn).\n"
        f"CHỈ trả về JSON đúng schema sau (không giải thích, không markdown):\n{_SCHEMA}"
    )
    p("Đang viết kịch bản nhân vật (drama bán hàng)…")
    out = _chat(prompt, provider=provider, api_key=api_key, model=None)
    try:
        data = aistudio._json_from(out)
    except Exception:  # noqa: BLE001 — _json_from ném JSONDecodeError thô
        data = None
    if not isinstance(data, dict):
        raise RuntimeError("LLM không trả JSON hợp lệ cho kịch bản Veo.")

    master = str(data.get("master_style", "")).strip()
    # bỏ phần tử scenes không phải object (LLM đôi khi trả chuỗi lẫn vào)
    scenes = [sc for sc in (data.get("scenes") or []) if isinstance(sc, dict)]
    # dựng prompt Veo mỗi cảnh (MASTER STYLE chỉ ở cảnh 1) + đếm số từ
    veo_prompts = []
    for i, sc in enumerate(scenes):
        chars = sc.get("characters") or ([sc.get("speaker")] if sc.get("speaker") else [])
        char_tags = "".join(f'[character: "{c}"] ' for c in chars if c)
        prod = f"@{tag}_1 " if sc.get("product_tag") else ""
        head = f"[MASTER STYLE: {master}] " if i == 0 and master else ""
        speaker = sc.get("speaker", "")
        dialogue = str(sc.get("dialogue", "")).strip()
        sc["word_count"] = len(dialogue.split())
        veo = (
            f"Prompt {i + 1}: {head}{char_tags}{prod}"
            f"SCENE_GOAL: {sc.get('goal', '')}. "
            f"VISUAL: {sc.get('visual', '')}. "
            f"ACTION: {sc.get('action', '')}. "
            f"CAMERA: {sc.get('camera', '')}. "
            f"MOOD: {sc.get('mood', '')}. "
            f'Dialogue: "[{speaker}]: {dialogue}"'
        )
        veo_prompts.append(veo)

    # bảng storyboard người đọc
    rows = ["| # | VISUAL & VFX | ACTION/CAMERA/MOOD | Thoại (Số từ) |",
            "|---|---|---|---|"]
    for i, sc in enumerate(scenes):
        rows.append(
            f"| {i + 1} | {sc.get('visual', '')} | "
            f"{sc.get('action', '')} / {sc.get('camera', '')} / {sc.get('mood', '')} | "
            f"[{sc.get('speaker', '')}]: {sc.get('dialogue', '')} "
            f"({sc.get('word_count', 0)} từ) |")
    storyboard_text = "\n".join(rows)

    return {
        "product": product,
        "product_tag": f"@{tag}_1",
        "cover": data.get("cover", ""),
        "caption": data.get("caption", ""),
        "hashtags": data.get("hashtags", []),
        "master_style": master,
        "cast": data.get("cast", []),
        "scenes": scenes,
        "veo_prompts": veo_prompts,
        "storyboard_text": storyboard_text,
    }
