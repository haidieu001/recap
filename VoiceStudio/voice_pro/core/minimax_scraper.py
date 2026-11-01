"""
minimax_scraper.py — Minimax web token/cookie retrieval using Camoufox.

Approach:
1. Use Camoufox (stealth Firefox) to open https://www.minimax.io/audio.
2. User logs in and generates a test audio.
3. We intercept network requests to capture Authorization headers and Cookies.
4. Token is used for No-API TTS requests.
"""

import asyncio
import time
import logging
import threading
import json
from typing import Optional, Callable

log = logging.getLogger(__name__)

# Token cache
_token_cache = {
    "auth_header": None,
    "cookie_string": None,
    "user_agent": None,
    "expires_at": 0.0,
}
_lock = threading.Lock()

TOKEN_LIFETIME = 24 * 3600  # Assume token valid for 24 hours

class MinimaxScraper:
    """Minimax token scraper using Camoufox (anti-detect Firefox)."""

    def __init__(self, on_status: Optional[Callable] = None):
        self._browser = None
        self._page = None
        self._running = False
        self._on_status = on_status or (lambda s: None)
        self._loop = None
        self._thread = None
        self._proxy_url: Optional[str] = None
        self._headless = False  # Usually False so user can log in

    def set_proxy(self, proxy_url: str):
        self._proxy_url = proxy_url
        log.info("MinimaxScraper proxy set: %s", proxy_url)

    @property
    def has_valid_token(self) -> bool:
        with _lock:
            return (
                _token_cache["cookie_string"] is not None
                and time.time() < _token_cache["expires_at"]
            )

    def get_auth_data(self) -> dict:
        """Get current valid auth data."""
        with _lock:
            if time.time() < _token_cache["expires_at"]:
                return {
                    "auth_header": _token_cache["auth_header"],
                    "cookie_string": _token_cache["cookie_string"],
                    "user_agent": _token_cache["user_agent"],
                }
        return {}

    def _set_token(self, auth_header: str, cookie_string: str, user_agent: str):
        """Internal: cache a new token."""
        with _lock:
            # Only update if we actually have a cookie
            if cookie_string:
                _token_cache["auth_header"] = auth_header
                _token_cache["cookie_string"] = cookie_string
                _token_cache["user_agent"] = user_agent
                _token_cache["expires_at"] = time.time() + TOKEN_LIFETIME
                
                log.info("✅ Minimax auth data captured! (expires in %ds)", TOKEN_LIFETIME)
                self._on_status("token_ready")

    async def _solve_async(self):
        try:
            from camoufox.async_api import AsyncNewBrowser
            from playwright.async_api import async_playwright, Request
        except ImportError:
            log.error("Camoufox not installed.")
            self._on_status("camoufox_missing")
            return

        self._on_status("starting_browser")
        log.info("Starting Camoufox browser for Minimax...")

        pw = None
        try:
            pw = await async_playwright().start()

            kwargs = {
                "headless": self._headless,
            }
            if self._proxy_url:
                kwargs["proxy"] = {"server": self._proxy_url}

            async with await AsyncNewBrowser(pw, **kwargs) as browser:
                self._browser = browser
                # Create context with saved storage state if available (for persistence)
                # But for now we just use a fresh page
                page = await browser.new_page(viewport={"width": 1024, "height": 768})
                self._page = page

                # Network interception to catch the token
                captured = False
                
                async def handle_request(request: Request):
                    nonlocal captured
                    if captured:
                        return
                    
                    # Look for API requests that might contain auth
                    if "minimax" in request.url and request.method in ["POST", "GET"]:
                        # Exclude static assets
                        if any(x in request.url for x in [".png", ".jpg", ".js", ".css", ".ico", ".svg"]):
                            return
                            
                        headers = request.headers
                        auth = headers.get("authorization", "")
                        cookie = headers.get("cookie", "")
                        ua = headers.get("user-agent", "")
                        
                        # We want a request that has some form of auth/cookie, preferably an API call
                        if "api" in request.url and (auth or ("session" in cookie.lower() or "token" in cookie.lower() or "uid" in cookie.lower())):
                            if cookie:
                                self._set_token(auth, cookie, ua)
                                captured = True

                page.on("request", handle_request)

                log.info("Loading Minimax Audio page...")
                await page.goto("https://www.minimax.io/audio", wait_until="domcontentloaded")

                self._on_status("waiting_login")
                log.info("🔍 Minimax loaded. Please log in (if needed) and generate an audio on the web page to capture the token.")

                # Wait until captured or stopped
                while self._running:
                    if captured:
                        # Auto close after capturing
                        log.info("Token captured, closing browser in 3 seconds...")
                        self._on_status("token_ready")
                        await asyncio.sleep(3)
                        break
                    await asyncio.sleep(1)

        except Exception as e:
            log.error("Minimax scraper error: %s", e)
            self._on_status(f"error:{e}")
        finally:
            if pw:
                try:
                    await pw.stop()
                except Exception:
                    pass
            self._on_status("browser_closed")

    def start(self):
        if self._running:
            return
        self._running = True

        def _run():
            self._loop = asyncio.new_event_loop()
            asyncio.set_event_loop(self._loop)
            try:
                self._loop.run_until_complete(self._solve_async())
            finally:
                self._loop.close()
                self._running = False

        self._thread = threading.Thread(target=_run, daemon=True, name="minimax-scraper")
        self._thread.start()
        log.info("Minimax scraper started")

    def stop(self):
        self._running = False
        if self._thread:
            self._thread.join(timeout=5)
        log.info("Minimax scraper stopped")
        
    def get_status(self) -> dict:
        """Get scraper status."""
        with _lock:
            has_token = _token_cache["cookie_string"] is not None
            expires = _token_cache["expires_at"]
        remaining = max(0, expires - time.time()) if has_token else 0
        return {
            "running": self._running,
            "has_token": has_token and remaining > 0,
            "expires_in": round(remaining),
            "has_proxy": bool(self._proxy_url),
        }
