"""Text-to-speech đa nhà cung cấp: Edge (miễn phí), OpenAI, ElevenLabs.

Tất cả provider đều xuất ra file MP3. Giọng tiếng Việt mặc định dùng Edge.
"""
from __future__ import annotations

import asyncio
import logging
import os
import sys
import tempfile
import threading
import time
from pathlib import Path

import requests

log = logging.getLogger("vs.tts")

# Giọng Việt của Edge-TTS (miễn phí).
EDGE_VI_VOICES = {
    "Nam — NamMinh": "vi-VN-NamMinhNeural",
    "Nữ — HoaiMy": "vi-VN-HoaiMyNeural",
}
DEFAULT_EDGE_VOICE = "vi-VN-NamMinhNeural"


class TTSProvider:
    name = "base"

    def synth(self, text: str, out_mp3: str, **kw) -> str:
        raise NotImplementedError


class EdgeTTS(TTSProvider):
    """Miễn phí, không cần API key. Giọng Việt tự nhiên."""
    name = "edge"

    def synth(self, text: str, out_mp3: str, *, voice: str = DEFAULT_EDGE_VOICE,
              rate: str = "+0%", pitch: str = "+0Hz", retries: int = 4, **kw) -> str:
        import time

        import edge_tts

        async def _go():
            communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
            await communicate.save(out_mp3)

        def _once():
            try:
                asyncio.run(_go())
            except RuntimeError as e:
                # CHỈ fallback khi lỗi là "đã có event loop đang chạy";
                # RuntimeError khác (từ edge_tts/mạng) ném tiếp — tránh gọi đôi.
                if "running event loop" not in str(e):
                    raise
                loop = asyncio.new_event_loop()
                try:
                    loop.run_until_complete(_go())
                finally:
                    loop.close()

        last = None
        for attempt in range(retries):
            try:
                _once()
                if os.path.exists(out_mp3) and os.path.getsize(out_mp3) > 0:
                    return out_mp3
            except Exception as e:            # NoAudioReceived hay chập chờn mạng
                last = e
            time.sleep(1.2 * (attempt + 1))   # đợi tăng dần rồi thử lại
        raise RuntimeError(
            f"Edge-TTS không tạo được audio sau {retries} lần thử. "
            f"Kiểm tra mạng/giọng. Lỗi cuối: {last}"
        )

    @staticmethod
    def list_voices(lang: str = "vi") -> list[str]:
        """Giọng Edge theo NGÔN NGỮ (vi/en/zh/ja…). lang rỗng = tất cả.
        Trước đây hàm này khoá cứng 'vi-' nên không lồng tiếng Anh được."""
        import edge_tts

        pref = (lang or "").strip().lower()

        async def _list():
            voices = await edge_tts.list_voices()
            return [v["ShortName"] for v in voices
                    if not pref or v["ShortName"].lower().startswith(pref + "-")]
        try:
            return asyncio.run(_list())
        except RuntimeError:
            loop = asyncio.new_event_loop()
            out = loop.run_until_complete(_list())
            loop.close()
            return out

    @staticmethod
    def list_vietnamese_voices() -> list[str]:   # giữ tương thích ngược
        return EdgeTTS.list_voices("vi")


# Giọng Kokoro tuyển chọn. Giọng Việt (vi_*) dùng model riêng contextboxai;
# còn lại: ký tự đầu = ngôn ngữ (a=Anh-Mỹ, b=Anh-Anh, z=Trung, j=Nhật).
KOKORO_VI_REPO = "contextboxai/Kokoro-Vietnamese"
KOKORO_VI_VOICES = {           # id hiển thị -> tên file voicepack (đủ 14 giọng)
    "vi_diem_trinh": "diem_trinh",
    "vi_ngoc_huyen": "ngoc_huyen",
    "vi_mai_linh": "mai_linh",
    "vi_mai_loan": "mai_loan",
    "vi_my_yen": "my_yen",
    "vi_thuc_trinh": "thuc_trinh",
    "vi_hung_thinh": "hung_thinh",
    "vi_manh_dung": "manh_dung",
    "vi_phat_tai": "phat_tai",
    "vi_thanh_dat": "thanh_dat",
    "vi_tuan_ngoc": "tuan_ngoc",
    "vi_duc_an": "duc_an",
    "vi_duc_duy": "duc_duy",
    "vi_storyvert": "storyvert",
}
KOKORO_VI_LABELS = {           # nhãn hiển thị đẹp (kèm giới tính)
    "vi_diem_trinh": "🇻🇳 Diễm Trinh (nữ)",
    "vi_ngoc_huyen": "🇻🇳 Ngọc Huyền (nữ)",
    "vi_mai_linh": "🇻🇳 Mai Linh (nữ)",
    "vi_mai_loan": "🇻🇳 Mai Loan (nữ)",
    "vi_my_yen": "🇻🇳 Mỹ Yến (nữ)",
    "vi_thuc_trinh": "🇻🇳 Thục Trinh (nữ)",
    "vi_hung_thinh": "🇻🇳 Hưng Thịnh (nam)",
    "vi_manh_dung": "🇻🇳 Mạnh Dũng (nam)",
    "vi_phat_tai": "🇻🇳 Phát Tài (nam)",
    "vi_thanh_dat": "🇻🇳 Thành Đạt (nam)",
    "vi_tuan_ngoc": "🇻🇳 Tuấn Ngọc (nam)",
    "vi_duc_an": "🇻🇳 Đức An (nam)",
    "vi_duc_duy": "🇻🇳 Đức Duy (nam)",
    "vi_storyvert": "🇻🇳 Storyvert",
}
KOKORO_VOICES = [
    *KOKORO_VI_VOICES.keys(),                                    # 14 giọng TIẾNG VIỆT
    "af_heart", "af_bella", "af_nicole", "af_sarah", "af_sky",   # Anh-Mỹ nữ
    "am_michael", "am_fenrir", "am_puck", "am_adam",             # Anh-Mỹ nam
    "bf_emma", "bf_isabella",                                     # Anh-Anh nữ
    "bm_george", "bm_fable", "bm_lewis",                          # Anh-Anh nam
    "zf_xiaobei", "zm_yunjian",                                   # Trung
    "jf_alpha", "jm_kumo",                                        # Nhật
]
DEFAULT_KOKORO_VOICE = "vi_diem_trinh"

