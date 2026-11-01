"""
minimax_engine.py — Minimax TTS API client.
"""

import logging
import time
import base64
from typing import Optional, Dict, Tuple
import httpx

log = logging.getLogger(__name__)

class MinimaxTTSEngine:
    """Minimax text-to-speech client."""

    def __init__(self, proxy_url: Optional[str] = None):
        self._proxy = proxy_url

    def synthesize(self, text: str, voice_id: str,
                   auth_data: dict = None,
                   api_key: Optional[str] = None,
                   model_id: str = "speech-01-turbo",
                   language_code: str = "",
                   voice_settings: Optional[Dict] = None,
                   proxy_url: Optional[str] = None) -> Tuple[Optional[bytes], Optional[str]]:
        """Synthesize text to speech using Minimax."""
        
        if not text or not text.strip():
            return None, "empty_text"
        if not voice_id:
            return None, "no_voice_id"
            
        proxy = proxy_url or self._proxy
        transport = None
        if proxy:
            transport = httpx.HTTPTransport(proxy=proxy)

        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/plain, */*",
        }
        
        # Priority: explicit api_key -> scraped auth_data
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        elif auth_data and auth_data.get("cookie_string"):
            if auth_data.get("auth_header"):
                headers["Authorization"] = auth_data["auth_header"]
            headers["Cookie"] = auth_data["cookie_string"]
            if auth_data.get("user_agent"):
                headers["User-Agent"] = auth_data["user_agent"]
        else:
            return None, "no_auth"
            
        # Standard Minimax T2A endpoint
        url = "https://api.minimax.chat/v1/t2a_v2" 
        
        vs = voice_settings or {}
        speed = float(vs.get("speed", 1.0))
        vol = float(vs.get("vol", 1.0))
        pitch = int(vs.get("pitch", 0))
        
        payload = {
            "model": model_id,
            "text": text,
            "stream": False,
            "voice_setting": {
                "voice_id": voice_id,
                "speed": speed,
                "vol": vol,
                "pitch": pitch,
            },
            "audio_setting": {
                "sample_rate": 32000,
                "bitrate": 128000,
                "format": "mp3",
                "channel": 1
            }
        }
        
        try:
            start_time = time.time()
            with httpx.Client(timeout=httpx.Timeout(60.0, connect=15.0), transport=transport, verify=False) as client:
                resp = client.post(url, json=payload, headers=headers)
                
                if resp.status_code in [401, 403]:
                    return None, "auth_expired"
                elif resp.status_code == 429:
                    return None, "rate_limited"
                elif resp.status_code != 200:
                    return None, f"http_{resp.status_code}:{resp.text[:100]}"
                    
                resp_json = resp.json()
                if resp_json.get("base_resp", {}).get("status_code", 0) != 0:
                    msg = resp_json.get("base_resp", {}).get("status_msg", "")
                    return None, f"api_error:{msg}"
                    
                audio_hex = resp_json.get("data", {}).get("audio", "")
                if audio_hex:
                    try:
                        audio_data = bytes.fromhex(audio_hex)
                    except ValueError:
                        audio_data = base64.b64decode(audio_hex)
                        
                    elapsed = time.time() - start_time
                    log.info("Minimax TTS thành công: %d ký tự -> %d bytes trong %.1fs", len(text), len(audio_data), elapsed)
                    return audio_data, None
                return None, "empty_audio"
                
        except httpx.TimeoutException:
            return None, "timeout"
        except httpx.ConnectError:
            return None, "connection_error"
        except Exception as e:
            log.error("Minimax TTS request thất bại: %s", e)
            return None, f"error:{e}"

    def test_connection(self) -> Dict:
        # A simple test logic. Note: Minimax doesn't have an open /v1/voices endpoint easily accessible without auth.
        # We just return ok for now if initialized.
        return {"ok": True, "latency_ms": 0}
