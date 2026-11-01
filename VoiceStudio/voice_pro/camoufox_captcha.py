"""
camoufox_captcha.py - Login ElevenLabs va luu session.

Flow:
1. Kiem tra session da luu - neu co API key hop le thi dung luon.
2. Mo Camoufox -> trang sign-in ElevenLabs.
3. Cho user dang nhap (thu cong).
4. Sau login: trich xuat xi-api-key tu /v1/user API.
5. Luu api_key + firefox profile de lan sau khong can login lai.
Trang thai tra ve qua stdout JSON.
"""
import argparse
import asyncio
import json
import os
import sys
import time
from pathlib import Path

BASE_DIR = Path(os.environ.get("APPDATA", Path.home())) / "ElevenLabsVoicePro"
BASE_DIR.mkdir(parents=True, exist_ok=True)
SESSION_FILE = BASE_DIR / "session.json"
PROFILE_DIR  = BASE_DIR / "firefox_profile"
STATUS_FILE  = BASE_DIR / "captcha_status.json"
LOGIN_STATE_FILE = BASE_DIR / "browser_session.json"
AUTH_FILE = BASE_DIR / "browser_auth.json"
STOP_FILE = BASE_DIR / "captcha_stop"

# Backward compat: token file (cho fallback anonymous TTS)
TOKEN_FILE = BASE_DIR / "captcha_token.json"
TOKEN_LIFETIME = 110
APP_TTS_URL = "https://elevenlabs.io/app/speech-synthesis/text-to-speech"
TOKEN_AUTO_WAIT = 8
TOKEN_BAIT_WAIT = 20
BAIT_TEXT = "Xin chào."
# Live testing confirmed that the authenticated ElevenLabs workspace and a bait
# Generate request do not expose the anonymous hCaptcha token used by our API.
# Keep the exact workspace login check, then use the proven VOICE1 captcha page.
PROBE_WEB_TOKEN = False


def write_status(status, **extra):
    obj = {"status": status, "ts": time.time()}
    obj.update(extra)
    line = json.dumps(obj, ensure_ascii=False)
    try:
        STATUS_FILE.write_text(line, encoding="utf-8")
    except Exception:
        pass
    print(line, flush=True)


def save_session(api_key: str, extra: dict = None):
    data = {
        "api_key": api_key,
        "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        **(extra or {}),
    }
    SESSION_FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    write_status("api_key_saved", preview="***" + api_key[-4:])


def save_login_state(url: str = ""):
    """Record a login only after /v1/user has verified the account session."""
    data = {
        "logged_in": True,
        "verified": True,
        "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "url": url,
    }
    LOGIN_STATE_FILE.write_text(
        json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8"
    )


def save_token(token: str):
    expires_at = time.time() + TOKEN_LIFETIME
    TOKEN_FILE.write_text(
        json.dumps({"token": token, "expires_at": expires_at}, ensure_ascii=False),
        encoding="utf-8",
    )
    write_status("token_ready", expires_at=expires_at)
    return expires_at