# Tiền tố giọng Kokoro theo ngôn ngữ (a/b = Anh-Mỹ / Anh-Anh, z = Trung, j = Nhật).
KOKORO_LANG_PREFIX = {
    "vi": ("vi_",),
    "en": ("af_", "am_", "bf_", "bm_"),
    "zh": ("zf_", "zm_"),
    "ja": ("jf_", "jm_"),
}


def kokoro_voices_for(lang: str = "") -> list[str]:
    """Giọng Kokoro hợp NGÔN NGỮ đích. Không rõ ngôn ngữ -> trả tất cả."""
    pref = KOKORO_LANG_PREFIX.get((lang or "").strip().lower())
    if not pref:
        return list(KOKORO_VOICES)
    return [v for v in KOKORO_VOICES if v.startswith(pref)]


def default_voice_for(provider: str, lang: str = "vi") -> str:
    """Giọng mặc định hợp ngôn ngữ (vd đích English -> giọng Anh, không phải vi_*)."""
    lang = (lang or "vi").strip().lower()
    if provider == "kokoro":
        vs = kokoro_voices_for(lang)
        return vs[0] if vs else DEFAULT_KOKORO_VOICE
    if provider == "edge":
        return DEFAULT_EDGE_VOICE if lang == "vi" else ""
    return ""


def _write_mp3(audio, out_mp3: str) -> str:
    """Ghi mảng audio 24kHz ra MP3 (dùng ffmpeg cho đồng nhất)."""
    import subprocess
    import tempfile

    import soundfile as sf

    from .ffmpeg_utils import find_ffmpeg

    fd, wav = tempfile.mkstemp(suffix=".wav", prefix="vs_kokoro_")
    os.close(fd)
    sf.write(wav, audio, 24000)
    ff = find_ffmpeg()
    flags = 0x08000000 if os.name == "nt" else 0
    r = subprocess.run([ff, "-y", "-i", wav, "-b:a", "192k", out_mp3],
                       capture_output=True, creationflags=flags)
    try:
        os.remove(wav)
    except OSError:
        pass
    if r.returncode != 0:
        raise RuntimeError("Chuyển audio Kokoro sang MP3 thất bại.")
    return out_mp3


