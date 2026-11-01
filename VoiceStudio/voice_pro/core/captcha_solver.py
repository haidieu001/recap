"""
captcha_solver.py — ElevenLabs session manager với login + lưu profile.

Flow:
1. Lần đầu: Mở Camoufox → trang sign-in → user đăng nhập thủ công.
2. Sau login: Trích xuất xi-api-key từ /v1/user API + lưu vào profile.
3. Lần sau: Restore Firefox profile → dùng API key đã lưu, không cần login lại.
4. Fallback: Nếu session hết hạn → mở lại trình duyệt để login lại.
"""

import asyncio
import json
import os
import time
import logging
import threading
import shutil
from pathlib import Path
from typing import Optional, Callable

log = logging.getLogger(__name__)

# ─── Đường dẫn lưu trữ ────────────────────────────────────────────────────────
_BASE_DIR = Path(os.environ.get("APPDATA", Path.home())) / "ElevenLabsVoicePro"
_PROFILE_DIR = _BASE_DIR / "firefox_profile"   # Firefox profile dùng lại
_SESSION_FILE = _BASE_DIR / "session.json"      # API key + metadata
_LOGIN_STATE_FILE = _BASE_DIR / "browser_session.json"
_AUTH_FILE = _BASE_DIR / "browser_auth.json"
_TOKEN_FILE = _BASE_DIR / "captcha_token.json"
_STOP_FILE = _BASE_DIR / "captcha_stop"
_BASE_DIR.mkdir(parents=True, exist_ok=True)

# ─── Session cache (trong process) ────────────────────────────────────────────
_session_cache: dict = {"api_key": None, "loaded_at": 0.0}
_lock = threading.Lock()

# Captcha token cache (fallback cho anonymous TTS nếu cần)
_token_cache: dict = {"token": None, "expires_at": 0.0}
TOKEN_LIFETIME = 110

