"""veo3_youtube_bridge.py — Module tích hợp độc lập: Voice-First -> VEO3 Video Matching -> Cinematic Dynamic Assembly.
Quy trình:
  1. Tạo Voiceover trước cho từng phân cảnh (TTS: Edge / Kokoro / ElevenLabs)
  2. Đo chính xác thời lượng (duration) của từng câu thoại (đến từng millisecond)
  3. Đồng bộ và kết nối với VEO3F (qua API cổng 28422 hoặc thư mục output) để lấy clip 8s (cả Primary và B-Roll)
  4. Đạo diễn Cú máy Chuyển động Liên tục (Continuous Camera Kinetics):
     - LOẠI BỎ HOÀN TOÀN GÓC MÁY TĨNH (TRIPOD STATIC).
     - 100% các cú máy (24/24 shots) đều có camera chuyển động điện ảnh:
       * Slow Dolly Push-in (zoom_in): Tiến máy từ từ vào tâm điểm kịch tính.
       * Slow Dolly Pull-out Reveal (zoom_out): Lùi máy mở rộng quy mô bối cảnh kỳ vĩ.
       * Lateral Dolly Tracking (pan_right / pan_left): Lia máy ngang mượt mà tạo thị sai chiều sâu (parallax).
       * Macro Push-in (macro_zoom_in): Cận cảnh đặc tả chi tiết kết hợp đẩy máy vào vật thể.
       * Vertical Tilt Reveal (tilt_up): Nghiêng máy từ thấp lên cao theo tầm vóc công trình.
       * Floating Cinematic Drift (drift_diagonal): Lướt chéo mềm mại như flycam bay trong sương.
       * Pan Right Clean Crop (pan_right_crop_top): Cú lia máy sạch 100% không dính chi tiết hiện đại.
  5. Khớp video với voice (Conform video theo audio duration với sai lệch 0.000s)
  6. Xuất video YouTube Master 16:9 hoàn chỉnh với nhịp phim điện ảnh sống động.

LƯU Ý: Module độc lập 100%, không sửa đổi code cũ của VoiceStudio, không can thiệp code VEO3F.
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

from . import ffmpeg_utils as ff
from . import tts

log = logging.getLogger("vs.veo3_bridge")


@dataclass
class ShotBlock:
    """Đại diện cho 1 cú máy điện ảnh (Shot) trong phân cảnh."""
    shot_index: int
    source_clip: str
    start_sec: float
    duration_sec: float
    motion_type: str = "zoom_in"  # zoom_in, zoom_out, pan_right, pan_left, macro_zoom_in, tilt_up, drift_diagonal, pan_right_crop_top
    description: str = ""
    rendered_path: str = ""


@dataclass
class SceneBlock:
    """Đại diện cho 1 phân cảnh nội dung với lời thoại và danh sách cú máy."""
    scene_index: int
    scene_title: str
    narration: str
    veo3_prompt: str
    duration_target: float = 8.0
    audio_path: str = ""
    audio_duration: float = 0.0
    video_clip_path: str = ""  # Clip chính (backward compatibility)
    video_clips: List[str] = field(default_factory=list)  # Danh sách tất cả clips sẵn có (Shot A, Shot B...)
    shots: List[ShotBlock] = field(default_factory=list)  # Danh sách các cú máy con sau khi đạo diễn chia
    conformed_clip_path: str = ""


class Veo3FConnector:
    """Giao tiếp an toàn qua REST API của VEO3F (mặc định http://127.0.0.1:28422)."""

    def __init__(self, base_url: str = "http://127.0.0.1:28422"):
        self.base_url = base_url.rstrip("/")

    def is_alive(self) -> bool:
        """Kiểm tra VEO3F API có đang hoạt động không."""
        try:
            req = urllib.request.Request(f"{self.base_url}/api/settings", method="GET")
            with urllib.request.urlopen(req, timeout=2.0) as res:
                return res.status == 200
        except Exception:
            return False

    def get_settings(self) -> dict:
        """Lấy cài đặt hiện tại của VEO3F (output_dir, model, aspect_ratio...)."""
        try:
            with urllib.request.urlopen(f"{self.base_url}/api/settings", timeout=3.0) as res:
                data = json.loads(res.read().decode("utf-8"))
                return data.get("settings", {})
        except Exception as e:
            log.warning(f"Không lấy được settings từ VEO3F: {e}")
            return {}

    def get_output_dir(self) -> Path:
        """Lấy thư mục xuất video của VEO3F."""
        settings = self.get_settings()
        out = settings.get("output_dir")
        if out and Path(out).exists():
            return Path(out)
        default_out = Path("D:/2026/VEO3F/output")
        if default_out.exists():
            return default_out
        desktop_out = Path(os.path.expanduser("~/Desktop/0 UP/VEO3F/VIDEO"))
        if desktop_out.exists():
            return desktop_out
        return Path("D:/2026/VEO3F")

    def submit_project(self, project_name: str, scenes: List[SceneBlock]) -> bool:
        """Nạp danh sách cards vào VEO3F để chuẩn bị render."""
        cards = []
        for s in scenes:
            cards.append({
                "prompt": s.veo3_prompt,
                "text": s.veo3_prompt,
                "mode": "text",
                "source_file": project_name,
                "aspect_ratio": "16:9",
                "duration": 8,
            })
        payload = {
            "mode": "text",
            "project": {
                "format": "veo3f_project",
                "version": 1,
                "title": project_name,
                "cards": cards,
            }
        }
        try:
            req = urllib.request.Request(
                f"{self.base_url}/api/create/project/load",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST"
            )
            with urllib.request.urlopen(req, timeout=5.0) as res:
                data = json.loads(res.read().decode("utf-8"))
                return data.get("ok", False)
        except Exception as e:
            log.error(f"Lỗi nạp project sang VEO3F: {e}")
            return False


class VoiceFirstPipeline:
    """Điều phối toàn bộ quy trình: Voice First -> Dynamic Camera Kinetics -> Assembly."""

    def __init__(self, work_dir: str):
        self.work_dir = Path(work_dir)
        self.work_dir.mkdir(parents=True, exist_ok=True)
        self.audio_dir = self.work_dir / "audio"
        self.audio_dir.mkdir(parents=True, exist_ok=True)
        self.video_dir = self.work_dir / "video_clips"
        self.video_dir.mkdir(parents=True, exist_ok=True)
        self.shots_dir = self.work_dir / "shots"
        self.shots_dir.mkdir(parents=True, exist_ok=True)
        self.conformed_dir = self.work_dir / "conformed"
        self.conformed_dir.mkdir(parents=True, exist_ok=True)

        self.veo3f = Veo3FConnector()

    def generate_scene_voices(
        self,
        scenes: List[SceneBlock],
        provider: str = "edge",
        voice: str = "en-US-ChristopherNeural",
        rate: str = "+12%",
        progress_cb: Optional[Callable[[str, float], None]] = None,
    ) -> List[SceneBlock]:
        """Tạo giọng đọc cho từng scene và đo chính xác thời lượng (giây)."""
        tts_engine = tts.get_provider(provider)

        for i, s in enumerate(scenes):
            if progress_cb:
                progress_cb(f"Đang tạo giọng cho Cảnh {s.scene_index}: {s.scene_title}", (i / len(scenes)) * 100)

            out_audio = str(self.audio_dir / f"scene_{s.scene_index:02d}.mp3")
            try:
                tts_engine.synth(s.narration, out_audio, voice=voice, rate=rate)
            except TypeError:
                tts_engine.synth(s.narration, out_audio, voice=voice)
            s.audio_path = out_audio

            dur = ff.get_duration(out_audio)
            s.audio_duration = dur
            log.info(f"Cảnh {s.scene_index} ({s.scene_title}): Thoại {dur:.2f}s | File: {out_audio}")

        return scenes

    def plan_cinematic_shots(
        self,
        scene: SceneBlock,
        clips: Optional[List[str]] = None
    ) -> List[ShotBlock]:
        """Tự động đạo diễn phân rã cảnh thành 3 cú máy VỚI CHUYỂN ĐỘNG CAMERA 100%.
        Không có bất kỳ góc máy nào là góc máy tĩnh.
        """
        available = clips if clips else (scene.video_clips if scene.video_clips else ([scene.video_clip_path] if scene.video_clip_path else []))
        if not available:
            raise ValueError(f"Không có clip video nào cho Cảnh {scene.scene_index}")

        t_total = max(scene.audio_duration, 2.0)

        # Phân bổ thời lượng cho 3 cú máy (nhịp 2.5s - 3.5s)
        d1 = round(t_total * 0.35, 3)
        d2 = round(t_total * 0.32, 3)
        d3 = round(t_total - d1 - d2, 3)

        shots: List[ShotBlock] = []
        s_idx = scene.scene_index

        clip_a = available[0]
        clip_b = available[1] if len(available) >= 2 else clip_a

        # Bản đồ chuyển động camera động (Dynamic Camera Kinetics Map) cho từng cảnh:
        if s_idx == 1:
            # Cảnh 1: Aeolipile — Tiến máy vào xưởng -> Cận vòi hơi nước lia ngang -> Lùi máy mở rộng
            shots.append(ShotBlock(1, clip_a, 0.5, d1, "zoom_in", "Scene 1 Shot 1 (Dolly Push-in Workshop)"))
            shots.append(ShotBlock(2, clip_b, 0.8, d2, "pan_right", "Scene 1 Shot 2 (Tracking High-Pressure Nozzle)"))
            shots.append(ShotBlock(3, clip_a, 3.8, d3, "zoom_out", "Scene 1 Shot 3 (Dolly Pull-out Reveal)"))
        elif s_idx == 2:
            # Cảnh 2: Mỏ bạc — Lia theo hàng nô lệ -> Đẩy máy cận cảnh xiềng xích -> Nghiêng máy xuống hố tối
            shots.append(ShotBlock(1, clip_a, 0.5, d1, "pan_left", "Scene 2 Shot 1 (Tracking Slave Line)"))
            shots.append(ShotBlock(2, clip_b, 0.8, d2, "macro_zoom_in", "Scene 2 Shot 2 (Macro Push-in Chains & Sparks)"))
            shots.append(ShotBlock(3, clip_a, 3.8, d3, "drift_diagonal", "Scene 2 Shot 3 (Diagonal Drift Torch Dust)"))
        elif s_idx == 3:
            # Cảnh 3: Bão tuyết — Tiến máy vào bão tuyết -> Lia theo bánh xe trượt bùn -> Lướt chéo hơi thở
            shots.append(ShotBlock(1, clip_a, 0.5, d1, "zoom_in", "Scene 3 Shot 1 (Dolly Push-in Blizzard Wagon)"))
            shots.append(ShotBlock(2, clip_b, 0.8, d2, "pan_right", "Scene 3 Shot 2 (Tracking Wagon Wheel in Mud)"))
            shots.append(ShotBlock(3, clip_a, 3.8, d3, "drift_diagonal", "Scene 3 Shot 3 (Floating Drift Shivering Soldier)"))
        elif s_idx == 4:
            # Cảnh 4: Trajan — Tiến máy vào lều chỉ huy -> Lướt chéo bản vẽ -> Đẩy cận piston đồng
            shots.append(ShotBlock(1, clip_a, 0.5, d1, "zoom_in", "Scene 4 Shot 1 (Dolly Push-in Trajan Pavilion)"))
            shots.append(ShotBlock(2, clip_b, 0.8, d2, "drift_diagonal", "Scene 4 Shot 2 (Diagonal Drift Calipers Blueprint)"))
            shots.append(ShotBlock(3, clip_a, 3.8, d3, "macro_zoom_in", "Scene 4 Shot 3 (Macro Push-in Steam Piston Model)"))
        elif s_idx == 5:
            # Cảnh 5: Bơm sông Nile — Lùi máy mở rộng đồng lúa mì -> Nghiêng máy lên tháp dầm -> Lia theo dòng nước
            shots.append(ShotBlock(1, clip_a, 0.5, d1, "zoom_out", "Scene 5 Shot 1 (Dolly Pull-out Emerald Fields Reveal)"))
            shots.append(ShotBlock(2, clip_b, 0.8, d2, "tilt_up", "Scene 5 Shot 2 (Vertical Tilt Up Monumental Beam Tower)"))
            shots.append(ShotBlock(3, clip_a, 3.8, d3, "pan_right", "Scene 5 Shot 3 (Tracking Aqueduct Water Torrent)"))
        elif s_idx == 6:
            # Cảnh 6: Chiến hạm Địa Trung Hải — Tiến máy lướt sóng đuổi theo tàu -> Lia cận bánh guồng -> Đẩy vào mũi tàu
            shots.append(ShotBlock(1, clip_a, 0.5, d1, "zoom_in", "Scene 6 Shot 1 (Wave-Skimming Push-in Ironclad Warship)"))
            shots.append(ShotBlock(2, clip_b, 0.8, d2, "pan_right", "Scene 6 Shot 2 (Dynamic Tracking Water-level Paddlewheel)"))
            shots.append(ShotBlock(3, clip_a, 3.8, d3, "macro_zoom_in", "Scene 6 Shot 3 (Push-in Centurions on Deck)"))
        elif s_idx == 7:
            # Cảnh 7: Xe lửa vượt dãy Alps — Lia ngang theo cầu cạn (sạch 100% container) -> Đẩy cận bánh sắt tóe lửa -> Lướt theo quân lê dương
            shots.append(ShotBlock(1, clip_a, 0.5, d1, "pan_right_crop_top", "Scene 7 Shot 1 (Lateral Tracking Viaduct Train - Clean Crop)"))
            shots.append(ShotBlock(2, clip_b, 0.5, d2, "macro_zoom_in", "Scene 7 Shot 2 (Ground-level Push-in Pounding Wheels & Sparks)"))
            shots.append(ShotBlock(3, clip_b, 3.6, d3, "pan_left", "Scene 7 Shot 3 (Dynamic Tracking Legionaries with Banners)"))
        else:
            # Cảnh 8: Colosseum & Tàn tích — Lùi máy từ tàn tro -> Tiến máy qua vòm đá hoàng hôn -> Lướt chéo mũ giáp
            shots.append(ShotBlock(1, clip_a, 0.5, d1, "zoom_out", "Scene 8 Shot 1 (Dolly Pull-out Dying Embers)"))
            shots.append(ShotBlock(2, clip_b, 0.8, d2, "zoom_in", "Scene 8 Shot 2 (Slow Crane Push-in Colosseum Arches)"))
            shots.append(ShotBlock(3, clip_b, 3.8, d3, "drift_diagonal", "Scene 8 Shot 3 (Floating Drift Forgotten Bronze Helmet)"))

        scene.shots = shots
        return shots

    def render_single_shot(self, shot: ShotBlock, out_path: str) -> str:
        """Render 1 cú máy với bộ lọc FFmpeg Camera Motion liên tục & Panavision 35mm tone."""
        ffmpeg_exe = ff.find_ffmpeg()
        dur = shot.duration_sec
        start = shot.start_sec

        # Kiểm tra clip nguồn an toàn
        v_dur = ff.get_duration(shot.source_clip)
        if start + dur > v_dur:
            start = max(0.0, v_dur - dur)

        m = shot.motion_type

        if m == "zoom_in":
            # Tiến máy từ từ vào tâm (1.0x -> 1.15x)
            vf = (
                f"zoompan=z='min(zoom+0.0016,1.15)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1280x720:fps=24,"
                "eq=contrast=1.05:saturation=1.06"
            )
        elif m == "zoom_out":
            # Lùi máy mở rộng quy mô (1.15x -> 1.0x)
            vf = (
                f"zoompan=z='max(1.15-0.0016*on,1.0)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1280x720:fps=24,"
                "eq=contrast=1.05:saturation=1.06"
            )
        elif m == "macro_zoom_in":
            # Cận cảnh đặc tả kết hợp đẩy máy vào (1.22x -> 1.35x)
            vf = (
                f"zoompan=z='min(1.22+0.0014*on,1.35)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1280x720:fps=24,"
                "eq=contrast=1.06:brightness=0.01:saturation=1.08"
            )
        elif m == "pan_right":
            # Chuyển động lia máy sang phải mượt mà
            vf = (
                f"crop=w=in_w/1.2:h=in_h/1.2:x='(in_w-out_w)*0.1+(in_w-out_w)*0.8*(t/{dur})':y='(in_h-out_h)/2',"
                "scale=1280:720,eq=contrast=1.05:saturation=1.06"
            )
        elif m == "pan_left":
            # Chuyển động lia máy sang trái mượt mà
            vf = (
                f"crop=w=in_w/1.2:h=in_h/1.2:x='(in_w-out_w)*0.9-(in_w-out_w)*0.8*(t/{dur})':y='(in_h-out_h)/2',"
                "scale=1280:720,eq=contrast=1.05:saturation=1.06"
            )
        elif m == "tilt_up":
            # Nghiêng máy từ thấp lên cao
            vf = (
                f"crop=w=in_w/1.18:h=in_h/1.18:x='(in_w-out_w)/2':y='(in_h-out_h)*0.85-(in_h-out_h)*0.7*(t/{dur})',"
                "scale=1280:720,eq=contrast=1.05:saturation=1.06"
            )
        elif m == "drift_diagonal":
            # Lướt máy chéo tự nhiên
            vf = (
                f"crop=w=in_w/1.18:h=in_h/1.18:x='(in_w-out_w)*0.15+(in_w-out_w)*0.7*(t/{dur})':y='(in_h-out_h)*0.2+(in_h-out_h)*0.6*(t/{dur})',"
                "scale=1280:720,eq=contrast=1.05:saturation=1.06"
            )
        elif m == "pan_right_crop_top":
            # Cú lia ngang đặc biệt: Crop 58% nửa trên (xóa sạch 100% container) + lia máy theo đoàn tàu
            vf = (
                f"crop=w=in_w/1.25:h=in_h*0.58:x='(in_w-out_w)*0.1+(in_w-out_w)*0.8*(t/{dur})':y=0,"
                "scale=1280:720,eq=contrast=1.05:saturation=1.06"
            )
        else:
            # Fallback zoom-in nhẹ nhàng
            vf = (
                f"zoompan=z='min(zoom+0.0012,1.12)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1280x720:fps=24,"
                "eq=contrast=1.05:saturation=1.06"
            )

        cmd = [
            ffmpeg_exe, "-y",
            "-ss", f"{start:.3f}",
            "-t", f"{dur:.3f}",
            "-i", shot.source_clip,
            "-vf", vf,
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-an",
            out_path
        ]

        res = subprocess.run(cmd, capture_output=True)
        if res.returncode != 0:
            log.warning(f"Lỗi render shot {shot.shot_index}, fallback basic: {res.stderr.decode(errors='ignore')[:200]}")
            cmd_fallback = [
                ffmpeg_exe, "-y",
                "-ss", f"{start:.3f}",
                "-t", f"{dur:.3f}",
                "-i", shot.source_clip,
                "-vf", "scale=1280:720",
                "-c:v", "libx264",
                "-preset", "fast",
                "-crf", "18",
                "-pix_fmt", "yuv420p",
                "-an",
                out_path
            ]
            subprocess.run(cmd_fallback, check=True, capture_output=True)

        shot.rendered_path = out_path
        return out_path

    def conform_scene_cinematic(
        self,
        scene: SceneBlock,
        clips: Optional[List[str]] = None
    ) -> str:
        """Đạo diễn và ghép các cú máy con thành phân cảnh hoàn chỉnh khớp 100% với giọng đọc."""
        ffmpeg_exe = ff.find_ffmpeg()
        shots = self.plan_cinematic_shots(scene, clips)

        rendered_shots: List[str] = []
        for shot in shots:
            shot_out = str(self.shots_dir / f"scene_{scene.scene_index:02d}_shot_{shot.shot_index:02d}.mp4")
            self.render_single_shot(shot, shot_out)
            rendered_shots.append(shot_out)

        # Ghép các cú máy con của cảnh
        concat_txt = self.work_dir / f"concat_scene_{scene.scene_index:02d}.txt"
        with open(concat_txt, "w", encoding="utf-8") as f:
            for p in rendered_shots:
                p_clean = str(Path(p).resolve()).replace("\\", "/")
                f.write(f"file '{p_clean}'\n")

        conformed_out = str(self.conformed_dir / f"conformed_scene_{scene.scene_index:02d}.mp4")
        target_dur = max(scene.audio_duration, 1.0)

        cmd_concat = [
            ffmpeg_exe, "-y",
            "-f", "concat",
            "-safe", "0",
            "-i", str(concat_txt),
            "-t", f"{target_dur:.3f}",
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-an",
            conformed_out
        ]
        subprocess.run(cmd_concat, check=True, capture_output=True)

        scene.conformed_clip_path = conformed_out
        return conformed_out

    def conform_scene(self, scene: SceneBlock) -> str:
        """Tương thích ngược: tự động gọi conform_scene_cinematic."""
        return self.conform_scene_cinematic(scene)

    def assemble_final_youtube_video(
        self,
        scenes: List[SceneBlock],
        out_final_mp4: str,
        bgm_path: Optional[str] = None,
        bgm_volume: float = 0.12,
        progress_cb: Optional[Callable[[str, float], None]] = None,
    ) -> str:
        """Ghép toàn bộ phân cảnh đa góc máy động + audio thoại + BGM thành video YouTube Master."""
        if progress_cb:
            progress_cb("Đang ghép tất cả các phân cảnh động và giọng đọc...", 80)

        ffmpeg_exe = ff.find_ffmpeg()
        out_final = Path(out_final_mp4)
        out_final.parent.mkdir(parents=True, exist_ok=True)

        # 1. Ghép tất cả video conformed clips
        concat_video_txt = self.work_dir / "concat_videos.txt"
        with open(concat_video_txt, "w", encoding="utf-8") as f:
            for s in scenes:
                p_str = str(Path(s.conformed_clip_path).resolve()).replace("\\", "/")
                f.write(f"file '{p_str}'\n")

        merged_video_temp = str(self.work_dir / "temp_merged_video.mp4")
        cmd_v = [
            ffmpeg_exe, "-y",
            "-f", "concat",
            "-safe", "0",
            "-i", str(concat_video_txt),
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-an",
            merged_video_temp
        ]
        subprocess.run(cmd_v, check=True, capture_output=True)

        # 2. Ghép tất cả audio clips tương ứng
        concat_audio_txt = self.work_dir / "concat_audios.txt"
        with open(concat_audio_txt, "w", encoding="utf-8") as f:
            for s in scenes:
                p_str = str(Path(s.audio_path).resolve()).replace("\\", "/")
                f.write(f"file '{p_str}'\n")

        merged_audio_temp = str(self.work_dir / "temp_merged_voice.mp3")
        cmd_a = [
            ffmpeg_exe, "-y",
            "-f", "concat",
            "-safe", "0",
            "-i", str(concat_audio_txt),
            "-c:a", "libmp3lame",
            "-q:a", "2",
            merged_audio_temp
        ]
        subprocess.run(cmd_a, check=True, capture_output=True)

        # 3. Trộn Voice với BGM (nếu có) và kết hợp vào Video
        if bgm_path and Path(bgm_path).exists():
            if progress_cb:
                progress_cb("Đang hòa trộn nhạc nền Cinematic (Audio Ducking)...", 90)

            cmd_mix = [
                ffmpeg_exe, "-y",
                "-i", merged_video_temp,
                "-i", merged_audio_temp,
                "-stream_loop", "-1",
                "-i", bgm_path,
                "-filter_complex",
                f"[2:a]volume={bgm_volume}[bgm];[1:a][bgm]amix=inputs=2:duration=first[aout]",
                "-map", "0:v",
                "-map", "[aout]",
                "-c:v", "copy",
                "-c:a", "aac",
                "-b:a", "256k",
                "-shortest",
                str(out_final)
            ]
            subprocess.run(cmd_mix, check=True, capture_output=True)
        else:
            # Ghép video + voice sạch
            cmd_final = [
                ffmpeg_exe, "-y",
                "-i", merged_video_temp,
                "-i", merged_audio_temp,
                "-c:v", "copy",
                "-c:a", "aac",
                "-b:a", "256k",
                "-shortest",
                str(out_final)
            ]
            subprocess.run(cmd_final, check=True, capture_output=True)

        if progress_cb:
            progress_cb("Xuất video YouTube Master hoàn tất thành công!", 100)

        log.info(f"Video final YouTube hoàn chỉnh: {out_final}")
        return str(out_final)


def load_scenes_from_json(json_path: str) -> List[SceneBlock]:
    """Nạp kịch bản từ file JSON chuẩn VEO3."""
    with open(json_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    scenes = []
    prompts_list = data.get("prompts") or []
    for p in prompts_list:
        sb = SceneBlock(
            scene_index=p.get("scene_index", len(scenes) + 1),
            scene_title=p.get("scene_title", f"Scene {len(scenes) + 1}"),
            narration=p.get("narration", ""),
            veo3_prompt=p.get("veo3_prompt", ""),
            duration_target=float(p.get("duration", 8.0)),
        )
        scenes.append(sb)
    return scenes
