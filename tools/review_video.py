"""本地逐帧检查与表情包导出。示例：py -X utf8 tools/review_video.py 原片.mp4 审片 --hd

依赖 Python 标准库、ffmpeg 和 ffprobe。原片按显示顺序从 0 编号，时间从首帧开始。
CSV 的亮度差是缩至 160 像素宽后，相邻画面的 8 位亮度绝对差均值。闪光和
快速动作同样会造成峰值，请回看对应画面。GIF 才按 12 fps 取样，整片统一调色板。
"""

import argparse
import csv
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile


def probe(path):
    raw = subprocess.check_output([
        os.environ.get("MUSE_FFPROBE", "ffprobe"), "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=duration,width,height:frame=best_effort_timestamp_time,duration_time",
        "-of", "json", path,
    ])
    info = json.loads(raw)
    frames = info.get("frames", [])
    if not frames:
        raise ValueError(f"无法解码任何视频帧，文件为 {path}")
    stream = info["streams"][0]
    timestamps = [float(f["best_effort_timestamp_time"]) for f in frames]
    times = [t - timestamps[0] for t in timestamps]
    if any(b < a for a, b in zip(times, times[1:])):
        raise ValueError("原始显示时间戳倒退，请检查源文件。")
    last = float(frames[-1].get("duration_time", 0))
    end = times[-1] + last if last > 0 else float(stream["duration"])
    if end <= times[-1]:
        raise ValueError("无法确定最后一帧的持续时间。")
    return times, end, (stream["width"], stream["height"])


def render(source, graph, target, *options):
    return subprocess.check_output([
        os.environ.get("MUSE_FFMPEG", "ffmpeg"), "-nostdin", "-v", "error", "-xerror", "-i", source,
        "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough",
        *options, target,
    ], encoding="utf-8")


def review(source, folder, times, end):
    font = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts/consola.ttf"
    fontfile = font.as_posix().replace(":", "\\:")
    font_arg = f"fontfile='{fontfile}':" if font.exists() else "font=monospace:"
    graph = (
        "[0:v:0]setpts=PTS-STARTPTS,split[scan][preview];"
        "[scan]scale=160:-2:flags=area,format=yuv444p,signalstats,"
        "metadata=mode=print:key=lavfi.signalstats.YDIF:file=-,nullsink;"
        "[preview]scale=240:240:force_original_aspect_ratio=decrease:reset_sar=1:flags=lanczos,"
        "pad=240:268:(ow-iw)/2:(240-ih)/2:color=0x181f2a,"
        f"drawtext={font_arg}text='#%{{n}}   %{{pts\\:flt}}s':"
        "x=9:y=248:fontsize=16:fontcolor=white,"
        "tile=6x4:padding=3:margin=3:color=0x334050[out]"
    )
    stats = render(source, graph, folder / "page-%03d.jpg", "-q:v", "2")
    changes = [float(s.split("=")[1]) for s in stats.splitlines()
               if s.startswith("lavfi.signalstats.YDIF=")]
    if len(changes) != len(times) or len(list(folder.glob("page-*.jpg"))) != math.ceil(len(times) / 24):
        raise RuntimeError("预览页或亮度检查未覆盖全部源帧。")
    with (folder / "frames.csv").open("w", encoding="utf-8-sig", newline="") as out:
        table = csv.writer(out)
        table.writerow(["帧号", "起始秒", "持续秒", "与前帧亮度差均值（0–255）", "预览页", "行", "列"])
        for n, (t, next_t) in enumerate(zip(times, times[1:] + [end])):
            table.writerow([n, f"{t:.6f}", f"{next_t-t:.6f}", f"{changes[n]:.4f}" if n else "",
                            f"page-{n//24+1:03d}.jpg", n//6 % 4+1, n%6+1])
    if len(times) > 1:
        peak = max(range(1, len(times)), key=changes.__getitem__)
        print(f"相邻帧亮度差最大处为 #{peak-1} → #{peak}（{times[peak]:.3f} 秒）。请结合画面判断。")


def sticker(source, folder, times, end, size):
    # GIF 的延时单位是百分之一秒。按原片结尾计算最后一帧的延时，避免累计误差。
    count = max(1, round(end * 12))
    downsample = len(times) > count
    if downsample:
        sampling = f"fps=12:round=up,trim=end_frame={count},"
        last_start = (count - 1) / 12
    else:
        sampling = ""
        count, last_start = len(times), times[-1]
    delay = round(end * 100) - round(last_start * 100)
    graph = (
        f"[0:v:0]setpts=PTS-STARTPTS,{sampling}"
        f"scale={size}:{size}:flags=lanczos:force_original_aspect_ratio=decrease:reset_sar=1,"
        f"format=rgba,pad={size}:{size}:(ow-iw)/2:(oh-ih)/2:color=black@0,split[a][b];"
        "[a]palettegen=stats_mode=full:reserve_transparent=1:transparency_color=black[p];"
        "[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle[out]"
    )
    target = folder / f"sticker-{size}.gif"
    render(source, graph, target, "-enc_time_base", "1:100", "-loop", "0", "-final_delay", str(delay))
    actual, duration, dimensions = probe(target)
    if len(actual) != count or dimensions != (size, size) or abs(end - duration) > 0.010001:
        raise RuntimeError(f"GIF 回读异常，实际为 {dimensions}、{len(actual)} 帧、{duration:.3f} 秒。")
    print(f"{target.name}  {len(actual)} 帧，{duration:.2f} 秒，{target.stat().st_size / 1024:.0f} KiB")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="输入视频")
    parser.add_argument("output", type=Path, help="本次审片的输出目录")
    parser.add_argument("--hd", action="store_true", help="同时导出 480 方形 GIF")
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    out = args.output.resolve()
    times, end, size = probe(source)
    print(f"原片 {size[0]}×{size[1]}，{len(times)} 帧，{end:.3f} 秒")
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        folder = Path(tmp)
        review(source, folder, times, end)
        sticker(source, folder, times, end, 240)
        if args.hd:
            sticker(source, folder, times, end, 480)
        for item in folder.iterdir():
            if (out / item.name).exists():
                raise FileExistsError(f"已有同名产物，请为本次审片指定新目录。{out / item.name}")
        for item in folder.iterdir():
            item.rename(out / item.name)
    print(out)


if __name__ == "__main__":
    main()