def save_browser_auth(auth: dict):
    """Persist the signed-in web session token without logging the secret."""
    token = str(auth.get("access_token") or "").strip()
    expires_at = float(auth.get("expires_at") or 0)
    if len(token) < 100 or expires_at <= time.time():
        return False
    AUTH_FILE.write_text(
        json.dumps(
            {
                "access_token": token,
                "expires_at": expires_at,
                "uid": str(auth.get("uid") or ""),
                "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return True


async def extract_browser_auth(page) -> dict | None:
    """Read ElevenLabs' refreshed Firebase bearer token from its own origin."""
    try:
        result = await page.evaluate("""
            () => {
                const key = Object.keys(localStorage).find(k => k.startsWith('firebase:authUser:'));
                if (!key) return null;
                const auth = JSON.parse(localStorage.getItem(key) || '{}');
                const token = auth?.stsTokenManager?.accessToken || '';
                const expirationMs = Number(auth?.stsTokenManager?.expirationTime || 0);
                if (!auth?.uid || auth?.isAnonymous === true || token.length < 100) return null;
                return {
                    access_token: token,
                    expires_at: expirationMs / 1000,
                    uid: auth.uid,
                };
            }
        """)
        return result if isinstance(result, dict) else None
    except Exception:
        return None


def load_session() -> str | None:
    try:
        if SESSION_FILE.exists():
            d = json.loads(SESSION_FILE.read_text(encoding="utf-8"))
            k = d.get("api_key", "")
            if k and len(k) > 10:
                return k
    except Exception:
        pass
    return None


async def extract_api_key(page) -> str | None:
    """Trich xuat xi-api-key tu trang ElevenLabs sau khi da login."""
    # Method 1: /v1/user API
    try:
        result = await page.evaluate("""
            async () => {
                try {
                    const firebaseKey = Object.keys(localStorage).find(k => k.startsWith('firebase:authUser:'));
                    let accessToken = '';
                    if (firebaseKey) {
                        const auth = JSON.parse(localStorage.getItem(firebaseKey) || '{}');
                        accessToken = auth?.stsTokenManager?.accessToken || '';
                    }
                    const headers = accessToken ? {'Authorization': 'Bearer ' + accessToken} : {};
                    const r = await fetch('https://api.elevenlabs.io/v1/user', {
                        credentials: 'include', headers
                    });
                    if (!r.ok) return null;
                    const d = await r.json();
                    return d.xi_api_key || d.api_key || null;
                } catch(e) { return null; }
            }
        """)
        if result and len(str(result)) > 10:
            return str(result).strip()
    except Exception:
        pass

    # Method 2: localStorage. Search both known keys and nested JSON values.
    try:
        val = await page.evaluate("""
            () => {
                // Do not accept generic `apiKey`: Firebase stores its public web key
                // under that name and it is not a valid ElevenLabs xi-api-key.
                const names = ['xi-api-key', 'xi_api_key'];
                for (const name of names) {
                    const direct = localStorage.getItem(name);
                    if (direct && direct.length > 10) return direct;
                }
                const find = (obj, depth = 0) => {
                    if (!obj || typeof obj !== 'object' || depth > 5) return null;
                    for (const [k, v] of Object.entries(obj)) {
                        if (names.includes(k) && typeof v === 'string' && v.length > 10) return v;
                        const nested = find(v, depth + 1);
                        if (nested) return nested;
                    }
                    return null;
                };
                for (const raw of Object.values(localStorage)) {
                    try {
                        const found = find(JSON.parse(raw));
                        if (found) return found;
                    } catch (_) {}
                }
                return null;
            }
        """)
        if val and len(str(val)) > 10:
            return str(val).strip()
    except Exception:
        pass

    # Method 3: inspect the current page only. Never create a probe tab/window here;
    # this function runs periodically and new_page() caused an endless window loop.
    try:
        key = await page.evaluate("""
            () => {
                for (const inp of document.querySelectorAll('input, [data-testid*="api"]')) {
                    const v = inp.value || inp.textContent;
                    if (v && /^[a-zA-Z0-9_-]{20,}$/.test(v.trim())) return v.trim();
                }
                return null;
            }
        """)
        if key and len(key) > 10:
            return key
    except Exception:
        pass

    return None


async def is_logged_in(page) -> bool:
    """Verify a real ElevenLabs account session, not stale browser artifacts."""
    try:
        result = await page.evaluate("""
            async () => {
                try {
                    const key = Object.keys(localStorage).find(k => k.startsWith('firebase:authUser:'));
                    const auth = key ? JSON.parse(localStorage.getItem(key) || '{}') : {};
                    const accessToken = auth?.stsTokenManager?.accessToken || '';
                    if (auth?.uid && accessToken && auth?.isAnonymous !== true) {
                        try {
                            const bearerResponse = await fetch('https://api.elevenlabs.io/v1/user', {
                                credentials: 'include',
                                headers: {'Authorization': 'Bearer ' + accessToken}
                            });
                            if (bearerResponse.ok) return true;
                        } catch (_) {}
                    }
                    // Current ElevenLabs builds can refresh/authenticate through
                    // secure cookies while the local Firebase access token is old.
                    try {
                        const cookieResponse = await fetch('https://api.elevenlabs.io/v1/user', {
                            credentials: 'include'
                        });
                        if (cookieResponse.ok) return true;
                    } catch (_) {}

                    // Last-resort check for the authenticated application shell.
                    // This is deliberately stricter than merely seeing /app/:
                    // the signed-out shell does not expose this account sidebar.
                    const path = location.pathname.toLowerCase();
                    const signedOut = /sign-in|sign-up|login/.test(path);
                    const text = document.body?.innerText || '';
                    const accountSidebar = text.includes('Text to Speech') &&
                        text.includes('Voices') && text.includes('Studio');
                    return !signedOut && path.startsWith('/app/') && accountSidebar;
                } catch (_) { return false; }
            }
        """)
        return bool(result)
    except Exception:
        return False


async def get_login_diagnostics(page) -> dict:
    """Return non-sensitive auth diagnostics for troubleshooting redirects."""
    try:
        result = await page.evaluate("""
            async () => {
                const out = {
                    path: location.pathname,
                    ready: document.readyState,
                    bodyLength: (document.body?.innerText || '').length,
                    hasTextToSpeech: (document.body?.innerText || '').includes('Text to Speech'),
                    hasVoices: (document.body?.innerText || '').includes('Voices'),
                    hasStudio: (document.body?.innerText || '').includes('Studio'),
                    firebaseKey: false,
                    firebaseUid: false,
                    firebaseToken: false,
                    firebaseAnonymous: null,
                    bearerStatus: 0,
                    cookieStatus: 0,
                };
                try {
                    const key = Object.keys(localStorage).find(k => k.startsWith('firebase:authUser:'));
                    out.firebaseKey = Boolean(key);
                    const auth = key ? JSON.parse(localStorage.getItem(key) || '{}') : {};
                    const token = auth?.stsTokenManager?.accessToken || '';
                    out.firebaseUid = Boolean(auth?.uid);
                    out.firebaseToken = Boolean(token);
                    out.firebaseAnonymous = auth?.isAnonymous ?? null;
                    if (token) {
                        const r = await fetch('https://api.elevenlabs.io/v1/user', {
                            credentials: 'include', headers: {'Authorization': 'Bearer ' + token}
                        });
                        out.bearerStatus = r.status;
                    }
                    const c = await fetch('https://api.elevenlabs.io/v1/user', {credentials: 'include'});
                    out.cookieStatus = c.status;
                } catch (_) {}
                return out;
            }
        """)
        return result if isinstance(result, dict) else {}
    except Exception as e:
        return {"diagnostic_error": str(e)[:100]}


async def trigger_bait_generation(page) -> str:
    """Enter a tiny phrase and click Generate to provoke web token creation."""
    input_selectors = [
        'textarea[placeholder*="Start typing"]',
        'textarea[placeholder*="typing"]',
        '[contenteditable="true"][role="textbox"]',
        '[contenteditable="true"]',
        'textarea',
    ]
    editor = None
    for selector in input_selectors:
        try:
            candidates = page.locator(selector)
            for index in range(await candidates.count()):
                item = candidates.nth(index)
                if await item.is_visible():
                    editor = item
                    break
            if editor:
                break
        except Exception:
            continue

    if not editor:
        return "editor_not_found"

    try:
        await editor.fill(BAIT_TEXT)
    except Exception:
        try:
            await editor.click()
            await page.keyboard.press("Control+A")
            await page.keyboard.type(BAIT_TEXT)
        except Exception:
            return "editor_fill_failed"

    # React may need a moment to enable the Generate button.
    for _ in range(20):
        try:
            buttons = page.locator('button:has-text("Generate")')
            for index in range(await buttons.count()):
                button = buttons.nth(index)
                if await button.is_visible() and await button.is_enabled():
                    await button.click()
                    return "clicked"
        except Exception:
            pass
        await asyncio.sleep(0.25)
    return "generate_not_ready"


async def run(headless: bool = False, proxy: str = ""):
    final_status = "done"
    try:
        from camoufox.async_api import AsyncNewBrowser
        from playwright.async_api import async_playwright
    except ImportError:
        write_status("error", msg="camoufox not installed. Run: pip install camoufox playwright")
        return

    # --- Kiem tra session da luu ---
    existing_key = load_session()
    if existing_key:
        write_status("api_key_saved", preview="***" + existing_key[-4:], from_cache=True)
        write_status("done")
        return

    if STOP_FILE.exists():
        write_status("stopped")
        write_status("done")
        return

    write_status("starting")
    pw = None
    context = None
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)

    try:
        pw = await async_playwright().start()
        write_status("starting_browser")

        # Persistent context buoc Camoufox dung dung mot Firefox profile qua moi lan mo.
        launch_kwargs = {
            "headless": headless,
            "window": (1100, 750),
            "persistent_context": True,
            "user_data_dir": str(PROFILE_DIR),
            "viewport": {"width": 1100, "height": 720},
            "enable_cache": True,
            # Keep login cookies but never restore the windows/tabs from a previous run.
            "firefox_user_prefs": {
                "browser.startup.page": 0,
                "browser.startup.homepage": "about:blank",
                "browser.sessionstore.resume_from_crash": False,
                "browser.sessionstore.max_resumed_crashes": 0,
                "browser.warnOnQuitShortcut": False,
            },
        }
        if proxy:
            launch_kwargs["proxy"] = {"server": proxy}

        context = await AsyncNewBrowser(
            pw,
            **launch_kwargs,
        )

        # Persistent profiles can remember old windows. Keep exactly one page, matching
        # the stable VOICE1 solver design, and close every restored extra page once.
        page = context.pages[0] if context.pages else await context.new_page()
        for extra_page in list(context.pages)[1:]:
            try:
                await extra_page.close()
            except Exception:
                pass

        captured_tokens: list[str] = []
        captured_keys: list[str] = []

        async def on_request(req):
            try:
                headers = {str(k).lower(): str(v) for k, v in req.headers.items()}
                key = headers.get("xi-api-key", "").strip()
                if key and len(key) > 10 and key not in captured_keys:
                    captured_keys.append(key)

                if "text-to-speech" in req.url and "anonymous" in req.url:
                    body = req.post_data
                    if body:
                        data = json.loads(body)
                        token = str(data.get("hcaptcha_token", "")).strip()
                        if token and len(token) > 20 and token not in captured_tokens:
                            captured_tokens.append(token)
            except Exception:
                pass

        async def on_response(resp):
            try:
                if "/v1/user" in resp.url and resp.ok:
                    data = await resp.json()
                    key = str(data.get("xi_api_key") or data.get("api_key") or "").strip()
                    if key and len(key) > 10 and key not in captured_keys:
                        captured_keys.append(key)
                elif "hcaptcha.com/checkcaptcha" in resp.url:
                    data = await resp.json()
                    token = str(data.get("generated_pass_UUID", "")).strip()
                    if token and len(token) > 20 and token not in captured_tokens:
                        captured_tokens.append(token)
            except Exception:
                pass

        page.on("request", on_request)
        page.on("response", on_response)

        write_status("navigating", page_count=len(context.pages))
        # Start at the authenticated Text to Speech workspace requested by the
        # app. ElevenLabs may redirect an expired session to Home/sign-in.
        try:
            await page.goto(
                APP_TTS_URL,
                wait_until="domcontentloaded",
                timeout=30000,
            )
        except Exception as e:
            write_status("nav_warning", msg=str(e)[:80])

        write_status("waiting_browser")
        # Cho user dang nhap hoac giai hCaptcha (toi da 10 phut).
        deadline = time.time() + 600
        api_key = None
        login_saved = False
        key_checked = False
        captcha_page_loaded = False
        login_check_failures = 0
        sign_in_loaded = False
        app_tts_loaded = False
        token_probe_started = 0.0
        bait_attempted = False
        bait_started = 0.0
        active_token_expiry = 0.0
        last_saved_auth_token = ""

        # After login the browser intentionally stays alive, matching VOICE1:
        # keep the captcha page warm and mint a new token whenever the current
        # one expires or is consumed by a TTS request.
        while True:
            if STOP_FILE.exists():
                write_status("stopping")
                break

            if not login_saved and time.time() >= deadline:
                final_status = "timeout"
                write_status("timeout", msg="Khong xac minh duoc dang nhap sau 10 phut")
                break

            if active_token_expiry:
                token_file_valid = False
                try:
                    if TOKEN_FILE.exists():
                        token_data = json.loads(TOKEN_FILE.read_text(encoding="utf-8"))
                        token_file_valid = float(token_data.get("expires_at", 0)) > time.time()
                except Exception:
                    token_file_valid = False

                expiring = time.time() >= active_token_expiry - 5
                if token_file_valid and not expiring:
                    await asyncio.sleep(0.5)
                    continue

                # release_token() deletes TOKEN_FILE only after the TTS request
                # has completed. Reload now to prefetch the next one-use token.
                active_token_expiry = 0.0
                captured_tokens.clear()
                reason = "expired" if expiring else "consumed"
                write_status("refreshing", reason=reason)
                try:
                    if captcha_page_loaded:
                        await page.reload(wait_until="domcontentloaded", timeout=20000)
                    else:
                        await page.goto(
                            "http://127.0.0.1:5055/captcha-page",
                            wait_until="domcontentloaded",
                            timeout=20000,
                        )
                        captcha_page_loaded = True
                    await asyncio.sleep(1)
                except Exception as e:
                    write_status("error", msg=f"captcha_refresh:{str(e)[:120]}")
                    final_status = "error"
                    break
                continue

            # Never accept a token observed on the public page before the user
            # account has been verified. ElevenLabs may run hCaptcha there even
            # while the visitor is logged out.
            # On the real ElevenLabs page a request-body/network token is useful.
            # On our local captcha page, use only hCaptcha's official callback
            # response (window.__hcapResult), exactly as VOICE1 does. The earlier
            # generated_pass_UUID network value is not always accepted by TTS.
            if captured_tokens and login_saved and not captcha_page_loaded:
                active_token_expiry = save_token(captured_tokens[0])
                captured_tokens.clear()
                continue

            if captured_keys:
                api_key = captured_keys[0]
                break

            if captcha_page_loaded:
                try:
                    result = await page.evaluate("window.__hcapResult")
                    if isinstance(result, dict):
                        token = str(result.get("token") or "").strip()
                        if result.get("ok") and len(token) > 20:
                            active_token_expiry = save_token(token)
                            captured_tokens.clear()
                            try:
                                await page.evaluate("window.__hcapResult = null")
                            except Exception:
                                pass
                            continue
                        error = str(result.get("error") or "")
                        if error and "expired" in error:
                            write_status("refreshing")
                            await page.reload(wait_until="domcontentloaded", timeout=20000)
                except Exception:
                    pass
                await asyncio.sleep(1)
                continue

            # Once this run has verified the authenticated app shell, keep that
            # result while probing/reloading TTS. Transient React/CORS states
            # during navigation must not send the browser back to sign-in.
            logged = login_saved or await is_logged_in(page)
            if logged:
                login_check_failures = 0
                if not login_saved:
                    # Discard challenges observed while logged out. Reloading the
                    # authenticated TTS workspace below gives us a clean probe.
                    captured_tokens.clear()
                    save_login_state(page.url)
                    try:
                        await context.storage_state(path=str(PROFILE_DIR / "storage.json"))
                    except Exception:
                        pass
                    write_status("session_saved")
                    login_saved = True

                if not key_checked:
                    write_status("checking_key")
                    api_key = await extract_api_key(page)
                    key_checked = True
                    if api_key:
                        break

                if not app_tts_loaded:
                    try:
                        captured_tokens.clear()
                        await page.goto(
                            APP_TTS_URL,
                            wait_until="domcontentloaded",
                            timeout=30000,
                        )
                        app_tts_loaded = True
                        token_probe_started = time.time()
                        write_status("waiting_web_token", url=APP_TTS_URL)
                        continue
                    except Exception as e:
                        write_status("nav_warning", msg=f"tts_page:{str(e)[:120]}")

                if app_tts_loaded and not PROBE_WEB_TOKEN:
                    # A signed-in ElevenLabs account uses its Firebase bearer
                    # token. The old anonymous endpoint has a separate landing-
                    # page quota, so solving another captcha cannot restore it.
                    browser_auth = await extract_browser_auth(page)
                    if browser_auth and float(browser_auth.get("expires_at") or 0) > time.time():
                        current_token = str(browser_auth.get("access_token") or "")
                        if current_token != last_saved_auth_token or not AUTH_FILE.exists():
                            if save_browser_auth(browser_auth):
                                last_saved_auth_token = current_token
                                try:
                                    await context.storage_state(path=str(PROFILE_DIR / "storage.json"))
                                except Exception:
                                    pass
                                write_status(
                                    "auth_ready",
                                    expires_at=float(browser_auth.get("expires_at") or 0),
                                )

                        # Keep the real ElevenLabs page alive so Firebase can
                        # refresh the bearer token before its one-hour expiry.
                        if float(browser_auth.get("expires_at") or 0) <= time.time() + 120:
                            write_status("refreshing_auth")
                            try:
                                await page.reload(wait_until="domcontentloaded", timeout=30000)
                            except Exception as e:
                                write_status("nav_warning", msg=f"auth_refresh:{str(e)[:120]}")
                            await asyncio.sleep(5)
                        else:
                            await asyncio.sleep(5)
                        continue

                    # Give Firebase time to hydrate once. If no signed-in token
                    # appears, re-check the login instead of entering an endless
                    # anonymous-captcha loop.
                    if time.time() - token_probe_started < 30:
                        write_status("waiting_auth")
                        await asyncio.sleep(2)
                        continue
                    login_saved = False
                    app_tts_loaded = False
                    key_checked = False
                    login_check_failures = 0
                    try:
                        AUTH_FILE.unlink(missing_ok=True)
                    except Exception:
                        pass
                    write_status("checking_login")
                    continue

                if PROBE_WEB_TOKEN and not bait_attempted and time.time() - token_probe_started >= TOKEN_AUTO_WAIT:
                    bait_attempted = True
                    bait_started = time.time()
                    write_status("creating_bait_voice")
                    bait_result = await trigger_bait_generation(page)
                    write_status("waiting_bait_token", bait=bait_result)
                    if bait_result == "clicked":
                        continue

                if PROBE_WEB_TOKEN and bait_attempted and time.time() - bait_started >= TOKEN_BAIT_WAIT:
                    # Some logged-in web sessions generate audio without hCaptcha.
                    # Fall back to the local invisible widget only after proving
                    # that neither page load nor the bait request yielded a token.
                    try:
                        captured_tokens.clear()
                        await page.goto(
                            "http://127.0.0.1:5055/captcha-page",
                            wait_until="domcontentloaded",
                            timeout=20000,
                        )
                        captcha_page_loaded = True
                        write_status("waiting_captcha", fallback=True)
                        continue
                    except Exception as e:
                        write_status("error", msg=f"captcha_page:{str(e)[:120]}")
                        break
            else:
                login_check_failures += 1
                # Give the site a few seconds to hydrate/refresh Firebase auth.
                # Only then declare the saved marker stale and ask for login.
                if login_check_failures < 5:
                    write_status("checking_login")
                else:
                    try:
                        LOGIN_STATE_FILE.unlink(missing_ok=True)
                    except Exception:
                        pass

                    if headless:
                        final_status = "session_expired"
                        write_status("session_expired", needs_login=True)
                        break

                    diagnostics = await get_login_diagnostics(page)
                    if not sign_in_loaded:
                        try:
                            await page.goto(
                                "https://elevenlabs.io/app/sign-in",
                                wait_until="domcontentloaded",
                                timeout=30000,
                            )
                        except Exception as e:
                            write_status("nav_warning", msg=str(e)[:80])
                        sign_in_loaded = True
                    write_status("needs_login", **diagnostics)

            await asyncio.sleep(2)

        if api_key:
            save_login_state(page.url)
            try:
                await context.storage_state(path=str(PROFILE_DIR / "storage.json"))
            except Exception:
                pass
            save_session(api_key)
        # API-key mode does not need a persistent captcha page. Captcha mode
        # exits only through Stop/error/timeout; successful tokens never close it.
        if api_key:
            await asyncio.sleep(2)

    except Exception as e:
        final_status = "error"
        write_status("error", msg=str(e)[:300])
    finally:
        if context:
            try:
                await context.close()
            except Exception:
                pass
        if pw:
            try:
                await pw.stop()
            except Exception:
                pass
        write_status(final_status)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--proxy", default="")
    args = parser.parse_args()
    asyncio.run(run(headless=args.headless, proxy=args.proxy))