class KokoroTTS(TTSProvider):
    """Miễn phí, chạy local (CPU). Có tiếng Việt (vi_*) + Anh/Trung/Nhật."""
    name = "kokoro"
    _pipes: dict = {}
    _vi: dict = {}      # cache engine tiếng Việt: model/g2p/packs

    # ---- Giọng chuẩn (Anh/Trung/Nhật) qua KPipeline ----
    def _pipeline(self, lang_code: str):
        if lang_code not in self._pipes:
            from kokoro import KPipeline
            self._pipes[lang_code] = KPipeline(lang_code=lang_code)
        return self._pipes[lang_code]

    # ---- Engine tiếng Việt (model contextboxai + misaki.vi) ----
    @staticmethod
    def _convert_vi_state(state: dict, want_old_wn: bool) -> dict:
        """Checkpoint VN lưu weight_norm ĐỊNH DẠNG MỚI
        (parametrizations.weight.original0/1). Tuỳ phiên bản torch, KModel có thể
        dùng định dạng CŨ (weight_g/weight_v — torch cũ) hoặc MỚI (torch >=2.13).
        Bỏ tiền tố 'module.' và đổi key cho khớp định dạng model đang dùng.
        Nếu lệch định dạng -> nửa decoder là trọng số ngẫu nhiên -> nhiễu."""
        out = {}
        for k, v in state.items():
            if k.startswith("module."):
                k = k[7:]
            if want_old_wn:
                k = k.replace(".parametrizations.weight.original0", ".weight_g")
                k = k.replace(".parametrizations.weight.original1", ".weight_v")
            out[k] = v
        return out

    def _vi_engine(self):
        if not self._vi:
            import torch
            from huggingface_hub import hf_hub_download
            from kokoro import KModel
            from vig2p.core import create_backend
            cfg = hf_hub_download(KOKORO_VI_REPO, "config.json")
            wts = hf_hub_download(KOKORO_VI_REPO, "kokoro_vi.pth")
            model = KModel(repo_id=KOKORO_VI_REPO, config=cfg, model=wts).eval()
            # Tự nhận diện định dạng weight_norm mà model đang dùng.
            mkeys = model.decoder.state_dict().keys()
            model_uses_new = any(
                "parametrizations.weight.original" in k for k in mkeys)
            want_old = not model_uses_new
            # Nạp lại ĐÚNG (KModel tự nạp có thể lệch định dạng -> nhiễu).
            sd = torch.load(wts, map_location="cpu", weights_only=True)
            for blk, st in sd.items():
                getattr(model, blk).load_state_dict(
                    self._convert_vi_state(st, want_old), strict=False)
            # vig2p (sea-g2p) = ĐÚNG bộ chuyển âm model được train (giống Revo):
            # sinh âm vị + thanh điệu (→↘↗↓ + glottal ʔ) khớp vocab. misaki thì
            # sai định dạng -> mất thanh -> đọc sai dấu.
            self._vi.update(model=model, g2p_backend=create_backend(), packs={})
        return self._vi

    def _vi_pack(self, voicefile: str):
        eng = self._vi_engine()
        if voicefile not in eng["packs"]:
            import torch
            from huggingface_hub import hf_hub_download
            pf = hf_hub_download(KOKORO_VI_REPO, f"voicepacks/{voicefile}.pt")
            eng["packs"][voicefile] = torch.load(pf, weights_only=True)
        return eng["packs"][voicefile]

    def _synth_vi(self, text: str, voicefile: str, speed: float):
        import re

        import numpy as np
        from vig2p import phonemize_text
        eng = self._vi_engine()
        pack = self._vi_pack(voicefile)
        # tách câu để tránh vượt 510 âm vị mỗi lần đọc
        parts = [p.strip() for p in re.split(r"(?<=[.!?…\n])\s+", text) if p.strip()]
        audios = []
        for part in parts or [text]:
            ps = phonemize_text(part, backend=eng["g2p_backend"])
            if not ps:
                continue
            if len(ps) > 510:
                ps = ps[:510]
            ref = pack[len(ps) - 1]
            a = eng["model"](ps, ref, speed=speed).detach().cpu().numpy()
            audios.append(a)
        if not audios:
            raise RuntimeError("Kokoro (VN) không tạo được audio.")
        return np.concatenate(audios)

    def synth(self, text: str, out_mp3: str, *, voice: str = DEFAULT_KOKORO_VOICE,
              speed: float = 1.0, **kw) -> str:
        import re

        import numpy as np

        voice = voice or DEFAULT_KOKORO_VOICE
        if voice in KOKORO_VI_VOICES:
            audio = self._synth_vi(text, KOKORO_VI_VOICES[voice], speed)
        else:
            # giọng Kokoro hợp lệ dạng <lang><f/m>_<tên> (af_heart, zm_yunjian…);
            # voice lạ (vd giọng Edge 'vi-VN-…' còn sót khi đổi provider) mà lấy
            # voice[0] làm lang_code sẽ crash khó hiểu -> báo lỗi rõ ràng.
            if not re.match(r"^[a-z][fm]_\w+$", voice):
                raise ValueError(
                    f"Giọng '{voice}' không phải giọng Kokoro hợp lệ — "
                    f"hãy chọn lại giọng sau khi đổi nhà cung cấp TTS.")
            pipe = self._pipeline(voice[0])
            chunks = [a for _, _, a in pipe(text, voice=voice, speed=speed)]
            if not chunks:
                raise RuntimeError("Kokoro không tạo được audio.")
            audio = np.concatenate(chunks)
        return _write_mp3(audio, out_mp3)


# ---- viXTTS: clone giọng Việt từ mẫu (local, offline) ----
from pathlib import Path as _Path


def _models_root() -> _Path:
    # Cho phép đổi thư mục model qua env (app đóng gói ghi vào thư mục ghi-được),
    # mặc định = <project>/models (khi chạy dev tại chỗ).
    env = os.environ.get("VOICESTUDIO_MODELS")
    return _Path(env) if env else _Path(__file__).resolve().parent.parent / "models"


VIXTTS_DIR = _models_root() / "viXTTS"
VIXTTS_REFS = VIXTTS_DIR / "refs"          # thư mục các file giọng mẫu (.wav/.mp3)


