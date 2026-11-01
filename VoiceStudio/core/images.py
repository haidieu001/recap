"""Sinh/lấy ảnh cho từng cảnh video faceless.

Provider:
- pollinations : text-to-image AI, MIỄN PHÍ, không cần key (mặc định)
- pexels       : ảnh/stock thật, cần API key (chất lượng cao, có bản quyền free)
"""
from __future__ import annotations

import os
import time
import urllib.parse

import requests


def gen_image(
    prompt: str,
    out_path: str,
    *,
    provider: str = "pollinations",
    width: int = 1280,
    height: int = 720,
    seed: int | None = None,
    api_key: str | None = None,
    retries: int = 3,
) -> str:
    if provider == "pollinations":
        return _pollinations(prompt, out_path, width, height, seed, retries)
    if provider == "pexels":
        return _pexels(prompt, out_path, api_key, retries, width, height)
    raise ValueError(f"Image provider không hỗ trợ: {provider}")


def _pollinations(prompt: str, out_path: str, width: int, height: int,
                  seed: int | None, retries: int) -> str:
    enc = urllib.parse.quote(prompt[:900])
    params = f"width={width}&height={height}&nologo=true&model=flux"
    if seed is not None:
        params += f"&seed={seed}"
    url = f"https://image.pollinations.ai/prompt/{enc}?{params}"
    last = None
    for attempt in range(retries):
        try:
            r = requests.get(url, timeout=120)
            if r.status_code == 200 and len(r.content) > 3000:
                with open(out_path, "wb") as f:
                    f.write(r.content)
                return out_path
            last = f"HTTP {r.status_code}, {len(r.content)} bytes"
        except Exception as e:  # noqa: BLE001
            last = str(e)
        time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"Pollinations lỗi sau {retries} lần: {last}")


def _pexels(prompt: str, out_path: str, api_key: str | None, retries: int,
            width: int = 1280, height: int = 720) -> str:
    key = api_key or os.environ.get("PEXELS_API_KEY")
    if not key:
        raise RuntimeError("Thiếu Pexels API key.")
    # lấy ~6 từ khoá đầu làm truy vấn
    query = " ".join(prompt.replace(",", " ").split()[:6])
    orientation = "portrait" if height > width else "landscape"  # khớp khung dọc/ngang
    last = None
    for attempt in range(retries):     # có retry như pollinations (1 blip mạng không hỏng cả build)
        try:
            r = requests.get(
                "https://api.pexels.com/v1/search",
                headers={"Authorization": key},
                params={"query": query, "per_page": 1, "orientation": orientation},
                timeout=60,
            )
            r.raise_for_status()
            photos = r.json().get("photos", [])
        except Exception as e:  # noqa: BLE001
            last = str(e)
            time.sleep(2 * (attempt + 1))
            continue
        if not photos:
            # không có ảnh khớp là kết quả QUYẾT ĐỊNH (không phải blip mạng)
            # -> báo ngay, không retry vô ích 3 lần + sleep.
            raise RuntimeError(f"Pexels không có ảnh cho: {query}")
        try:
            img = requests.get(photos[0]["src"]["large2x"], timeout=120)
            img.raise_for_status()
            with open(out_path, "wb") as f:
                f.write(img.content)
            return out_path
        except Exception as e:  # noqa: BLE001
            last = str(e)
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"Pexels lỗi sau {retries} lần: {last}")
