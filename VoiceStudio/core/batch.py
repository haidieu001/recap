"""Hàng đợi dựng nhiều video (lồng tiếng / recap / thuyết minh) TUẦN TỰ, có
CHECKPOINT theo bước để THỬ LẠI đúng bước bị lỗi mà không làm lại từ đầu.

Mỗi mục đi qua các bước:
    download (nếu nguồn là link) → prepare (nhận dạng + dịch/viết lời)
    → synthesize (đọc giọng + khớp hình + hậu kỳ)

Kết quả trung gian (file đã tải, kịch bản `Prepared`) được lưu ra `workdir`,
nên khi 1 bước lỗi có thể chạy lại đúng bước đó (các bước trước giữ nguyên).

Mặc định chạy 1 luồng nền (tuần tự) — nhận dạng/đọc/ffmpeg đều nặng CPU nên
song song sẽ tranh tài nguyên; có thể tăng qua set_concurrency (tối đa
MAX_CONCURRENCY, cẩn thận RAM/VRAM khi nhiều model Whisper nạp cùng lúc).
Trạng thái giữ trong RAM (poll qua REST).
"""
from __future__ import annotations

import json
import os
import queue as _q
import re as _re
import shutil
import tempfile
import threading
import uuid

from . import downloader
from .pipeline import Job, Prepared, prepare, synthesize
from .subtitles import Segment

# Dải % tổng ứng với từng bước (nội suy trong bước theo "X/Y" của dòng log).
_STEP_BAND = {"download": (2, 15), "prepare": (15, 50), "synthesize": (50, 99)}

# Nhãn hiển thị cho từng bước (frontend cũng có bản riêng; giữ ở đây để log).
STEP_LABELS = {"download": "Tải video", "prepare": "Nhận dạng & dịch",
               "synthesize": "Đọc & khớp hình"}


def _is_url(s: str) -> bool:
    return bool(s) and s.strip().lower().startswith(("http://", "https://"))


def _pct_from(msg: str, band: tuple[int, int]) -> int:
    lo, hi = band
    m = _re.search(r"(\d+)\s*/\s*(\d+)", msg or "")
    if m:  # dạng "X/Y" (dịch/lồng tiếng/dựng cảnh)
        try:
            frac = min(1.0, max(0.0, int(m.group(1)) / max(1, int(m.group(2)))))
        except (ValueError, ZeroDivisionError):
            return lo
    else:  # dạng "45.3%" (yt-dlp khi tải)
        pm = _re.search(r"(\d+(?:\.\d+)?)\s*%", msg or "")
        if not pm:
            return lo
        try:
            frac = min(1.0, max(0.0, float(pm.group(1)) / 100.0))
        except ValueError:
            return lo
    return int(round(lo + (hi - lo) * frac))


def _prepared_to_dict(p: Prepared) -> dict:
    return {"kind": p.kind, "total": p.total, "text": p.text,
            "edit_translated": p.edit_translated, "source_lang": p.source_lang,
            "segments": [{"start": s.start, "end": s.end, "text": s.text,
                          "translated": s.translated, "speaker": s.speaker}
                         for s in p.segments]}


def _dict_to_prepared(d: dict) -> Prepared:
    segs = [Segment(start=x["start"], end=x["end"], text=x.get("text", ""),
                    translated=x.get("translated", ""), speaker=x.get("speaker", ""))
            for x in d.get("segments", [])]
    return Prepared(kind=d["kind"], total=d["total"], text=d.get("text", ""),
                    segments=segs, edit_translated=d.get("edit_translated", False),
                    source_lang=d.get("source_lang", ""))


def _job_from(job_d: dict) -> Job:
    fields = Job.__dataclass_fields__.keys()
    return Job(**{k: v for k, v in job_d.items() if k in fields})


# Các trường an toàn để show ra frontend (bỏ job/cookies/đường dẫn nội bộ).
_PUBLIC = ("id", "title", "kind", "steps", "step_status", "cur_step",
           "status", "error", "last", "pct", "out_path")