class ViXTTS(TTSProvider):
    """Clone giọng tiếng Việt từ audio mẫu (viXTTS/XTTS-v2, chạy local CPU).
    Thanh điệu chuẩn hơn Kokoro; đọc được giọng BẤT KỲ từ file mẫu.
    Chậm (~5× thời gian thực trên CPU)."""
    name = "vixtts"
    _model = None
    _patched = False

    @classmethod
    def _ensure_model(cls):
        if cls._model is not None:
            return cls._model
        import TTS.tts.layers.xtts.tokenizer as tokmod
        from TTS.tts.configs.xtts_config import XttsConfig
        from TTS.tts.models.xtts import Xtts

        if not cls._patched:
            _orig = tokmod.VoiceBpeTokenizer.preprocess_text

            def _pre_vi(self, txt, lang):
                if lang == "vi":
                    return txt.lower().strip()
                return _orig(self, txt, lang)

            tokmod.VoiceBpeTokenizer.preprocess_text = _pre_vi
            cls._patched = True

        cfg = XttsConfig()
        cfg.load_json(str(VIXTTS_DIR / "config.json"))
        model = Xtts.init_from_config(cfg)
        model.load_checkpoint(cfg, checkpoint_dir=str(VIXTTS_DIR),
                              use_deepspeed=False,
                              vocab_path=str(VIXTTS_DIR / "vocab.json"))
        model.eval()
        # Bảng char_limits gốc thiếu 'vi' -> enable_text_splitting lỗi KeyError.
        try:
            model.tokenizer.char_limits.setdefault("vi", 250)
        except Exception:
            pass
        cls._model = (model, cfg)
        return cls._model

    _lat_cache: dict = {}
    _VI_CHARS = "àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ"

    @classmethod
    def _detect_lang(cls, text: str) -> str:
        """Có ký tự đặc trưng tiếng Việt -> vi, ngược lại -> en (Adam đọc 2 thứ)."""
        return "vi" if any(c in cls._VI_CHARS for c in text.lower()) else "en"

    @staticmethod
    def _split_sentences(text: str, lang: str) -> list[str]:
        import re
        if lang == "vi":
            try:
                from underthesea import sent_tokenize
                return [s for s in sent_tokenize(text) if s.strip()]
            except Exception:
                pass
        return [s.strip() for s in re.split(r"(?<=[.!?…\n])\s+", text) if s.strip()]

    def synth(self, text: str, out_mp3: str, *, voice: str = "",
              ref_audio: str | None = None, speed: float = 1.0,
              lang: str | None = None, **kw) -> str:
        import numpy as np

        # xác định file giọng mẫu: ref_audio trực tiếp, hoặc theo tên trong refs/
        ref = ref_audio
        if not ref and voice:
            for ext in (".wav", ".mp3", ".m4a", ".flac"):
                cand = VIXTTS_REFS / f"{voice}{ext}"
                if cand.exists():
                    ref = str(cand)
                    break
        if not ref:
            files = sorted(VIXTTS_REFS.glob("*.*")) if VIXTTS_REFS.exists() else []
            files = [f for f in files if f.suffix.lower() in
                     (".wav", ".mp3", ".m4a", ".flac")]
            if not files:
                raise RuntimeError("viXTTS cần file giọng mẫu (chưa có mẫu nào).")
            ref = str(files[0])

        lang = lang or self._detect_lang(text)
        if lang == "vi":
            try:
                from underthesea import text_normalize
                text = text_normalize(text)
            except Exception:
                pass

        model, cfg = self._ensure_model()
        # cache conditioning latents theo file mẫu (khỏi tính lại mỗi câu).
        # gpt_cond_len=30 (mặc định 6): dùng NHIỀU giây mẫu hơn -> bắt trọn phong
        # cách nói -> tự nhiên/giống hơn. sound_norm_refs: chuẩn hóa âm lượng mẫu.
        if ref not in self._lat_cache:
            self._lat_cache[ref] = model.get_conditioning_latents(
                audio_path=[ref], gpt_cond_len=30, gpt_cond_chunk_len=6,
                max_ref_length=30, sound_norm_refs=True)
        gpt, spk = self._lat_cache[ref]
        sp = max(0.5, min(2.0, speed))

        chunks = []
        for sent in self._split_sentences(text, lang):
            out = model.inference(
                sent, lang, gpt, spk, temperature=0.75, length_penalty=1.0,
                repetition_penalty=10.0, top_k=30, top_p=0.85, speed=sp,
                enable_text_splitting=True)
            chunks.append(np.asarray(out["wav"], dtype="float32"))
        if not chunks:
            raise RuntimeError("viXTTS không tạo được audio.")
        audio = np.concatenate(chunks)
        return _write_mp3(audio, out_mp3)


class OpenAITTS(TTSProvider):
    """Trả phí, giọng tự nhiên nhiều cảm xúc. Cần OPENAI_API_KEY."""
    name = "openai"

    def synth(self, text: str, out_mp3: str, *, voice: str = "alloy",
              model: str = "gpt-4o-mini-tts", api_key: str | None = None, **kw) -> str:
        key = api_key or os.environ.get("OPENAI_API_KEY")
        if not key:
            raise RuntimeError("Thiếu OpenAI API key cho TTS.")
        from openai import OpenAI
        client = OpenAI(api_key=key)
        with client.audio.speech.with_streaming_response.create(
            model=model, voice=voice, input=text,
        ) as resp:
            resp.stream_to_file(out_mp3)
        return out_mp3


