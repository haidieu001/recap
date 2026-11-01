"""
voice_search.py — Search and browse ElevenLabs voice library.
Uses /v1/voices endpoint (public, no auth required) with client-side filtering.
"""

import logging
import random
from typing import Dict, List, Optional

import httpx

from . import engine_config as cfg

log = logging.getLogger(__name__)

# Curated Vietnamese community voices (publicly shared, work with anonymous endpoint)
VIETNAMESE_VOICES = [
    {"voice_id": "JxmKvRaNYFidf0N27Vng", "name": "Son Tran ST3G", "gender": "male", "age": "young", "accent": "vietnamese", "language": "vi", "description": "Giong nam tre, doc sach, voiceover", "use_case": "narration", "category": "shared"},
    {"voice_id": "foH7s9fX31wFFH2yqrFa", "name": "Huyen", "gender": "female", "age": "middle aged", "accent": "vietnamese", "language": "vi", "description": "Giong nu binh tinh, than thien, da nang", "use_case": "narration", "category": "shared"},
    {"voice_id": "a3AkyqGG4v8Pg7SWQ0Y3", "name": "Ngan", "gender": "female", "age": "young", "accent": "vietnamese", "language": "vi", "description": "Giong nu tre, de thuong, vui tuoi", "use_case": "social media", "category": "shared"},
    {"voice_id": "deC6NEXcbavaVWbzjgzb", "name": "Phuong", "gender": "female", "age": "young", "accent": "vietnamese", "language": "vi", "description": "Giong nu muot ma, nhe nhang", "use_case": "narration", "category": "shared"},
    {"voice_id": "DVQIYWzpAqd5qcoIlirg", "name": "MyDuyen", "gender": "female", "age": "young", "accent": "vietnamese", "language": "vi", "description": "Giong nu sang, ro rang, am ap mien Nam", "use_case": "narration", "category": "shared"},
    {"voice_id": "FTYCiQT21H9XQvhRu0ch", "name": "MinhTrung", "gender": "male", "age": "middle aged", "accent": "vietnamese", "language": "vi", "description": "Giong nam truyen cam, doc tin tuc", "use_case": "news", "category": "shared"},
    {"voice_id": "pFZP5JQG7iQjIQuC4Bku", "name": "Lily - Vietnamese", "gender": "female", "age": "young", "accent": "vietnamese", "language": "vi", "description": "Giong nu chuyen nghiep, phat am chuan", "use_case": "narration", "category": "shared"},
    {"voice_id": "jBpfAFnYqbzQVoiCAGJB", "name": "Anh Duc", "gender": "male", "age": "young", "accent": "vietnamese", "language": "vi", "description": "Giong nam tre, nang dong", "use_case": "social media", "category": "shared"},
    {"voice_id": "XB0fDUnXU5powFXDhCwa", "name": "Charlotte - Vietnamese", "gender": "female", "age": "young", "accent": "vietnamese", "language": "vi", "description": "Giong nu trang trong, doc audiobook", "use_case": "audiobook", "category": "shared"},
    {"voice_id": "SAz9YHcvj6GT2YYXdXww", "name": "River - Vietnamese", "gender": "female", "age": "young", "accent": "vietnamese", "language": "vi", "description": "Giong nu binh tinh, thong tin", "use_case": "informative", "category": "shared"},
]