class BatchQueue:
    """Hàng đợi + máy trạng thái theo bước, an toàn luồng (số worker theo
    set_concurrency, mặc định 1)."""

    def __init__(self):
        self.items: dict[str, dict] = {}
        self.order: list[str] = []
        self._q: _q.Queue = _q.Queue()
        self._target = 1        # số luồng xử lý song song mong muốn (1..MAX)
        self._alive = 0         # số worker đang sống (chỉ đổi trong _lock)
        self._lock = threading.Lock()

    MAX_CONCURRENCY = 8

    @property
    def concurrency(self) -> int:
        return self._target

    def set_concurrency(self, n: int) -> int:
        """Đặt số luồng song song. Tăng: sinh thêm worker ngay. Giảm: các worker
        thừa tự nghỉ khi rảnh (không cắt ngang việc đang chạy)."""
        try:
            n = int(n)
        except (TypeError, ValueError):
            n = 1
        with self._lock:
            self._target = max(1, min(self.MAX_CONCURRENCY, n))
            self._spawn_locked()
            return self._target

    # ---------- API công khai (gọi từ server) ----------

    def add(self, job: dict, *, title: str = "", cookies: dict | None = None) -> dict:
        self._ensure_workers()
        source = (job.get("video_path") or "").strip()
        mode = job.get("mode", "dub")
        steps = (["download"] if _is_url(source) else []) + ["prepare", "synthesize"]
        iid = uuid.uuid4().hex[:8]
        # workdir BỀN, KHÔNG nằm trong %TEMP% — Windows Storage Sense/Disk
        # Cleanup dọn temp sẽ xoá mất checkpoint (video đã tải, prepared.json)
        # của item chờ lâu/retry hôm sau. Vẫn được remove()/clear_finished() dọn.
        workdir = os.path.join(os.path.expanduser("~"), "VoiceStudio", "work",
                               f"vs_batch_{iid}")
        os.makedirs(workdir, exist_ok=True)
        disp = title.strip() or (os.path.basename(source) if source and not _is_url(source)
                                 else source) or "(video)"
        item = {
            "id": iid, "title": disp, "kind": mode,
            "job": dict(job), "cookies": dict(cookies or {}),
            "workdir": workdir,
            "steps": steps,
            "step_status": {s: "pending" for s in steps},
            "cur_step": "", "status": "queued", "error": "", "last": "", "pct": 0,
            "out_path": job.get("out_path", ""),
            "source": source,
            "source_path": "" if _is_url(source) else source,
            "prepared_path": "",
        }
        with self._lock:
            self.items[iid] = item
            self.order.append(iid)
        self._q.put(iid)
        return item

    def public_list(self) -> list[dict]:
        with self._lock:
            out = []
            for i in self.order:
                it = self.items.get(i)
                if not it:
                    continue
                d = {k: it[k] for k in _PUBLIC}
                d["step_status"] = dict(it["step_status"])  # bản sao (worker đang ghi)
                d["steps"] = list(it["steps"])
                out.append(d)
            return out

    def retry(self, item_id: str, step: str | None = None) -> bool:
        """Đưa lại vào hàng đợi, chạy lại TỪ bước chỉ định (hoặc bước lỗi đầu
        tiên). Chỉ cho phép khi mục đang failed/done (tránh nhân đôi)."""
        with self._lock:
            it = self.items.get(item_id)
            if not it or it["status"] not in ("failed", "done"):
                return False
            steps = it["steps"]
            if step and step in steps:
                start = steps.index(step)
            else:  # bước đầu tiên chưa 'done'
                start = next((i for i, s in enumerate(steps)
                              if it["step_status"].get(s) != "done"), 0)
            for s in steps[start:]:
                it["step_status"][s] = "pending"
            it["status"] = "queued"
            it["error"] = ""
            it["last"] = "Đưa lại vào hàng đợi…"
            it["pct"] = _STEP_BAND.get(steps[start], (0,))[0]
        self._q.put(item_id)
        return True

    def remove(self, item_id: str) -> bool:
        with self._lock:
            it = self.items.get(item_id)
            if not it or it["status"] == "running":
                return False
            self.items.pop(item_id, None)
            if item_id in self.order:
                self.order.remove(item_id)
        self._rmtree(it.get("workdir"))
        return True

    def clear_finished(self) -> int:
        removed = []
        with self._lock:
            for iid in list(self.order):
                it = self.items.get(iid)
                if it and it["status"] in ("done", "failed"):
                    removed.append(it)
                    self.items.pop(iid, None)
                    self.order.remove(iid)
        for it in removed:
            self._rmtree(it.get("workdir"))
        return len(removed)

    # ---------- Worker ----------

    def _spawn_locked(self):
        """Sinh worker cho đủ _target. Phải giữ _lock khi gọi."""
        while self._alive < self._target:
            self._alive += 1
            threading.Thread(target=self._worker, daemon=True).start()

    def _ensure_workers(self):
        with self._lock:
            self._spawn_locked()

    def _maybe_retire(self) -> bool:
        """Nếu đang thừa worker so với _target thì cho worker này nghỉ (giảm
        _alive dưới _lock để không có 2 worker cùng nghỉ)."""
        with self._lock:
            if self._alive > self._target:
                self._alive -= 1
                return True
        return False

    def _worker(self):
        while True:
            try:
                iid = self._q.get(timeout=1.0)
            except _q.Empty:
                if self._maybe_retire():
                    return
                continue
            # Concurrency có thể vừa bị GIẢM trong khi worker đang chờ get().
            # Worker thừa phải trả item lại queue rồi nghỉ TRƯỚC khi chốt running;
            # nếu kiểm tra sau khi xử lý thì một đợt job mới vẫn chạy theo mức cũ.
            with self._lock:
                retire = self._alive > self._target
                if retire:
                    self._alive -= 1
            if retire:
                self._q.put(iid)
                self._q.task_done()
                return
            try:
                # CHỐT NGUYÊN TỬ dưới _lock: đổi queued→running trước khi làm việc,
                # để remove()/retry() (đều kiểm tra status trong _lock) không thể
                # xoá/đụng vào mục đang chạy (tránh đua & rò workdir).
                with self._lock:
                    it = self.items.get(iid)
                    if it is None or it["status"] != "queued":
                        it = None
                    else:
                        it["status"] = "running"
                if it is not None:
                    self._run_item(it)
            except Exception as e:  # noqa: BLE001 — backstop, không để worker chết
                with self._lock:
                    it = self.items.get(iid)
                    if it is not None:
                        it["status"] = "failed"
                        it["error"] = str(e)
                        # bước đang 'running' phải chốt 'failed' (không thì UI
                        # hiện mãi một bước đang chạy trên item đã lỗi)
                        for s in it["steps"]:
                            if it["step_status"].get(s) == "running":
                                it["step_status"][s] = "failed"
                        it["cur_step"] = ""
            finally:
                self._q.task_done()
            if self._maybe_retire():
                return

    def _progress(self, it: dict, step: str):
        band = _STEP_BAND.get(step, (0, 100))

        def cb(msg):
            it["last"] = msg
            it["pct"] = _pct_from(msg, band)
        return cb

    def _run_item(self, it: dict):
        # status='running' đã được worker chốt dưới _lock trước khi gọi.
        it["error"] = ""
        for step in it["steps"]:
            if it["step_status"].get(step) == "done":
                continue
            it["cur_step"] = step
            it["step_status"][step] = "running"
            try:
                self._exec_step(it, step)
            except Exception as e:  # noqa: BLE001
                it["step_status"][step] = "failed"
                it["status"] = "failed"
                it["error"] = f"[{STEP_LABELS.get(step, step)}] {e}"
                it["last"] = f"❌ Lỗi ở bước {STEP_LABELS.get(step, step)}: {e}"
                return
            it["step_status"][step] = "done"
        it["cur_step"] = ""
        it["status"] = "done"
        it["pct"] = 100
        it["last"] = "✅ Hoàn tất: " + (it.get("out_path") or "")

    def _ensure_out(self, it: dict, job_d: dict):
        """Đảm bảo out_path hợp lệ. Với nguồn là LINK (out_path để trống khi thêm),
        hoặc khi out_path là THƯ MỤC, xuất ra thư mục CỐ ĐỊNH hoặc thư mục chỉ định —
        KHÔNG đặt trong workdir tạm (nếu để trong workdir thì Dọn/Xoá hàng đợi sẽ xoá mất video vừa dựng)."""
        out_p = (job_d.get("out_path") or "").strip()
        src = it.get("source_path") or job_d.get("video_path") or ""
        name = os.path.splitext(os.path.basename(src))[0] or "video"

        # Nếu đã có đường dẫn file .mp4 hoàn chỉnh (không phải thư mục)
        if out_p and out_p.lower().endswith(".mp4") and not os.path.isdir(out_p):
            return

        if out_p and (os.path.isdir(out_p) or not out_p.lower().endswith(".mp4")):
            out_dir = out_p
        else:
            out_dir = os.path.join(os.path.expanduser("~"), "VoiceStudio", "output")

        try:
            os.makedirs(out_dir, exist_ok=True)
        except OSError:
            out_dir = it.get("workdir") or tempfile.gettempdir()
        base = os.path.join(out_dir, name + "_voicestudio")
        out = base + ".mp4"
        # CHỐNG TRÙNG TÊN: 2 nguồn khác nhau nhưng file trùng tên (video cùng
        # tiêu đề) hoặc file đã có trên đĩa -> thêm hậu tố _2, _3… để video
        # sau KHÔNG ghi đè video đã dựng trước.
        with self._lock:
            taken = {(x.get("out_path") or "") for x in self.items.values()
                     if x is not it}
        n = 2
        while out in taken or os.path.exists(out):
            out = f"{base}_{n}.mp4"
            n += 1
        job_d["out_path"] = out
        it["out_path"] = out

    def _exec_step(self, it: dict, step: str):
        job_d = it["job"]
        if step == "download":
            files = downloader.download(
                it["source"], it["workdir"], mode="video", max_height=1080,
                progress=self._progress(it, step), **(it.get("cookies") or {}))
            if not files:
                raise RuntimeError("Tải video thất bại — kiểm tra link/cookie.")
            it["source_path"] = files[0]
            job_d["video_path"] = files[0]
        elif step == "prepare":
            job_d["video_path"] = it["source_path"] or job_d.get("video_path")
            self._ensure_out(it, job_d)
            job = _job_from(job_d)
            prepared = prepare(job, self._progress(it, step))
            pp = os.path.join(it["workdir"], "prepared.json")
            with open(pp, "w", encoding="utf-8") as f:
                json.dump(_prepared_to_dict(prepared), f, ensure_ascii=False)
            it["prepared_path"] = pp
        elif step == "synthesize":
            job_d["video_path"] = it["source_path"] or job_d.get("video_path")
            self._ensure_out(it, job_d)
            job = _job_from(job_d)
            if not it.get("prepared_path") or not os.path.isfile(it["prepared_path"]):
                raise RuntimeError("Thiếu kịch bản đã chuẩn bị — hãy chạy lại từ bước Nhận dạng.")
            with open(it["prepared_path"], encoding="utf-8") as f:
                prepared = _dict_to_prepared(json.load(f))
            out = synthesize(job, prepared, self._progress(it, step))
            it["out_path"] = out
            job_d["out_path"] = out

    @staticmethod
    def _rmtree(path):
        if path and os.path.isdir(path):
            shutil.rmtree(path, ignore_errors=True)


# Singleton dùng chung cho server.
QUEUE = BatchQueue()