# ─── Tích hợp No-API Engine từ D:\2026\VOICE (ElevenLabs Voice Pro) ───
VOICE_PRO_DIR = Path(__file__).parent.parent / "voice_pro"
# Fallback to D:/2026/VOICE if local copy not found
if not VOICE_PRO_DIR.exists():
    VOICE_PRO_DIR = Path("D:/2026/VOICE")
VOICE_PRO_URL = "http://127.0.0.1:5055"
_VOICE_PRO_LOCK = threading.Lock()
_VOICE_PRO_PROC = None
_VOICE_PRO_PROBE: tuple[float, bool] = (0.0, False)   # (thời điểm, kết quả)


def _probe_voice_pro(timeout: float = 0.8) -> bool:
    """Hỏi thăm cổng 5055 một lần, không có tác dụng phụ."""
    try:
        return requests.get(f"{VOICE_PRO_URL}/api/status",
                            timeout=timeout).status_code == 200
    except Exception:
        return False


def voice_pro_running(max_age: float = 2.0) -> bool:
    """CHỈ kiểm tra dịch vụ có đang chạy hay không — KHÔNG BAO GIỜ khởi động.
    Dùng cho endpoint trạng thái mà UI poll liên tục; kết quả nhớ đệm
    `max_age` giây để nhiều panel cùng poll không dội request."""
    global _VOICE_PRO_PROBE
    ts, ok = _VOICE_PRO_PROBE
    now = time.time()
    if now - ts < max_age:
        return ok
    ok = _probe_voice_pro()
    _VOICE_PRO_PROBE = (now, ok)
    return ok


def _ensure_voice_pro_service(timeout: float = 6.0) -> bool:
    """Khởi động dịch vụ Voice Pro (No-API) cổng 5055 nếu chưa chạy.

    CHỈ gọi khi người dùng thật sự cần (tạo giọng, mở captcha/đăng nhập) —
    endpoint trạng thái phải dùng voice_pro_running().
    """
    global _VOICE_PRO_PROC, _VOICE_PRO_PROBE
    if _probe_voice_pro():
        _VOICE_PRO_PROBE = (time.time(), True)
        return True

    with _VOICE_PRO_LOCK:
        if _probe_voice_pro():
            _VOICE_PRO_PROBE = (time.time(), True)
            return True

        # Tiến trình spawn lần trước CÒN SỐNG (Flask + Camoufox khởi động lâu
        # hơn timeout) -> CHỜ nó, tuyệt đối không spawn thêm. Thiếu chốt này
        # thì mỗi lần gọi lại đẻ thêm một python app.py.
        alive = _VOICE_PRO_PROC is not None and _VOICE_PRO_PROC.poll() is None
        if not alive:
            if not (VOICE_PRO_DIR.exists() and (VOICE_PRO_DIR / "app.py").exists()):
                _VOICE_PRO_PROBE = (time.time(), False)
                return False
            try:
                import subprocess
                _VOICE_PRO_PROC = subprocess.Popen(
                    [sys.executable, str(VOICE_PRO_DIR / "app.py")],
                    cwd=str(VOICE_PRO_DIR),
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    # No creationflags - subprocess needs desktop session for Camoufox GUI
                )
            except Exception as e:
                log.warning("Không thể khởi động Voice Pro service: %s", e)
                _VOICE_PRO_PROBE = (time.time(), False)
                return False

        start_t = time.time()
        while time.time() - start_t < timeout:
            time.sleep(0.3)
            if _probe_voice_pro():
                _VOICE_PRO_PROBE = (time.time(), True)
                return True
            if _VOICE_PRO_PROC is not None and _VOICE_PRO_PROC.poll() is not None:
                break       # tiến trình chết ngay -> khỏi chờ hết timeout

    _VOICE_PRO_PROBE = (time.time(), False)
    return False


