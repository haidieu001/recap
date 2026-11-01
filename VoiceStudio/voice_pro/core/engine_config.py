"""
engine_config.py — Default configuration constants for ElevenLabs Voice Pro.
All endpoints, model IDs, headers, and voice-setting defaults live here.
"""

# ─── ElevenLabs API ──────────────────────────────────────────────
ELEVENLABS_API_BASE = "https://api.elevenlabs.io"
ELEVENLABS_ANON_ENDPOINT = "/v1/text-to-speech/{voice_id}/stream/with-timestamps/anonymous"
ELEVENLABS_SHARED_VOICES = "/v1/shared-voices"
ELEVENLABS_VOICES_V2 = "/v2/voices"

# ─── hCaptcha ────────────────────────────────────────────────────
HCAPTCHA_API = "https://api2.hcaptcha.com"
HCAPTCHA_HOST = "elevenlabs.io"
HCAPTCHA_SITEKEY = "a741ed11-59e7-4667-bff5-44a644c5e9b5"  # public sitekey
CAPTCHA_TIMEOUT = 60  # seconds

# ─── Defaults ────────────────────────────────────────────────────
DEFAULT_MODEL_ID = "eleven_v3"
DEFAULT_VOICE_ID = "21m00Tcm4TlvDq8ikWAM"  # Rachel
DEFAULT_LANGUAGE = "vi"
DEFAULT_SPEED = 1.0

VOICE_SETTINGS = {
    "stability": 0.75,
    "similarity_boost": 0.80,
    "style": 0.30,
    "use_speaker_boost": True,
    "speed": 1.0,
}

# ─── HTTP ────────────────────────────────────────────────────────
USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
]

ELEVENLABS_HEADERS = {
    "Accept": "audio/mpeg",
    "Accept-Language": "en-US,en;q=0.9",
    "Content-Type": "application/json",
    "Origin": "https://elevenlabs.io",
    "Referer": "https://elevenlabs.io/",
}

# ─── Workers ─────────────────────────────────────────────────────
DEFAULT_WORKER_COUNT = 3
MAX_WORKER_COUNT = 10
RETRY_MAX = 3
RETRY_ON_CAPTCHA_DEMOTE = True

# ─── Audio ───────────────────────────────────────────────────────
SUPPORTED_OUTPUT_FORMATS = ["mp3", "wav", "ogg", "flac"]
DEFAULT_OUTPUT_FORMAT = "mp3"
DEFAULT_OUTPUT_DIR = "./output"

# ─── Text processing ────────────────────────────────────────────
MAX_CHARS_PER_REQUEST = 5000
TEXT_SPLIT_MODES = ["paragraph", "sentence", "fixed"]
DEFAULT_SPLIT_MODE = "paragraph"

# ─── Minimax API ─────────────────────────────────────────────────
MINIMAX_DEFAULT_MODEL = "speech-01-turbo"
MINIMAX_DEFAULT_VOICE = "male-qn-qingse"
MINIMAX_VOICE_SETTINGS = {
    "speed": 1.0,
    "vol": 1.0,
    "pitch": 0,
}

# Danh sách giọng Minimax mặc định (phổ biến)
MINIMAX_POPULAR_VOICES = [
    {"voice_id": "male-qn-qingse", "name": "Nam Thanh Niên", "gender": "male", "language": "vi"},
    {"voice_id": "female-shaonv", "name": "Nữ Thiếu Nữ", "gender": "female", "language": "vi"},
    {"voice_id": "female-yujie", "name": "Nữ Trưởng Thành", "gender": "female", "language": "vi"},
    {"voice_id": "male-播音", "name": "Nam Phát Thanh", "gender": "male", "language": "vi"},
]
