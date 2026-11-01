"""
tts_worker.py — Thread pool workers for TTS processing.
Handles retry logic, proxy rotation, and captcha token refresh.
"""

import time
import logging
import threading
from concurrent.futures import ThreadPoolExecutor, Future
from typing import Optional, Callable, Dict, List
from dataclasses import dataclass, field

from .tts_engine import TTSEngine
from .minimax_engine import MinimaxTTSEngine
from .proxy_rotator import ProxyRotator
from .captcha_solver import CaptchaSolver
from .minimax_scraper import MinimaxScraper
from . import engine_config as cfg

log = logging.getLogger(__name__)


@dataclass
class TTSTask:
    """A single TTS task."""
    task_id: str
    text: str
    voice_id: str
    provider: str = "elevenlabs"  # "elevenlabs" or "minimax"
    model_id: str = ""
    language_code: str = ""
    voice_settings: Optional[Dict] = None
    file_index: int = 0
    chunk_index: int = 0
    # Results
    audio_data: Optional[bytes] = None
    error: Optional[str] = None
    retries: int = 0
    status: str = "pending"  # pending, processing, done, failed


class TTSWorkerPool:
    """Pool of TTS workers with retry and rotation."""

    def __init__(self, captcha_solver: CaptchaSolver,
                 proxy_rotator: ProxyRotator,
                 minimax_scraper: MinimaxScraper = None,
                 worker_count: int = 3,
                 on_task_done: Optional[Callable] = None,
                 on_progress: Optional[Callable] = None,
                 api_key: str = "",
                 minimax_api_key: str = ""):
        self._captcha = captcha_solver
        self._proxy = proxy_rotator
        self._minimax_scraper = minimax_scraper
        self._worker_count = min(worker_count, cfg.MAX_WORKER_COUNT)
        self._on_task_done = on_task_done or (lambda t: None)
        self._on_progress = on_progress or (lambda msg: None)
        self._api_key = api_key
        self._minimax_api_key = minimax_api_key
        self._executor: Optional[ThreadPoolExecutor] = None
        self._futures: List[Future] = []
        self._stop_event = threading.Event()
        self._active_count = 0
        self._done_count = 0
        self._failed_count = 0
        self._total_count = 0
        self._lock = threading.Lock()
        self._last_request_time = 0.0  # For rate-limiting in captcha mode

    @property
    def is_running(self) -> bool:
        return self._executor is not None and not self._stop_event.is_set()

    @property
    def stats(self) -> Dict:
        with self._lock:
            return {
                "active": self._active_count,
                "done": self._done_count,
                "failed": self._failed_count,
                "total": self._total_count,
                "workers": self._worker_count,
                "running": self.is_running,
            }

    def start(self):
        """Initialize the worker pool.

        Auto-reduces to 1 worker when using captcha (no API key) to avoid
        rate limiting on anonymous endpoint.
        """
        self._stop_event.clear()

        # Auto-detect: if using captcha (no API key), limit to 1 worker
        effective_workers = self._worker_count
        if self._captcha and not self._api_key:
            effective_workers = 1
            log.info("Captcha mode detected → using 1 worker to avoid rate limits")

        self._effective_workers = effective_workers
        self._executor = ThreadPoolExecutor(
            max_workers=effective_workers,
            thread_name_prefix="tts-worker",
        )
        self._futures.clear()
        with self._lock:
            self._active_count = 0
            self._done_count = 0
            self._failed_count = 0
        log.info("Worker pool started with %d workers", effective_workers)

    def stop(self):
        """Stop all workers and cancel pending tasks."""
        self._stop_event.set()
        if self._executor:
            self._executor.shutdown(wait=False, cancel_futures=True)
            self._executor = None
        log.info("Worker pool stopped")
        self._on_progress("stopped")

    def submit(self, task: TTSTask) -> Optional[Future]:
        """Submit a TTS task to the pool."""
        if not self._executor or self._stop_event.is_set():
            return None

        with self._lock:
            self._total_count += 1

        future = self._executor.submit(self._process_task, task)
        self._futures.append(future)
        return future

    def submit_batch(self, tasks: List[TTSTask]):
        """Submit multiple tasks."""
        with self._lock:
            self._total_count = len(tasks)
            self._done_count = 0
            self._failed_count = 0

        for task in tasks:
            if self._stop_event.is_set():
                break
            self.submit(task)

    def _process_task(self, task: TTSTask):
        """Process a single TTS task with retry logic.

        In captcha mode: adds inter-request delay, waits longer for tokens,
        and retries more aggressively on captcha-related failures.
        """
        if self._stop_event.is_set():
            task.status = "cancelled"
            return

        with self._lock:
            self._active_count += 1
        task.status = "processing"

        # Initialize engine based on provider
        is_minimax = (task.provider == "minimax")
        
        # In captcha/scraper mode, throttle requests to avoid rate limiting
        saved_session_key = self._captcha.get_api_key() if (not is_minimax and self._captcha) else None
        saved_browser_auth = self._captcha.get_auth_token() if (not is_minimax and self._captcha) else None
        is_captcha_mode = (not is_minimax and not self._api_key and not saved_session_key and not saved_browser_auth)
        is_minimax_scraper_mode = (is_minimax and not self._minimax_api_key)
        
        if is_captcha_mode or is_minimax_scraper_mode:
            with self._lock:
                elapsed = time.time() - self._last_request_time
                if elapsed < 3.0:  # Min 3s between requests
                    time.sleep(3.0 - elapsed)

        engine = MinimaxTTSEngine() if is_minimax else TTSEngine()
        max_retries = cfg.RETRY_MAX
        # More retries in captcha mode (token may expire mid-batch)
        if is_captcha_mode or is_minimax_scraper_mode:
            max_retries = max(max_retries, 5)
        captcha_wait_timeout = 120 if (is_captcha_mode or is_minimax_scraper_mode) else cfg.CAPTCHA_TIMEOUT

        for attempt in range(max_retries + 1):
            if self._stop_event.is_set():
                task.status = "cancelled"
                break

            # Get auth: API key or token
            token = ""
            browser_auth = ""
            auth_data = None
            
            if is_minimax:
                api_key = self._minimax_api_key
                if not api_key and self._minimax_scraper:
                    auth_data = self._minimax_scraper.get_auth_data()
                    if not auth_data:
                        self._on_progress("waiting_minimax_login")
                        log.info("Task %s: waiting for minimax auth...", task.task_id)
                        waited = 0
                        while not auth_data and waited < captcha_wait_timeout:
                            if self._stop_event.is_set():
                                break
                            time.sleep(2)
                            waited += 2
                            auth_data = self._minimax_scraper.get_auth_data()
                        if not auth_data:
                            task.error = "no_minimax_auth"
                            task.status = "failed"
                            log.error("Task %s failed: no minimax auth after %ds", task.task_id, waited)
                            break
            else:
                api_key = self._api_key or (self._captcha.get_api_key() if self._captcha else None)
                if not api_key:
                    status = self._captcha.get_status()
                    if status.get("has_saved_login"):
                        browser_auth = self._captcha.acquire_auth_token(timeout=captcha_wait_timeout) or ""
                        if not browser_auth:
                            task.error = "no_browser_auth"
                            task.status = "failed"
                            log.error("Task %s failed: could not restore signed-in session", task.task_id)
                            break
                    else:
                        token = self._captcha.acquire_token(timeout=captcha_wait_timeout)
                        if not token:
                            task.error = "no_captcha_token"
                            task.status = "failed"
                            log.error("Task %s failed: could not acquire captcha token", task.task_id)
                            break

            # Get proxy
            proxy_url = self._proxy.get_next() if self._proxy.enabled else None

            # Record request time for throttling
            with self._lock:
                self._last_request_time = time.time()

            # Attempt TTS
            if is_minimax:
                audio_data, error = engine.synthesize(
                    text=task.text,
                    voice_id=task.voice_id,
                    api_key=api_key if api_key else None,
                    auth_data=auth_data,
                    model_id=task.model_id or cfg.MINIMAX_DEFAULT_MODEL,
                    language_code=task.language_code or cfg.DEFAULT_LANGUAGE,
                    voice_settings=task.voice_settings,
                    proxy_url=proxy_url,
                )
            else:
                audio_data, error = engine.synthesize(
                    text=task.text,
                    voice_id=task.voice_id,
                    api_key=api_key if api_key else None,
                    auth_token=browser_auth,
                    captcha_token=token,
                    model_id=task.model_id or cfg.DEFAULT_MODEL_ID,
                    language_code=task.language_code or cfg.DEFAULT_LANGUAGE,
                    voice_settings=task.voice_settings,
                    proxy_url=proxy_url,
                )
                if token:
                    self._captcha.release_token()
                    token = ""

            if audio_data:
                # Success
                task.audio_data = audio_data
                task.error = None
                task.status = "done"
                if proxy_url:
                    self._proxy.report_success(proxy_url)
                log.info("Task %s completed (attempt %d)", task.task_id, attempt + 1)
                break

            # Handle errors
            task.retries = attempt + 1
            task.error = error

            if error == "captcha_expired" or error == "auth_expired":
                log.warning("Task %s: auth expired, waiting for fresh token...", task.task_id)
                if is_minimax:
                    # Let the user handle minimax login manually via UI for now if it expires, 
                    # but we wait just in case they do.
                    pass
                else:
                    if error == "auth_expired":
                        self._captcha.refresh_auth()
                    else:
                        self._captcha.refresh()
                # Wait for a new token before retrying
                waited = 0
                while waited < 30:
                    if self._stop_event.is_set():
                        break
                    time.sleep(2)
                    waited += 2
                    if is_minimax:
                        if self._minimax_scraper and self._minimax_scraper.has_valid_token:
                            break
                    else:
                        if self._captcha.get_auth_token() or self._captcha.get_token():
                            break
                continue

            if error and error.startswith("rate_limited"):
                delay = int(error.split(":")[1]) if ":" in error else 30
                log.warning("Task %s: rate limited, waiting %ds", task.task_id, delay)
                self._on_progress(f"rate_limited:{delay}")
                time.sleep(min(delay, 60))
                continue

            if error in ("connection_error", "timeout"):
                if proxy_url:
                    self._proxy.report_failure(proxy_url)
                time.sleep(5)
                continue

            # Non-retryable error
            task.status = "failed"
            log.error("Task %s failed: %s", task.task_id, error)
            break
        else:
            if task.status != "done":
                task.status = "failed"

        # Update counts
        with self._lock:
            self._active_count = max(0, self._active_count - 1)
            if task.status == "done":
                self._done_count += 1
            elif task.status == "failed":
                self._failed_count += 1

        # Notify
        self._on_task_done(task)

    def set_worker_count(self, count: int):
        """Update worker count (takes effect on next start)."""
        self._worker_count = min(max(1, count), cfg.MAX_WORKER_COUNT)