def synth_voice_pro(provider: str, text: str, voice_id: str, out_mp3: str, **kw) -> bool:
    """Tạo giọng qua engine No-API Voice Pro (D:\\2026\\VOICE)."""
    # 1. Gọi qua server Voice Pro
    if _ensure_voice_pro_service():
        payload = {
            "text": text,
            "provider": provider,
            "voice_id": voice_id,
            "model_id": kw.get("model", ""),
            "language": kw.get("language", "vi"),
            "api_key": kw.get("api_key", ""),
            "voice_settings": {
                "speed": kw.get("speed", 1.0),
                "stability": kw.get("stability", 0.75),
                "similarity_boost": kw.get("similarity_boost", 0.80),
                "style": kw.get("style", 0.30),
                "vol": kw.get("vol", 1.0),
                "pitch": kw.get("pitch", 0),
            }
        }
        try:
            # First request may wait for the persistent captcha page and one
            # transparent token retry. Do not abort the outer dubbing job early.
            r = requests.post(f"{VOICE_PRO_URL}/api/tts", json=payload, timeout=180)
            if r.status_code == 200 and len(r.content) > 100:
                with open(out_mp3, "wb") as f:
                    f.write(r.content)
                return True
            else:
                try:
                    err_json = r.json()
                    err_msg = err_json.get("error") or r.text
                except Exception:
                    err_msg = r.text
                raise RuntimeError(f"Voice Pro ({provider}): {err_msg}")
        except requests.RequestException as e:
            raise RuntimeError(f"Không thể kết nối Voice Pro ({VOICE_PRO_URL}): {e}")
    else:
        raise RuntimeError("Không thể khởi động dịch vụ Voice Pro tại D:\\2026\\VOICE. Vui lòng kiểm tra lại thư mục.")



# Giọng ElevenLabs tuyển chọn
ELEVENLABS_LABELS = {
    "21m00Tcm4TlvDq8ikWAM": "👩 Rachel (Nữ - Truyền cảm, tự nhiên)",
    "pNInz6obpgDQGcFmaJgB": "👨 Adam (Nam - Trầm ấm, kể chuyện)",
    "ErXwobaYiN019PkySvjV": "👨 Antoni (Nam - Tự tin, mạnh mẽ)",
    "VR6AewLTigWG4xSOukaG": "👨 Arnold (Nam - Dứt khoát, rõ ràng)",
    "EXAVITQu4vr4xnSDxMaL": "👧 Bella (Nữ - Ngọt ngào, trẻ trung)",
    "AZnzlk1XvdvUeBnXmlld": "👩 Domi (Nữ - Nhẹ nhàng, tự nhiên)",
    "MF3mGyEYCl7XYWbV9V6O": "👧 Elli (Nữ - Năng động, tươi vui)",
    "LcfcDJNUP1GQjkzn1xUU": "👩 Emily (Nữ - Bình tĩnh, sâu lắng)",
    "g5CIjZEefAph4nQFvHAz": "👨 Ethan (Nam - Cuốn hút, thì thầm)",
    "TxGEqnHWrfWFTfGW9XjX": "👨 Josh (Nam - Sâu lắng, ấm áp)",
    "yoZ06aMxZJJ28mfd3POQ": "👨 Sam (Nam - Năng động, thuyết minh)",
    "onwK4e9ZLuTAKqWW03F9": "👨 Daniel (Nam - Thời sự, phát thanh)",
    "ZQe5CZNOzWyzPSCn5a3c": "👨 James (Nam - Điện ảnh, sang trọng)",
    "flq6f7yk4E4fJM5XTYTV": "👩 Serena (Nữ - Dịu dàng, quyến rũ)",
}

def list_elevenlabs_voices(api_key: str = "") -> list[str]:
    """Danh sách giọng ElevenLabs (mặc định + nạp thêm từ API nếu có key)."""
    base_ids = list(ELEVENLABS_LABELS.keys())
    if api_key:
        try:
            r = requests.get("https://api.elevenlabs.io/v1/voices",
                             headers={"xi-api-key": api_key}, timeout=8)
            if r.status_code == 200:
                data = r.json()
                for v in data.get("voices", []):
                    vid = v.get("voice_id")
                    vname = v.get("name", vid)
                    if vid and vid not in base_ids:
                        base_ids.append(vid)
                        ELEVENLABS_LABELS[vid] = f"🎙️ {vname} (Custom)"
        except Exception:
            pass
    return base_ids


class ElevenLabsTTS(TTSProvider):
    """Giọng ElevenLabs chất lượng cao. Hỗ trợ cả No-API (từ D:\\2026\\VOICE) và API Key."""
    name = "elevenlabs"

    def synth(self, text: str, out_mp3: str, *,
              voice_id: str = "21m00Tcm4TlvDq8ikWAM",
              voice: str = "",
              model: str = "eleven_multilingual_v2",
              speed: float = 1.0,
              stability: float = 0.75,
              similarity_boost: float = 0.80,
              api_key: str | None = None, **kw) -> str:
        vid = voice or voice_id or "21m00Tcm4TlvDq8ikWAM"
        key = api_key or os.environ.get("ELEVENLABS_API_KEY")

        # 1. Nếu có API key -> Gọi trực tiếp endpoint chính thức
        if key:
            url = f"https://api.elevenlabs.io/v1/text-to-speech/{vid}"
            v_settings = {
                "stability": stability,
                "similarity_boost": similarity_boost,
            }
            if speed != 1.0:
                v_settings["speed"] = max(0.7, min(1.3, float(speed)))

            r = requests.post(url, headers={
                "xi-api-key": key, "Content-Type": "application/json",
            }, json={
                "text": text, "model_id": model,
                "voice_settings": v_settings,
            }, timeout=120)
            if r.status_code == 200 and len(r.content) > 100:
                with open(out_mp3, "wb") as f:
                    f.write(r.content)
                return out_mp3
            else:
                try:
                    err = r.json()
                    msg = err.get("detail", {}).get("message", str(err))
                except Exception:
                    msg = r.text[:200]
                raise RuntimeError(f"ElevenLabs API lỗi ({r.status_code}): {msg}")

        # 2. Không có API key -> Dùng No-API engine từ D:\2026\VOICE
        noapi_model = "eleven_v3" if model in ("eleven_multilingual_v2", "") else model
        # synth_voice_pro: xong -> True, hỏng -> raise kèm lỗi thật của engine
        synth_voice_pro("elevenlabs", text, vid, out_mp3, model=noapi_model, speed=speed,
                        stability=stability, similarity_boost=similarity_boost, **kw)
        return out_mp3


