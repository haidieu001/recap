"""
tts_engine.py — ElevenLabs TTS API client.

Supports TWO modes:
  1. API Key mode (recommended): Uses official /v1/text-to-speech endpoint
  2. Anonymous mode: Uses anonymous endpoint with hCaptcha token
"""

import json
import base64
import random
import logging
import time
from typing import Optional, List, Dict, Tuple

import httpx

from . import engine_config as cfg

log = logging.getLogger(__name__)


class TTSEngine:
    """ElevenLabs text-to-speech client."""

    def __init__(self, proxy_url: Optional[str] = None, api_key: Optional[str] = None):
        self._proxy = proxy_url
        self._api_key = api_key

    def synthesize(self, text: str, voice_id: str,
                   captcha_token: str = "",
                   auth_token: str = "",
                   api_key: Optional[str] = None,
                   model_id: str = "",
                   language_code: str = "",
                   voice_settings: Optional[Dict] = None,
                   proxy_url: Optional[str] = None) -> Tuple[Optional[bytes], Optional[str]]:
        """Synthesize text to speech.

        Uses API key if available, otherwise falls back to anonymous+captcha.

        Returns:
            Tuple of (audio_bytes, error_message).
        """
        if not text or not text.strip():
            return None, "empty_text"
        if not voice_id:
            return None, "no_voice_id"

        key = api_key or self._api_key
        if key:
            return self._synthesize_api_key(text, voice_id, key,
                                            model_id, language_code,
                                            voice_settings, proxy_url)
        elif auth_token:
            return self._synthesize_browser_auth(text, voice_id, auth_token,
                                                 model_id, language_code,
                                                 voice_settings, proxy_url)
        elif captcha_token:
            return self._synthesize_anonymous(text, voice_id, captcha_token,
                                             model_id, language_code,
                                             voice_settings, proxy_url)
        else:
            return None, "no_auth"

    def _synthesize_browser_auth(self, text, voice_id, auth_token,
                                 model_id, language_code,
                                 voice_settings, proxy_url) -> Tuple[Optional[bytes], Optional[str]]:
        """Synthesize with the signed-in ElevenLabs web session."""
        model_id = model_id or cfg.DEFAULT_MODEL_ID
        language_code = language_code or cfg.DEFAULT_LANGUAGE
        vs = voice_settings or dict(cfg.VOICE_SETTINGS)
        url = (
            f"{cfg.ELEVENLABS_API_BASE}/v1/text-to-speech/{voice_id}"
            "/stream/with-timestamps"
        )
        payload = {
            "text": text,
            "model_id": model_id,
            "language_code": language_code,
            "voice_settings": {
                "stability": vs.get("stability", 0.75),
                "similarity_boost": vs.get("similarity_boost", 0.80),
                "style": vs.get("style", 0.30),
                "use_speaker_boost": vs.get("use_speaker_boost", True),
                "speed": vs.get("speed", 1.0),
            },
        }
        headers = dict(cfg.ELEVENLABS_HEADERS)
        headers.update({
            "Accept": "application/json",
            "Authorization": f"Bearer {auth_token}",
            "User-Agent": random.choice(cfg.USER_AGENTS),
        })
        proxy = proxy_url or self._proxy
        transport = httpx.HTTPTransport(proxy=proxy) if proxy else None
        try:
            start_time = time.time()
            with httpx.Client(
                timeout=httpx.Timeout(60.0, connect=15.0),
                transport=transport,
                verify=False,
                http2=True,
            ) as client:
                resp = client.post(url, json=payload, headers=headers)
                if resp.status_code == 401:
                    return None, "auth_expired"
                if resp.status_code == 429:
                    return None, "rate_limited"
                if resp.status_code not in (200, 201):
                    try:
                        detail = resp.json().get("detail", {})
                        code = detail.get("code", "") if isinstance(detail, dict) else ""
                        message = detail.get("message", "") if isinstance(detail, dict) else str(detail)
                        if code == "quota_exceeded":
                            return None, "quota_exceeded"
                        return None, f"http_{resp.status_code}:{message[:160]}"
                    except Exception:
                        return None, f"http_{resp.status_code}"

                audio_data = self._parse_streaming_response(resp.text)
                if not audio_data:
                    return None, "empty_audio_response"
                log.info(
                    "TTS (signed-in session) thành công: %d ký tự → %d bytes trong %.1fs",
                    len(text), len(audio_data), time.time() - start_time,
                )
                return audio_data, None
        except httpx.TimeoutException:
            return None, "timeout"
        except httpx.ConnectError:
            return None, "connection_error"
        except Exception as e:
            log.error("TTS signed-in request thất bại: %s", e)
            return None, f"error:{e}"

    def _synthesize_api_key(self, text, voice_id, api_key,
                            model_id, language_code,
                            voice_settings, proxy_url) -> Tuple[Optional[bytes], Optional[str]]:
        """Synthesize using official API key endpoint (direct MP3 response)."""
        model_id = model_id or cfg.DEFAULT_MODEL_ID
        language_code = language_code or cfg.DEFAULT_LANGUAGE
        vs = voice_settings or dict(cfg.VOICE_SETTINGS)

        url = f"{cfg.ELEVENLABS_API_BASE}/v1/text-to-speech/{voice_id}"

        payload = {
            "text": text,
            "model_id": model_id,
            "language_code": language_code,
            "voice_settings": {
                "stability": vs.get("stability", 0.75),
                "similarity_boost": vs.get("similarity_boost", 0.80),
                "style": vs.get("style", 0.30),
                "use_speaker_boost": vs.get("use_speaker_boost", True),
                "speed": vs.get("speed", 1.0),
            },
        }

        headers = {
            "Accept": "audio/mpeg",
            "Content-Type": "application/json",
            "xi-api-key": api_key,
        }

        proxy = proxy_url or self._proxy
        transport = None
        if proxy:
            transport = httpx.HTTPTransport(proxy=proxy)

        try:
            start_time = time.time()
            with httpx.Client(
                timeout=httpx.Timeout(60.0, connect=15.0),
                transport=transport,
                verify=False,
            ) as client:
                resp = client.post(url, json=payload, headers=headers)

                if resp.status_code == 401:
                    return None, "invalid_api_key"
                elif resp.status_code == 429:
                    return None, "rate_limited"
                elif resp.status_code == 400:
                    try:
                        err = resp.json()
                        detail = err.get("detail", {}).get("message", str(err))
                    except Exception:
                        detail = resp.text[:200]
                    return None, f"bad_request:{detail}"
                elif resp.status_code != 200:
                    return None, f"http_{resp.status_code}"

                audio_data = resp.content
                if not audio_data or len(audio_data) < 100:
                    return None, "empty_audio"

                elapsed = time.time() - start_time
                log.info("TTS (API key) thành công: %d ký tự → %d bytes trong %.1fs",
                         len(text), len(audio_data), elapsed)
                return audio_data, None

        except httpx.TimeoutException:
            return None, "timeout"
        except httpx.ConnectError:
            return None, "connection_error"
        except Exception as e:
            log.error("TTS request thất bại: %s", e)
            return None, f"error:{e}"

    def _synthesize_anonymous(self, text, voice_id, captcha_token,
                              model_id, language_code,
                              voice_settings, proxy_url) -> Tuple[Optional[bytes], Optional[str]]:
        """Synthesize using anonymous endpoint (requires captcha token)."""
        model_id = model_id or cfg.DEFAULT_MODEL_ID
        language_code = language_code or cfg.DEFAULT_LANGUAGE
        vs = voice_settings or dict(cfg.VOICE_SETTINGS)

        endpoint = cfg.ELEVENLABS_ANON_ENDPOINT.format(voice_id=voice_id)
        url = f"{cfg.ELEVENLABS_API_BASE}{endpoint}"

        payload = {
            "text": text,
            "model_id": model_id,
            "language_code": language_code,
            "voice_settings": {
                "stability": vs.get("stability", 0.75),
                "similarity_boost": vs.get("similarity_boost", 0.80),
                "style": vs.get("style", 0.30),
                "use_speaker_boost": vs.get("use_speaker_boost", True),
                "speed": vs.get("speed", 1.0),
            },
            "hcaptcha_token": captcha_token,
        }

        headers = dict(cfg.ELEVENLABS_HEADERS)
        headers["User-Agent"] = random.choice(cfg.USER_AGENTS)

        proxy = proxy_url or self._proxy
        transport = None
        if proxy:
            transport = httpx.HTTPTransport(proxy=proxy)

        try:
            start_time = time.time()
            with httpx.Client(
                timeout=httpx.Timeout(30.0, connect=10.0),
                transport=transport,
                verify=False,
                http2=True,
            ) as client:
                resp = client.post(url, json=payload, headers=headers)

                if resp.status_code == 401:
                    try:
                        detail = resp.json().get("detail", {})
                        if isinstance(detail, dict) and detail.get("status") == "quota_exceeded":
                            return None, "anonymous_quota_exceeded"
                    except Exception:
                        pass
                    return None, "captcha_expired"
                elif resp.status_code == 429:
                    return None, "rate_limited"
                elif resp.status_code == 422:
                    try:
                        err_body = resp.json()
                        log.error("422 Unprocessable: %s", json.dumps(err_body, ensure_ascii=False)[:500])
                        detail = err_body.get("detail", "")
                        if isinstance(detail, list):
                            detail = "; ".join([d.get("msg", str(d)) for d in detail])
                        elif isinstance(detail, dict):
                            detail = detail.get("message", str(detail))
                    except Exception:
                        detail = resp.text[:300]
                        log.error("422 raw: %s", detail)
                    return None, f"validation_error:{detail}"
                elif resp.status_code != 200:
                    return None, f"http_{resp.status_code}"

                audio_data = self._parse_streaming_response(resp.text)
                if not audio_data:
                    return None, "empty_audio_response"

                elapsed = time.time() - start_time
                log.info("TTS (ẩn danh) thành công: %d ký tự → %d bytes trong %.1fs",
                         len(text), len(audio_data), elapsed)
                return audio_data, None

        except httpx.TimeoutException:
            return None, "timeout"
        except httpx.ConnectError:
            return None, "connection_error"
        except Exception as e:
            log.error("TTS request thất bại: %s", e)
            return None, f"error:{e}"

    def _parse_streaming_response(self, body: str) -> Optional[bytes]:
        """Parse streaming JSON response containing audio_base64 chunks."""
        audio_chunks: List[bytes] = []
        for line in body.split('\n'):
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                b64 = obj.get("audio_base64", "")
                if b64:
                    audio_chunks.append(base64.b64decode(b64))
            except (json.JSONDecodeError, Exception):
                continue

        if not audio_chunks:
            try:
                obj = json.loads(body)
                b64 = obj.get("audio_base64", "")
                if b64:
                    return base64.b64decode(b64)
            except Exception:
                pass
            return None
        return b''.join(audio_chunks)

    def test_connection(self, proxy_url: Optional[str] = None) -> Dict:
        """Test connectivity to ElevenLabs API."""
        proxy = proxy_url or self._proxy
        transport = None
        if proxy:
            transport = httpx.HTTPTransport(proxy=proxy)
        try:
            start = time.time()
            with httpx.Client(timeout=10, transport=transport, verify=False) as client:
                resp = client.get(f"{cfg.ELEVENLABS_API_BASE}/v1/voices")
                latency = (time.time() - start) * 1000
                return {"ok": resp.status_code == 200, "latency_ms": round(latency), "status": resp.status_code}
        except Exception as e:
            return {"ok": False, "latency_ms": 0, "error": str(e)}