class VoiceSearcher:
    """Search ElevenLabs public voice library."""

    def __init__(self):
        self._cache: Dict[str, Dict] = {}
        self._all_voices: List[Dict] = []
        self._loaded = False

    def _ensure_loaded(self):
        """Load all voices once from the public endpoint + curated Vietnamese voices."""
        if self._loaded and self._all_voices:
            return
        url = f"{cfg.ELEVENLABS_API_BASE}/v1/voices"
        headers = {
            "Accept": "application/json",
            "Accept-Language": "en-US,en;q=0.9",
            "Origin": "https://elevenlabs.io",
            "Referer": "https://elevenlabs.io/",
            "User-Agent": random.choice(cfg.USER_AGENTS),
        }
        try:
            with httpx.Client(timeout=15, verify=False) as client:
                resp = client.get(url, headers=headers)
                resp.raise_for_status()
                data = resp.json()

            self._all_voices = []
            for v in data.get("voices", []):
                voice = self._normalize_voice(v)
                self._all_voices.append(voice)
                self._cache[voice["voice_id"]] = voice

            # Add curated Vietnamese voices (skip duplicates)
            existing_ids = {v["voice_id"] for v in self._all_voices}
            vi_count = 0
            for vi in VIETNAMESE_VOICES:
                if vi["voice_id"] not in existing_ids:
                    voice = {
                        "voice_id": vi["voice_id"],
                        "name": vi["name"],
                        "category": vi.get("category", "shared"),
                        "description": vi.get("description", ""),
                        "preview_url": "",
                        "gender": vi.get("gender", ""),
                        "age": vi.get("age", ""),
                        "accent": vi.get("accent", "vietnamese"),
                        "language": vi.get("language", "vi"),
                        "use_case": vi.get("use_case", ""),
                        "sample_rate": [],
                        "cloned": False,
                    }
                    self._all_voices.append(voice)
                    self._cache[voice["voice_id"]] = voice
                    vi_count += 1

            self._loaded = True
            log.info("Loaded %d voices (%d premade + %d Vietnamese)",
                     len(self._all_voices), len(self._all_voices) - vi_count, vi_count)
        except Exception as e:
            log.error("Failed to load voices: %s", e)
            
        if not self._loaded and not self._all_voices:
            # Fallback to curated voices if API failed
            for vi in VIETNAMESE_VOICES:
                voice = {
                    "voice_id": vi["voice_id"],
                    "name": vi["name"],
                    "category": vi.get("category", "shared"),
                    "description": vi.get("description", ""),
                    "preview_url": "",
                    "gender": vi.get("gender", ""),
                    "age": vi.get("age", ""),
                    "accent": vi.get("accent", "vietnamese"),
                    "language": vi.get("language", "vi"),
                    "use_case": vi.get("use_case", ""),
                    "sample_rate": [],
                    "cloned": False,
                }
                self._all_voices.append(voice)
                self._cache[voice["voice_id"]] = voice
            self._loaded = True
            log.info("Fallback: Loaded %d curated Vietnamese voices", len(self._all_voices))

    def search(self, query: str = "", language: str = "",
               gender: str = "", page: int = 0,
               page_size: int = 30) -> Dict:
        """Search voices with client-side filtering.

        Args:
            query: Search text (name, description, etc.)
            language: Language code filter (e.g., 'vi', 'en')
            gender: 'male' or 'female' or ''
            page: Page number (0-based)
            page_size: Results per page

        Returns:
            Dict with keys: voices (list), has_more (bool), total (int)
        """
        self._ensure_loaded()

        # Filter
        filtered = self._all_voices
        if query:
            q = query.lower()
            filtered = [
                v for v in filtered
                if q in v["name"].lower()
                or q in v.get("description", "").lower()
                or q in v.get("accent", "").lower()
                or q in v.get("language", "").lower()
                or q in v.get("use_case", "").lower()
                or q in v.get("category", "").lower()
            ]
        if language:
            lang = language.lower()
            # Note: ElevenLabs v3 model supports ALL languages with any voice.
            # Premade voices are labeled 'en' but work perfectly with Vietnamese, etc.
            # Only filter if there are voices explicitly tagged with the language.
            lang_voices = [
                v for v in filtered
                if lang in v.get("language", "").lower()
            ]
            # If no voices match the language filter, show all (they all work via v3)
            if lang_voices:
                filtered = lang_voices
        if gender:
            g = gender.lower()
            filtered = [v for v in filtered if v.get("gender", "").lower() == g]

        total = len(filtered)
        start = page * page_size
        end = start + page_size
        page_voices = filtered[start:end]

        return {
            "voices": page_voices,
            "has_more": end < total,
            "total": total,
            "page": page,
        }

    def get_voice_detail(self, voice_id: str) -> Optional[Dict]:
        """Get detailed info about a specific voice."""
        self._ensure_loaded()
        return self._cache.get(voice_id)

    def get_preview_url(self, voice_id: str) -> Optional[str]:
        """Get the preview audio URL for a voice."""
        voice = self.get_voice_detail(voice_id)
        if voice:
            return voice.get("preview_url")
        return None

    def _normalize_voice(self, v: Dict) -> Dict:
        """Normalize voice data from API response."""
        labels = v.get("labels", {})
        return {
            "voice_id": v.get("voice_id", ""),
            "name": v.get("name", "Unknown"),
            "category": v.get("category", ""),
            "description": v.get("description", ""),
            "preview_url": v.get("preview_url", ""),
            "gender": labels.get("gender", ""),
            "age": labels.get("age", ""),
            "accent": labels.get("accent", ""),
            "language": labels.get("language", v.get("language", "")),
            "use_case": labels.get("use_case", ""),
            "sample_rate": v.get("high_quality_base_model_ids", []),
            "cloned": v.get("category", "") == "cloned",
        }

    def is_valid_voice_id(self, voice_id: str) -> bool:
        """Check if a voice_id looks valid."""
        return bool(voice_id and len(voice_id) >= 10)

    def get_popular_voices(self, language: str = "vi") -> List[Dict]:
        """Get popular/featured voices for a language."""
        result = self.search(language=language, page_size=20)
        return result.get("voices", [])

    def reload(self):
        """Force reload voice list from API."""
        self._loaded = False
        self._all_voices.clear()
        self._cache.clear()
        self._ensure_loaded()