# Giọng MiniMax tuyển chọn (hỗ trợ đọc tiếng Việt cực kỳ tự nhiên & biểu cảm)
MINIMAX_LABELS = {
    "male-qn-qingse": "👦 Nam thanh niên (tự nhiên, truyền cảm)",
    "male-qn-jingying": "👔 Nam tinh anh / MC chuyên nghiệp",
    "male-qn-badao": "👑 Nam tổng tài / mạnh mẽ",
    "male-qn-daxuesheng": "🎓 Nam sinh viên / ấm áp",
    "presenter_male": "🎙️ Nam phát thanh viên thời sự",
    "audiobook_male_1": "📖 Nam đọc truyện 1 (trầm ấm, lôi cuốn)",
    "audiobook_male_2": "📖 Nam đọc truyện 2 (kịch tính, rõ ràng)",
    "female-shaonv": "👧 Nữ thiếu nữ (trong trẻo, ngọt ngào)",
    "female-yujie": "💃 Nữ ngự tỷ (trưởng thành, quyến rũ)",
    "female-chengshu": "👩 Nữ chín chắn / sâu sắc",
    "female-tianmei": "🍬 Nữ ngọt ngào / đáng yêu",
    "presenter_female": "🎙️ Nữ phát thanh viên",
    "audiobook_female_1": "📖 Nữ đọc truyện 1 (diễn cảm, mượt mà)",
    "audiobook_female_2": "📖 Nữ đọc truyện 2 (nhẹ nhàng, thư thái)",
    "moss_audiobook_male_1": "📻 MOSS Nam đọc truyện",
    "moss_audiobook_female_1": "📻 MOSS Nữ đọc truyện",
}

def list_minimax_voices() -> list[str]:
    return list(MINIMAX_LABELS.keys())


class MinimaxTTS(TTSProvider):
    """MiniMax TTS (Hai-luo T2A): Giọng siêu tự nhiên. Hỗ trợ cả No-API (D:\\2026\\VOICE) và API Key."""
    name = "minimax"

    def synth(self, text: str, out_mp3: str, *,
              voice_id: str = "male-qn-qingse",
              voice: str = "",
              model: str = "speech-01-turbo",
              speed: float = 1.0,
              vol: float = 1.0,
              pitch: int = 0,
              api_key: str | None = None,
              group_id: str | None = None, **kw) -> str:
        vid = voice or voice_id or "male-qn-qingse"
        key = api_key or os.environ.get("MINIMAX_API_KEY")

        # 1. Nếu có API key -> Gọi trực tiếp endpoint chính thức
        if key:
            gid = group_id or os.environ.get("MINIMAX_GROUP_ID", "")
            url = "https://api.minimax.chat/v1/t2a_v2"
            if gid:
                url += f"?GroupId={gid}"
            payload = {
                "model": model or "speech-01-turbo",
                "text": text,
                "stream": False,
                "voice_setting": {
                    "voice_id": vid,
                    "speed": max(0.5, min(2.0, float(speed))),
                    "vol": max(0.1, min(2.0, float(vol))),
                    "pitch": max(-12, min(12, int(pitch))),
                },
                "audio_setting": {
                    "sample_rate": 32000,
                    "bitrate": 128000,
                    "format": "mp3",
                    "channel": 1
                }
            }
            headers = {
                "Authorization": f"Bearer {key}",
                "Content-Type": "application/json",
                "Accept": "application/json, text/plain, */*",
            }
            r = requests.post(url, json=payload, headers=headers, timeout=120)
            if r.status_code != 200:
                raise RuntimeError(
                    f"MiniMax API lỗi ({r.status_code}): {r.text[:200]}")
            try:
                resp_json = r.json()
            except ValueError:
                raise RuntimeError("MiniMax API trả về dữ liệu không hợp lệ.")
            base_resp = resp_json.get("base_resp") or {}
            if base_resp.get("status_code", 0) != 0:
                # key sai / hết số dư / thiếu group_id… PHẢI báo đúng lỗi này.
                # Trước đây rơi xuống nhánh No-API rồi báo nhầm "No-API lỗi".
                raise RuntimeError(
                    "MiniMax API lỗi: "
                    f"{base_resp.get('status_msg') or base_resp}")
            audio_hex = (resp_json.get("data") or {}).get("audio", "")
            if not audio_hex:
                raise RuntimeError("MiniMax API không trả về dữ liệu audio.")
            import base64
            try:
                audio_data = bytes.fromhex(audio_hex)
            except ValueError:
                audio_data = base64.b64decode(audio_hex)
            with open(out_mp3, "wb") as f:
                f.write(audio_data)
            return out_mp3

        # 2. Không có API key -> Dùng No-API engine từ D:\2026\VOICE
        synth_voice_pro("minimax", text, vid, out_mp3, model=model, speed=speed,
                        vol=vol, pitch=pitch, **kw)
        return out_mp3


