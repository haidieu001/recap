import os
import sys
import time
import json
import urllib.request
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

sys.path.insert(0, r"D:\2026\RECAP\VoiceStudio")

from core.veo3_youtube_bridge import VoiceFirstPipeline, load_scenes_from_json, SceneBlock, ShotBlock
from core.ffmpeg_utils import get_duration

work_dir = r"D:\2026\RECAP\VoiceStudio\production_ep01_rome"
pipeline = VoiceFirstPipeline(work_dir)

json_path = r"d:\CODE TOOL\KICH BAN\niches\us_chronos_unveiled\prompts\pilot_ep01_rome_steam_power.json"
scenes = load_scenes_from_json(json_path)

print("=" * 80)
print("CHRONOS UNVEILED EP01 — DỰNG PHIM ĐIỆN ẢNH ĐA GÓC MÁY (24 SHOTS / 75 GIÂY)")
print("=" * 80)

# 1. Nạp file audio thoại
for s in scenes:
    audio_file = pipeline.audio_dir / f"scene_{s.scene_index:02d}.mp3"
    s.audio_path = str(audio_file)
    s.audio_duration = get_duration(str(audio_file))

total_audio = sum(s.audio_duration for s in scenes)
print(f"1. Thoại hoàn tất: 8 phân cảnh, tổng thời lượng = {total_audio:.2f}s")

# 2. Thư mục clip gốc (Shot A) và B-Roll (Shot B)
primary_dir = Path(r"C:\Users\USA\Desktop\0 UP\VEO3F\VIDEO\output\CHRONOS_UNVEILED_EP01\video_clips")
broll_dir = Path(r"C:\Users\USA\Desktop\0 UP\VEO3F\VIDEO\output\CHRONOS_UNVEILED_EP01_BROLL\video_clips")

# Chờ và giám sát đủ 8 clip B-Roll
print("\n2. Giám sát hàng đợi VEO3F cho đến khi hoàn tất 8 clip B-Roll...")
api_url = "http://127.0.0.1:28422/api/create/cards?mode=text"

for iteration in range(100):  # Chờ tối đa 20 phút (100 * 12s)
    try:
        req = urllib.request.Request(api_url)
        with urllib.request.urlopen(req, timeout=5.0) as res:
            data = json.loads(res.read().decode("utf-8"))
            cards = data.get("cards", [])
            running = data.get("running", False)
            done_count = sum(1 for c in cards if c.get("status") == "done")
            
            print(f"[{time.strftime('%H:%M:%S')}] Tiến độ B-Roll: {done_count}/8 hoàn thành | Running: {running}")
            
            if done_count == 8:
                print("\n🎉 TẤT CẢ 8 CLIP B-ROLL ĐÃ HOÀN THÀNH!")
                break
                
            if not running and done_count < 8:
                print("Scheduler idle, gửi lệnh start tiếp...")
                start_req = urllib.request.Request(
                    "http://127.0.0.1:28422/api/create/start",
                    data=json.dumps({"mode": "text"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"}
                )
                urllib.request.urlopen(start_req, timeout=5.0)
    except Exception as e:
        print(f"Lỗi kiểm tra API: {e}")
        
    time.sleep(12)

# Lấy danh sách file B-roll thực tế từ disk
import glob
broll_files = sorted(glob.glob(str(broll_dir / "*.mp4")))
print(f"\nTìm thấy {len(broll_files)} file B-Roll trên ổ cứng:")
for bf in broll_files:
    print(f"   - {Path(bf).name} ({get_duration(bf):.2f}s)")

primary_files = sorted(glob.glob(str(primary_dir / "*.mp4")))
print(f"Tìm thấy {len(primary_files)} file Primary trên ổ cứng:")
for pf in primary_files:
    print(f"   - {Path(pf).name} ({get_duration(pf):.2f}s)")

# Gán clips cho từng scene
for i, s in enumerate(scenes):
    s.video_clips = []
    if i < len(primary_files):
        s.video_clips.append(primary_files[i])
        s.video_clip_path = primary_files[i]
    if i < len(broll_files):
        s.video_clips.append(broll_files[i])

print("\n3. Đạo diễn và Dựng phim (Conform 24 cú máy điện ảnh)...")
for s in scenes:
    print(f"\n--- CẢNH {s.scene_index:02d}: {s.scene_title} (Thoại: {s.audio_duration:.2f}s) ---")
    shots = pipeline.plan_cinematic_shots(s)
    for sh in shots:
        print(f"   [Shot {sh.shot_index}] {sh.framing:16s} | Start: {sh.start_sec:4.1f}s | Dur: {sh.duration_sec:4.2f}s | Nguồn: {Path(sh.source_clip).name}")
    
    conformed_path = pipeline.conform_scene_cinematic(s)
    actual_dur = get_duration(conformed_path)
    print(f"   => Khớp cảnh {s.scene_index:02d}: Video = {actual_dur:.2f}s | Sai lệch vs voice: {abs(actual_dur - s.audio_duration):.3f}s")

print("\n4. Xuất bản video YouTube Master Final...")
final_output = os.path.join(work_dir, "CHRONOS_UNVEILED_EP01_CINEMATIC_24SHOTS_16X9.mp4")
res_path = pipeline.assemble_final_youtube_video(
    scenes,
    final_output,
    progress_cb=lambda msg, pct: print(f"   [{pct:5.1f}%] {msg}")
)

# Nghiệm thu
final_dur = get_duration(res_path)
final_size_mb = os.path.getsize(res_path) / (1024 * 1024)
print("\n" + "=" * 80)
print("NGHIỆM THU THÀNH PHẨM YOUTUBE MASTER 24 SHOTS (CINEMATIC MONTAGE)")
print("=" * 80)
print(f"✅ Tệp Final: {res_path}")
print(f"⏱️ Tổng thời lượng: {final_dur:.2f} giây")
print(f"💾 Dung lượng: {final_size_mb:.2f} MB")
print(f"🎯 Sai lệch Audio vs Video: {abs(final_dur - total_audio):.3f}s")
print(f"🎬 Tổng số cú máy điện ảnh: {sum(len(s.shots) for s in scenes)} shots")
print(f"⚡ Nhịp cắt trung bình (ASL): {final_dur / sum(len(s.shots) for s in scenes):.2f}s/shot")