SITEKEY = "8e58fe8c-1a48-4f94-88ae-8e90b586a192"
CAPTCHA_HTML = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>ElevenLabs hCaptcha</title>
<style>
body{background:#0f172a;color:#f8fafc;font-family:system-ui;display:flex;flex-direction:column;
align-items:center;justify-content:center;height:100vh;margin:0;text-align:center}
h2{color:#38bdf8;margin-bottom:8px}p{color:#94a3b8;font-size:14px}
#status{margin-top:16px;font-size:16px;font-weight:600}.success{color:#4ade80}
.waiting{color:#facc15}.error{color:#f87171}
</style></head><body>
<h2>ElevenLabs Voice Pro</h2>
<p>Đang lấy hCaptcha token trong Camoufox…</p>
<div id="cap"></div><div id="status" class="waiting">Đang tải hCaptcha…</div>
<script>
window.__hcapResult=null;
function __ok(t){window.__hcapResult={ok:true,token:t};const e=document.getElementById('status');e.className='success';e.textContent='Đã lấy token.'}
function __err(e){window.__hcapResult={ok:false,error:'error:'+String(e)};const s=document.getElementById('status');s.className='error';s.textContent='Lỗi: '+String(e)}
function __exp(){window.__hcapResult={ok:false,error:'expired'};setTimeout(()=>location.reload(),2000)}
function __hcapReady(){
  try{
    const id=hcaptcha.render('cap',{sitekey:'__SITEKEY__',size:'invisible',callback:__ok,
      'error-callback':__err,'expired-callback':__exp});
    const p=hcaptcha.execute(id,{async:true});
    document.getElementById('status').textContent='Đang chờ xác minh…';
    if(p&&p.then)p.then(r=>{if(r&&r.response)__ok(r.response)}).catch(__err);
  }catch(e){__err(e)}
}
</script>
<script src="https://hcaptcha.com/1/api.js?onload=__hcapReady&render=explicit&recaptchacompat=off" async defer></script>
</body></html>""".replace("__SITEKEY__", SITEKEY)


def _load_session() -> Optional[str]:
    """Nạp API key từ file session đã lưu."""
    try:
        if _SESSION_FILE.exists():
            data = json.loads(_SESSION_FILE.read_text(encoding="utf-8"))
            key = data.get("api_key", "")
            if key and len(key) > 10:
                log.info("Loaded saved session: api_key=***%s", key[-4:])
                return key
    except Exception as e:
        log.warning("Cannot load session: %s", e)
    return None


def _save_session(api_key: str, extra: dict = None):
    """Lưu API key + metadata ra file."""
    data = {
        "api_key": api_key,
        "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        **(extra or {}),
    }
    _SESSION_FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    log.info("Session saved to %s", _SESSION_FILE)


def clear_saved_session():
    """Xoá session đã lưu (để login lại)."""
    if _SESSION_FILE.exists():
        _SESSION_FILE.unlink()
    if _PROFILE_DIR.exists():
        shutil.rmtree(_PROFILE_DIR, ignore_errors=True)
    for path in (_LOGIN_STATE_FILE, _AUTH_FILE, _TOKEN_FILE, _STOP_FILE):
        try:
            path.unlink(missing_ok=True)
        except Exception:
            pass
    with _lock:
        _session_cache["api_key"] = None
        _session_cache["loaded_at"] = 0.0
        _token_cache["token"] = None
        _token_cache["expires_at"] = 0.0
    log.info("Saved session cleared.")


def clear_saved_api_key():
    """Xoa key khong hop le nhung giu lai Camoufox profile/cookies da dang nhap."""
    try:
        _SESSION_FILE.unlink(missing_ok=True)
    except Exception:
        pass
    with _lock:
        _session_cache["api_key"] = None
        _session_cache["loaded_at"] = 0.0
    log.info("Saved API key cleared; persistent browser session was preserved.")


def _has_verified_login_state() -> bool:
    """Only trust markers created after an authenticated /v1/user check."""
    try:
        if not _LOGIN_STATE_FILE.exists():
            return False
        data = json.loads(_LOGIN_STATE_FILE.read_text(encoding="utf-8"))
        return data.get("logged_in") is True and data.get("verified") is True
    except Exception:
        return False


def _load_browser_auth(min_valid_seconds: float = 30.0) -> Optional[str]:
    """Load a still-valid signed-in ElevenLabs web bearer token."""
    try:
        if not _AUTH_FILE.exists():
            return None
        data = json.loads(_AUTH_FILE.read_text(encoding="utf-8"))
        token = str(data.get("access_token") or "").strip()
        expires_at = float(data.get("expires_at") or 0)
        if len(token) >= 100 and expires_at > time.time() + min_valid_seconds:
            return token
    except Exception:
        pass
    return None


class CaptchaSolver:
    """
    Quản lý ElevenLabs login session qua Camoufox.
    
    - Lần đầu: mở trình duyệt → user đăng nhập → lưu API key + Firefox profile.
    - Lần sau: restore profile → dùng API key đã lưu, không cần login lại.
    - Cung cấp get_api_key() để tts_engine dùng thay cho anonymous endpoint.
    """

    def __init__(self, on_status: Optional[Callable] = None):
        self._running = False
        self._browser = None
        self._page = None
        self._on_status = on_status or (lambda s: None)
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._thread: Optional[threading.Thread] = None
        self._proc = None
        self._run_id = 0
        self._proxy_url: Optional[str] = None
        self._headless = False
        self._needs_login = False
        self._last_status = "idle"
        self._last_error: Optional[str] = None
        # Only one caller may acquire a one-use hCaptcha token at a time.  This
        # also prevents concurrent TTS jobs from spawning several Camoufox
        # windows for the same persisted ElevenLabs profile.
        self._acquire_lock = threading.Lock()

        # Nạp session đã lưu
        saved = _load_session()
        if saved:
            with _lock:
                _session_cache["api_key"] = saved
                _session_cache["loaded_at"] = time.time()

    # ─── Public API ───────────────────────────────────────────────────────────
    def set_proxy(self, proxy_url: str):
        self._proxy_url = proxy_url

    def get_api_key(self) -> Optional[str]:
        """Trả về API key hiện tại (từ session đã lưu hoặc vừa đăng nhập)."""
        with _lock:
            return _session_cache.get("api_key")

    def get_auth_token(self) -> Optional[str]:
        """Return the reusable bearer token of the saved ElevenLabs login."""
        return _load_browser_auth()

    def refresh_auth(self):
        """Discard a rejected bearer token and reload the persistent session."""
        try:
            _AUTH_FILE.unlink(missing_ok=True)
        except Exception:
            pass
        self.stop()
        self.start()

    def acquire_auth_token(self, timeout: float = 70.0) -> Optional[str]:
        """Wait for Camoufox to restore/refresh the saved signed-in session."""
        token = self.get_auth_token()
        if token:
            return token
        if not _has_verified_login_state():
            return None

        if not self._running:
            previous_headless = self._headless
            self._headless = True
            try:
                self.start()
            finally:
                self._headless = previous_headless

        deadline = time.time() + max(1.0, timeout)
        while time.time() < deadline:
            token = self.get_auth_token()
            if token:
                return token
            if self._needs_login or self._last_error:
                return None
            time.sleep(0.5)
        return self.get_auth_token()

    # Backward compat: captcha token (fallback)
    @property
    def has_valid_token(self) -> bool:
        k = self.get_api_key()
        if k or self.get_auth_token():
            return True
        with _lock:
            return bool(_token_cache["token"]) and time.time() < _token_cache["expires_at"]

    def get_token(self) -> Optional[str]:
        with _lock:
            if _token_cache["token"] and time.time() < _token_cache["expires_at"]:
                return _token_cache["token"]
        return None

    def consume_token(self) -> Optional[str]:
        """Reserve the current one-use token for a TTS request.

        TOKEN_FILE intentionally remains until release_token(): the persistent
        captcha page must not mint a replacement while ElevenLabs is still
        verifying the reserved token.
        """
        with _lock:
            token = None
            if _token_cache["token"] and time.time() < _token_cache["expires_at"]:
                token = _token_cache["token"]
            _token_cache["token"] = None
            _token_cache["expires_at"] = 0.0
        return token

    def release_token(self):
        """Mark the reserved token finished so the warm page can prefetch next."""
        try:
            _TOKEN_FILE.unlink(missing_ok=True)
        except Exception:
            pass

    def acquire_token(self, timeout: float = 70.0) -> Optional[str]:
        """Return a fresh token, reusing the saved Camoufox login when possible.

        hCaptcha tokens are short-lived and one-use, so they are intentionally
        not restored after an app restart.  The durable Firefox profile is
        restored instead and used headlessly to obtain a new token.
        """
        with self._acquire_lock:
            token = self.consume_token()
            if token:
                return token

            if not _has_verified_login_state():
                return None

            deadline = time.time() + max(1.0, timeout)
            while time.time() < deadline:
                token = self.consume_token()
                if token:
                    return token

                if not self._running:
                    # A saved login needs no user interaction. Capture the mode
                    # for this run only; manual starts remain visible later.
                    previous_headless = self._headless
                    self._headless = True
                    try:
                        self.start()
                    finally:
                        self._headless = previous_headless

                if self._needs_login or self._last_error:
                    return None
                time.sleep(0.5)

            return self.consume_token()

    def set_manual_token(self, token: str):
        with _lock:
            _token_cache["token"] = token
            _token_cache["expires_at"] = time.time() + TOKEN_LIFETIME
        log.info("Manual captcha token set (len=%d)", len(token))
        self._on_status("manual_token_set")

    def _set_api_key(self, api_key: str, user_info: dict = None):
        with _lock:
            _session_cache["api_key"] = api_key
            _session_cache["loaded_at"] = time.time()
        _save_session(api_key, user_info)
        log.info("✓ ElevenLabs API key saved! ***%s", api_key[-4:])
        self._on_status("api_key_saved")
        self._needs_login = False

    # ─── Async helpers ────────────────────────────────────────────────────────
    async def _extract_api_key(self, page) -> Optional[str]:
        """Trích xuất xi-api-key từ trang ElevenLabs đã đăng nhập."""
        # Phương pháp 1: localStorage
        try:
            keys_in_ls = await page.evaluate("Object.keys(localStorage)")
            log.info("localStorage keys: %s", keys_in_ls)
            for key_name in ["xi-api-key", "xi_api_key", "apiKey", "api_key"]:
                val = await page.evaluate(f"localStorage.getItem('{key_name}')")
                if val and len(str(val)) > 10:
                    log.info("Found API key in localStorage[%s]", key_name)
                    return str(val).strip()
        except Exception as e:
            log.debug("localStorage check error: %s", e)

        # Phương pháp 2: Gọi /v1/user API với session cookies hiện tại
        try:
            result = await page.evaluate("""
                async () => {
                    try {
                        const r = await fetch('https://api.elevenlabs.io/v1/user', {
                            headers: {'Content-Type': 'application/json'},
                            credentials: 'include'
                        });
                        if (r.ok) {
                            const d = await r.json();
                            return d;
                        }
                        return {error: r.status};
                    } catch(e) { return {error: String(e)}; }
                }
            """)
            log.info("/v1/user result: %s", str(result)[:200])
            if isinstance(result, dict) and result.get("xi_api_key"):
                return str(result["xi_api_key"]).strip()
            if isinstance(result, dict) and result.get("subscription"):
                # Logged in but no xi_api_key in response - try profile page
                pass
        except Exception as e:
            log.debug("/v1/user error: %s", e)

        # Phương pháp 3: Vào trang Profile để lấy API key
        try:
            current_url = page.url
            await page.goto("https://elevenlabs.io/app/account/profile",
                            wait_until="domcontentloaded", timeout=15000)
            await asyncio.sleep(2)

            # Tìm trong localStorage sau khi vào profile
            for key_name in ["xi-api-key", "xi_api_key", "apiKey"]:
                val = await page.evaluate(f"localStorage.getItem('{key_name}')")
                if val and len(str(val)) > 10:
                    return str(val).strip()

            # Tìm text input chứa API key trên trang profile
            result = await page.evaluate("""
                () => {
                    const inputs = [...document.querySelectorAll('input[type=text], input[type=password], input')];
                    for (const inp of inputs) {
                        if (inp.value && inp.value.length > 20 && /^[a-zA-Z0-9_-]+$/.test(inp.value)) {
                            const label = inp.closest('[class]')?.textContent?.toLowerCase() || '';
                            if (label.includes('api') || label.includes('key')) {
                                return inp.value;
                            }
                        }
                    }
                    // Also try text content that looks like API key
                    const allText = document.body.innerText;
                    const match = allText.match(/sk_[a-zA-Z0-9]{20,}/);
                    return match ? match[0] : null;
                }
            """)
            if result and len(str(result)) > 10:
                log.info("Found API key on profile page")
                return str(result).strip()

            # Navigate back
            await page.goto(current_url, wait_until="domcontentloaded", timeout=15000)
        except Exception as e:
            log.debug("Profile page check error: %s", e)

        return None

    async def _is_logged_in(self, page) -> bool:
        """Kiểm tra xem user đã đăng nhập chưa."""
        try:
            url = page.url
            # Đã đăng nhập nếu URL chứa /app/ nhưng không phải sign-in/sign-up
            if "elevenlabs.io/app/" in url and not any(x in url for x in ["sign-in", "sign-up", "login"]):
                return True
            # Kiểm tra localStorage hoặc API
            result = await page.evaluate("""
                async () => {
                    // Quick check: nếu có user key trong localStorage thì đã login
                    for (const k of Object.keys(localStorage)) {
                        if (k.includes('user') || k.includes('auth') || k.includes('token') || k.includes('api')) {
                            const v = localStorage.getItem(k);
                            if (v && v.length > 10) return true;
                        }
                    }
                    // Check via API (nhanh)
                    try {
                        const r = await fetch('https://api.elevenlabs.io/v1/user', {credentials:'include'});
                        return r.ok;
                    } catch { return false; }
                }
            """)
            return bool(result)
        except Exception:
            return False

    # ─── Core async flow ──────────────────────────────────────────────────────
    async def _solve_async(self):
        """Mở Camoufox (visible), điều hướng đến ElevenLabs TTS page.
        User nhập text, bấm Generate, giải hCaptcha. Token được capture tự động."""
        try:
            from camoufox.async_api import AsyncNewBrowser
            from playwright.async_api import async_playwright
        except ImportError:
            log.error("camoufox not installed.")
            self._on_status("camoufox_missing")
            return

        pw = None
        browser = None
        try:
            pw = await async_playwright().start()

            kwargs = {
                "headless": self._headless,  # False = hiện cửa sổ để user giải captcha
                "window": (1024, 700),
            }
            if self._proxy_url:
                kwargs["proxy"] = {"server": self._proxy_url}

            log.info("Starting Camoufox (headless=%s) for ElevenLabs hCaptcha...", self._headless)
            self._on_status("starting_browser")
            browser = await AsyncNewBrowser(pw, **kwargs)
            self._browser = browser
            page = await browser.new_page(viewport={"width": 1024, "height": 700})
            self._page = page

            captured_token = []

            # Intercept token từ TTS anonymous request (user bấm Generate sau khi giải captcha)
            async def on_request(req):
                if captured_token:
                    return
                url = req.url
                if "text-to-speech" in url and "anonymous" in url:
                    try:
                        body = req.post_data
                        if body:
                            data = json.loads(body)
                            tok = data.get("hcaptcha_token", "")
                            if tok and len(tok) > 20:
                                log.info("Token từ TTS request intercept! len=%d", len(tok))
                                captured_token.append(tok)
                    except Exception:
                        pass

            # Intercept token từ hCaptcha network (khi user pass challenge)
            async def on_response(resp):
                if captured_token:
                    return
                url = resp.url
                if "hcaptcha.com/checkcaptcha" in url:
                    try:
                        text = await resp.text()
                        data = json.loads(text)
                        uuid = data.get("generated_pass_UUID", "")
                        if uuid and len(uuid) > 20:
                            log.info("Token từ hCaptcha network! len=%d", len(uuid))
                            captured_token.append(uuid)
                    except Exception:
                        pass

            page.on("request", on_request)
            page.on("response", on_response)

            # Điều hướng đến trang TTS
            log.info("Điều hướng đến elevenlabs.io/text-to-speech...")
            self._on_status("navigating")
            try:
                await page.goto("https://elevenlabs.io/text-to-speech",
                                wait_until="domcontentloaded", timeout=30000)
            except Exception as e:
                log.warning("Navigation warning: %s", e)

            self._on_status("needs_login")
            log.info("Camoufox đã mở. User hãy: nhập text → bấm Generate → giải hCaptcha.")

            # Chờ user tương tác và token được capture (tối đa 10 phút)
            deadline = time.time() + 600
            while self._running and time.time() < deadline:
                if captured_token:
                    break

                # Thử lấy token từ hcaptcha widget nếu đã render
                try:
                    result = await page.evaluate("""
                        () => {
                            try {
                                // Kiểm tra h-captcha-response input (sau khi user giải xong)
                                const inp = document.querySelector('[name="h-captcha-response"], textarea[name="h-captcha-response"]');
                                if (inp && inp.value && inp.value.length > 20) return inp.value;
                                // Kiểm tra nếu hcaptcha widget đã render và có token
                                const iframes = [...document.querySelectorAll('iframe[src*="hcaptcha"]')];
                                return iframes.length > 0 ? 'iframe_found' : null;
                            } catch(e) { return null; }
                        }
                    """)
                    if result and result != "iframe_found" and len(str(result)) > 20:
                        log.info("Token từ h-captcha-response input! len=%d", len(result))
                        captured_token.append(result)
                        break
                except Exception:
                    pass

                await asyncio.sleep(1)

            if captured_token:
                token = captured_token[0]
                with _lock:
                    _token_cache["token"] = token
                    _token_cache["expires_at"] = time.time() + TOKEN_LIFETIME
                log.info("hCaptcha token captured! (expires in %ds)", TOKEN_LIFETIME)
                self._on_status("token_ready")
                # Đóng browser sau khi có token
                await asyncio.sleep(2)
            else:
                log.warning("Không lấy được token sau %ds", int(time.time() - (deadline - 600)))
                self._on_status("token_failed")

        except Exception as e:
            log.error("Captcha solver error: %s", e, exc_info=True)
            self._on_status(f"error:{e}")
        finally:
            if browser:
                try:
                    await browser.close()
                except Exception:
                    pass
            if pw:
                try:
                    await pw.stop()
                except Exception:
                    pass
            self._running = False
            log.info("Camoufox captcha solver done.")


    def start(self, force: bool = False):
        """Spawn camoufox_captcha.py via subprocess - runs in separate process with desktop access."""
        if self._running and not force:
            log.info("Captcha solver already running.")
            return

        if force and self._running:
            self.stop()

        try:
            _STOP_FILE.unlink(missing_ok=True)
        except Exception:
            pass

        self._running = True
        self._run_id += 1
        run_id = self._run_id
        self._needs_login = False
        self._last_status = "starting_browser"
        self._last_error = None
        self._on_status("starting_browser")
        run_headless = self._headless

        def _monitor():
            import subprocess
            import sys
            import time

            # Script chay doc lap co desktop access
            script = Path(__file__).parent.parent / "camoufox_captcha.py"
            if not script.exists():
                log.error("camoufox_captcha.py not found at %s", script)
                self._running = False
                self._on_status("error:script_missing")
                return

            if run_id != self._run_id or not self._running or _STOP_FILE.exists():
                return

            log.info("Spawning camoufox_captcha.py as subprocess...")
            # CREATE_NEW_PROCESS_GROUP cho phep process con co desktop session rieng
            flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            command = [sys.executable, str(script)]
            if run_headless:
                command.append("--headless")
            if self._proxy_url:
                command.extend(["--proxy", self._proxy_url])
            proc = subprocess.Popen(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                creationflags=flags,
                cwd=str(script.parent),
            )
            if run_id != self._run_id:
                try:
                    proc.terminate()
                except Exception:
                    pass
                return
            self._proc = proc
            log.info("Subprocess PID: %d", proc.pid)

            while proc.poll() is None:
                try:
                    line = proc.stdout.readline()
                    if not line:
                        time.sleep(0.1)
                        continue
                    text = line.decode("utf-8", errors="replace").strip()
                    if not text:
                        continue
                    try:
                        data = json.loads(text)
                        if run_id != self._run_id:
                            break
                        status = data.get("status", "")
                        log.info("Captcha subprocess: %s", status)
                        self._last_status = status or self._last_status
                        if status in ("needs_login", "session_expired"):
                            self._needs_login = True
                        elif status in ("session_saved", "checking_key", "api_key_saved", "auth_ready", "token_ready"):
                            self._needs_login = False
                        elif status == "error":
                            self._last_error = str(data.get("msg") or "unknown_error")
                        self._on_status(status)
                        if status == "token_ready":
                            # Load token from file (backward compat)
                            if _TOKEN_FILE.exists():
                                td = json.loads(_TOKEN_FILE.read_text(encoding="utf-8"))
                                token = td.get("token", "")
                                expires = td.get("expires_at", 0)
                                if token and len(token) > 20:
                                    with _lock:
                                        _token_cache["token"] = token
                                        _token_cache["expires_at"] = expires
                                    log.info("Token loaded from file! expires_in=%.0fs", max(0, expires - time.time()))
                        elif status == "api_key_saved":
                            # Load API key from session.json
                            session_file = Path(os.environ.get("APPDATA", Path.home())) / "ElevenLabsVoicePro" / "session.json"
                            if session_file.exists():
                                try:
                                    sd = json.loads(session_file.read_text(encoding="utf-8"))
                                    api_key = sd.get("api_key", "")
                                    if api_key and len(api_key) > 10:
                                        with _lock:
                                            _session_cache["api_key"] = api_key
                                            _session_cache["loaded_at"] = time.time()
                                        self._needs_login = False
                                        log.info("API key loaded from session file! ***%s", api_key[-4:])
                                except Exception as ex:
                                    log.warning("Cannot load session.json: %s", ex)
                        elif status in ("done", "error", "timeout", "session_expired"):
                            self._running = False
                    except (json.JSONDecodeError, Exception):
                        pass
                except Exception:
                    break

            if run_id == self._run_id:
                self._running = False
                if self._proc is proc:
                    self._proc = None
            log.info("Captcha subprocess finished.")

        self._thread = threading.Thread(target=_monitor, daemon=True, name="captcha-monitor")
        self._thread.start()
        log.info("Captcha monitor started.")

    def stop(self):
        self._run_id += 1
        proc = self._proc
        try:
            _STOP_FILE.write_text("stop", encoding="utf-8")
        except Exception:
            pass

        if proc and proc.poll() is None:
            try:
                proc.wait(timeout=5)
            except Exception:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass

        self._running = False
        self._needs_login = False
        self._last_status = "stopped"
        if self._thread and self._thread.is_alive():
            try:
                self._thread.join(timeout=2)
            except Exception:
                pass
        self._proc = None
        try:
            _STOP_FILE.unlink(missing_ok=True)
        except Exception:
            pass

    def refresh(self):
        """Soft-refresh captcha without closing the persistent Camoufox page."""
        clear_saved_api_key()
        with _lock:
            _token_cache["token"] = None
            _token_cache["expires_at"] = 0.0
        try:
            _TOKEN_FILE.unlink(missing_ok=True)
        except Exception:
            pass

        proc_running = self._proc is not None and self._proc.poll() is None
        if not (self._running and proc_running):
            self.start(force=True)
        self._last_status = "refreshing"
        self._on_status("refreshing")

    def get_status(self) -> dict:
        with _lock:
            api_key = _session_cache.get("api_key")
            tok = _token_cache.get("token")
            tok_exp = _token_cache.get("expires_at", 0.0)
        tok_remaining = max(0, tok_exp - time.time()) if tok else 0
        auth_token = _load_browser_auth()
        auth_remaining = 0
        if auth_token:
            try:
                auth_data = json.loads(_AUTH_FILE.read_text(encoding="utf-8"))
                auth_remaining = max(0, float(auth_data.get("expires_at") or 0) - time.time())
            except Exception:
                auth_remaining = 0
        # While the monitor thread is still assigning Popen, start() is already active.
        proc_running = self._proc is None or self._proc.poll() is None
        return {
            "running": self._running and proc_running,
            "has_token": bool(api_key) or bool(auth_token) or (bool(tok) and tok_remaining > 0),
            "has_api_key": bool(api_key),
            "has_auth_token": bool(auth_token),
            "has_saved_login": _has_verified_login_state(),
            "needs_login": self._needs_login and not api_key,
            "expires_in": 9999 if api_key else round(auth_remaining if auth_token else tok_remaining),
            "token_preview": ("***" + api_key[-4:]) if api_key else ("signed-in session" if auth_token else (tok[:20] + "..." if tok else None)),
            "has_proxy": bool(self._proxy_url),
            "status": self._last_status,
            "last_error": self._last_error,
        }