_PROVIDERS = {
    "edge": EdgeTTS,
    "kokoro": KokoroTTS,
    "vixtts": ViXTTS,
    "openai": OpenAITTS,
    "elevenlabs": ElevenLabsTTS,
    "minimax": MinimaxTTS,
}


VIXTTS_LABELS = {           # nhãn hiển thị đẹp cho vài giọng mẫu quen thuộc
    "adam": "🎙️ Adam (clone — Anh/Việt)",
    "nam-truyen-cam": "Nam — truyền cảm",
    "nam-calm": "Nam — trầm tĩnh",
    "nam-cham": "Nam — chậm",
    "nam-nhanh": "Nam — nhanh",
    "nu-nhe-nhang": "Nữ — nhẹ nhàng",
    "nu-calm": "Nữ — trầm tĩnh",
    "nu-cham": "Nữ — chậm",
    "nu-luu-loat": "Nữ — lưu loát",
    "nu-nhan-nha": "Nữ — nhẩn nha",
}


def list_vixtts_refs() -> list[str]:
    """Danh sách tên giọng mẫu trong models/viXTTS/refs/. Adam lên đầu."""
    if not VIXTTS_REFS.exists():
        return []
    names = sorted({p.stem for p in VIXTTS_REFS.glob("*.*")
                    if p.suffix.lower() in (".wav", ".mp3", ".m4a", ".flac")})
    return sorted(names, key=lambda n: (n != "adam", n))  # adam đầu tiên


def get_provider(name: str) -> TTSProvider:
    if name not in _PROVIDERS:
        raise ValueError(f"TTS provider không hỗ trợ: {name}")
    return _PROVIDERS[name]()


# Engine LOCAL nặng có thể CRASH NATIVE (segfault) khi nạp model do xung đột
# ABI (vd viXTTS/XTTS gpt build) — try/except KHÔNG bắt được segfault, nó giết
# cả tiến trình. Nên phải test trong TIẾN TRÌNH CON trước khi chạy job hàng loạt.
RISKY_LOCAL_TTS = {"vixtts", "omnivoice", "openvoice"}


def probe_provider(provider: str, voice: str = "", *, timeout: int = 150) -> tuple[bool, str]:
    """Thử tổng hợp 1 câu ngắn bằng `provider` trong TIẾN TRÌNH CON (cô lập).
    Trả (ok, thông điệp). Bắt được cả crash native (segfault) mà try/except
    không bắt nổi — pattern 'probe engine trước job' của Revo (/system/test/tts)."""
    import os
    import subprocess
    import sys
    import tempfile
    import uuid

    root = str(_Path(__file__).resolve().parent.parent)
    # uuid thay cho PID: 2 probe song song CÙNG tiến trình không giẫm file nhau
    out = os.path.join(tempfile.gettempdir(), f"vs_probe_{uuid.uuid4().hex}.mp3")
    script = (
        "import sys; sys.path.insert(0, sys.argv[4]);"
        "from core import tts;"
        "prov=tts.get_provider(sys.argv[1]);"
        "kw={'voice': sys.argv[2]} if sys.argv[2] else {};"
        "prov.synth('Xin chao, kiem tra giong doc.', sys.argv[3], **kw)"
    )
    flags = 0x08000000 if os.name == "nt" else 0
    try:
        r = subprocess.run([sys.executable, "-c", script, provider, voice or "", out, root],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=timeout, creationflags=flags)
    except subprocess.TimeoutExpired:
        return False, "quá thời gian nạp model"
    except Exception as e:  # noqa: BLE001
        return False, f"không chạy được probe: {e}"
    if r.returncode != 0:
        # 3221225477 = 0xC0000005 (access violation, Windows) / -11 (SIGSEGV, *nix)
        crash = r.returncode in (3221225477, -11) or r.returncode < 0
        why = "crash native (segfault) khi nạp model" if crash else "lỗi khi tổng hợp"
        return False, f"{why} (mã {r.returncode})"
    if os.path.exists(out) and os.path.getsize(out) > 0:
        try:
            os.remove(out)
        except OSError:
            pass
        return True, "ok"
    try:                    # dọn file rỗng/dở (tên uuid không được tái dùng)
        if os.path.exists(out):
            os.remove(out)
    except OSError:
        pass
    return False, "không tạo được audio"
