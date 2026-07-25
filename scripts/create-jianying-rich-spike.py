"""Create an isolated Jianying compatibility draft with rich timeline content.

This script is intentionally a compatibility-spike helper, not ClipIQ's
production exporter. It requires pyJianYingDraft 0.3.x and never overwrites an
existing project unless --allow-replace is supplied explicitly.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import pyJianYingDraft as draft


def existing_file(value: str) -> Path:
    path = Path(value).expanduser().resolve()
    if not path.is_file():
        raise argparse.ArgumentTypeError(f"文件不存在: {path}")
    return path


def existing_directory(value: str) -> Path:
    path = Path(value).expanduser().resolve()
    if not path.is_dir():
        raise argparse.ArgumentTypeError(f"目录不存在: {path}")
    return path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="生成含视频、双音轨、字幕、转场、标题和 PNG 叠加层的隔离剪映草稿。",
    )
    parser.add_argument("--draft-root", required=True, type=existing_directory)
    parser.add_argument("--project-name", required=True)
    parser.add_argument("--source-a", required=True, type=existing_file)
    parser.add_argument("--source-b", required=True, type=existing_file)
    parser.add_argument("--bgm", required=True, type=existing_file)
    parser.add_argument("--voiceover", required=True, type=existing_file)
    parser.add_argument("--overlay", required=True, type=existing_file)
    parser.add_argument("--allow-replace", action="store_true")
    return parser.parse_args()


def add_video_timeline(
    script: draft.ScriptFile,
    source_a: Path,
    source_b: Path,
) -> tuple[int, list[dict[str, Any]]]:
    first_material = draft.VideoMaterial(str(source_a))
    second_material = draft.VideoMaterial(str(source_b))
    first_duration = min(first_material.duration, draft.tim("3.6s"))
    second_duration = min(second_material.duration, draft.tim("6s"))

    first = draft.VideoSegment(
        first_material,
        draft.Timerange(0, first_duration),
        source_timerange=draft.Timerange(0, first_duration),
        volume=1.0,
    )
    first.add_fade("0.15s", "0.15s")
    first.add_transition(draft.TransitionType.叠化, duration="0.5s")

    second = draft.VideoSegment(
        second_material,
        draft.Timerange(first_duration, second_duration),
        source_timerange=draft.Timerange(0, second_duration),
        volume=1.0,
    )
    second.add_fade("0.15s", "0.4s")

    script.add_segment(first, "main_video")
    script.add_segment(second, "main_video")
    total_duration = first_duration + second_duration
    clips = [
        {
            "path": str(source_a),
            "timelineStartUs": 0,
            "timelineDurationUs": first_duration,
            "sourceStartUs": 0,
        },
        {
            "path": str(source_b),
            "timelineStartUs": first_duration,
            "timelineDurationUs": second_duration,
            "sourceStartUs": 0,
        },
    ]
    return total_duration, clips


def add_audio_timeline(
    script: draft.ScriptFile,
    bgm_path: Path,
    voiceover_path: Path,
    total_duration: int,
) -> dict[str, Any]:
    bgm_material = draft.AudioMaterial(str(bgm_path))
    bgm_duration = min(total_duration, bgm_material.duration)
    bgm = draft.AudioSegment(
        bgm_material,
        draft.Timerange(0, bgm_duration),
        source_timerange=draft.Timerange(0, bgm_duration),
        volume=0.12,
    )
    bgm.add_fade("0.8s", "1s")
    script.add_segment(bgm, "bgm")

    voice_start = draft.tim("0.4s")
    voice_material = draft.AudioMaterial(str(voiceover_path))
    voice_duration = min(voice_material.duration, total_duration - voice_start)
    voiceover = draft.AudioSegment(
        voice_material,
        draft.Timerange(voice_start, voice_duration),
        source_timerange=draft.Timerange(0, voice_duration),
        volume=0.9,
    )
    voiceover.add_fade("0.08s", "0.16s")
    script.add_segment(voiceover, "voiceover")

    return {
        "bgm": {
            "path": str(bgm_path),
            "timelineStartUs": 0,
            "timelineDurationUs": bgm_duration,
            "volume": 0.12,
        },
        "voiceover": {
            "path": str(voiceover_path),
            "timelineStartUs": voice_start,
            "timelineDurationUs": voice_duration,
            "volume": 0.9,
        },
    }


def add_text_timeline(
    script: draft.ScriptFile,
    total_duration: int,
    voiceover_duration: int,
) -> list[dict[str, Any]]:
    title_duration = min(draft.tim("2.8s"), total_duration)
    title = draft.TextSegment(
        "郭庄 · 沿水而行",
        draft.Timerange(draft.tim("0.2s"), title_duration - draft.tim("0.2s")),
        style=draft.TextStyle(
            size=11,
            bold=True,
            color=(1.0, 1.0, 1.0),
            align=1,
        ),
        clip_settings=draft.ClipSettings(transform_y=0.66),
        border=draft.TextBorder(color=(0.05, 0.05, 0.05), width=30),
        shadow=draft.TextShadow(
            alpha=0.65,
            color=(0.0, 0.0, 0.0),
            diffuse=25,
            distance=6,
        ),
    )
    title.add_animation(draft.TextIntro.渐显, duration="0.45s")
    title.add_animation(draft.TextOutro.渐隐, duration="0.4s")
    script.add_segment(title, "title")

    voice_start = draft.tim("0.4s")
    caption = draft.TextSegment(
        "沿着郭庄的水边走一圈，看看今天能遇见什么。",
        draft.Timerange(voice_start, voiceover_duration),
        style=draft.TextStyle(
            size=7.5,
            color=(1.0, 1.0, 1.0),
            align=1,
            auto_wrapping=True,
            max_line_width=0.72,
        ),
        clip_settings=draft.ClipSettings(transform_y=-0.78),
        border=draft.TextBorder(color=(0.0, 0.0, 0.0), width=42),
        background=draft.TextBackground(
            color="#111111",
            alpha=0.5,
            round_radius=0.12,
            height=0.18,
            width=0.22,
        ),
    )
    caption.add_animation(draft.TextIntro.渐显, duration="0.18s")
    caption.add_animation(draft.TextOutro.渐隐, duration="0.18s")
    script.add_segment(caption, "subtitle")

    chapter_start = min(draft.tim("4.2s"), max(0, total_duration - draft.tim("1s")))
    chapter_duration = min(draft.tim("2.2s"), total_duration - chapter_start)
    if chapter_duration > 0:
        chapter = draft.TextSegment(
            "第二段 · 抵达水边",
            draft.Timerange(chapter_start, chapter_duration),
            style=draft.TextStyle(
                size=8.5,
                bold=True,
                color=(1.0, 0.93, 0.65),
                align=1,
            ),
            clip_settings=draft.ClipSettings(transform_y=0.7),
            border=draft.TextBorder(color=(0.05, 0.05, 0.05), width=28),
        )
        chapter.add_animation(draft.TextIntro.渐显, duration="0.25s")
        chapter.add_animation(draft.TextOutro.渐隐, duration="0.25s")
        script.add_segment(chapter, "title")

    return [
        {
            "kind": "title",
            "text": "郭庄 · 沿水而行",
            "timelineStartUs": draft.tim("0.2s"),
            "timelineDurationUs": title_duration - draft.tim("0.2s"),
        },
        {
            "kind": "subtitle",
            "text": "沿着郭庄的水边走一圈，看看今天能遇见什么。",
            "timelineStartUs": voice_start,
            "timelineDurationUs": voiceover_duration,
        },
        {
            "kind": "chapter_title",
            "text": "第二段 · 抵达水边",
            "timelineStartUs": chapter_start,
            "timelineDurationUs": chapter_duration,
        },
    ]


def add_overlay(
    script: draft.ScriptFile,
    overlay_path: Path,
    total_duration: int,
) -> dict[str, Any]:
    start = draft.tim("1.1s")
    duration = min(draft.tim("2.6s"), total_duration - start)
    overlay = draft.VideoSegment(
        str(overlay_path),
        draft.Timerange(start, duration),
        clip_settings=draft.ClipSettings(
            scale_x=0.34,
            scale_y=0.34,
            transform_x=0.68,
            transform_y=0.62,
        ),
    )
    overlay.add_keyframe(draft.KeyframeProperty.uniform_scale, 0, 0.2)
    overlay.add_keyframe(
        draft.KeyframeProperty.uniform_scale,
        min(draft.tim("0.35s"), duration),
        0.34,
    )
    overlay.add_keyframe(
        draft.KeyframeProperty.alpha,
        max(0, duration - draft.tim("0.35s")),
        1.0,
    )
    overlay.add_keyframe(draft.KeyframeProperty.alpha, duration, 0.0)
    script.add_segment(overlay, "overlay")
    return {
        "path": str(overlay_path),
        "timelineStartUs": start,
        "timelineDurationUs": duration,
        "keyframes": ["uniform_scale", "alpha"],
    }


def main() -> None:
    args = parse_args()
    project_name = args.project_name.strip()
    if not project_name:
        raise ValueError("project-name 不能为空")

    folder = draft.DraftFolder(str(args.draft_root))
    script = folder.create_draft(
        project_name,
        3840,
        2160,
        30,
        allow_replace=args.allow_replace,
    )
    script.append_tracks([
        draft.TrackSpec(draft.TrackType.audio, "bgm"),
        draft.TrackSpec(draft.TrackType.audio, "voiceover"),
        draft.TrackSpec(draft.TrackType.video, "main_video"),
        draft.TrackSpec(draft.TrackType.video, "overlay"),
        draft.TrackSpec(draft.TrackType.text, "subtitle"),
        draft.TrackSpec(draft.TrackType.text, "title"),
    ])

    total_duration, clips = add_video_timeline(
        script,
        args.source_a,
        args.source_b,
    )
    audio = add_audio_timeline(
        script,
        args.bgm,
        args.voiceover,
        total_duration,
    )
    text_segments = add_text_timeline(
        script,
        total_duration,
        audio["voiceover"]["timelineDurationUs"],
    )
    overlay = add_overlay(script, args.overlay, total_duration)
    script.save()

    draft_path = args.draft_root / project_name
    result = {
        "projectName": project_name,
        "draftPath": str(draft_path),
        "draftContentPath": str(draft_path / "draft_content.json"),
        "durationUs": total_duration,
        "tracks": [
            "bgm",
            "voiceover",
            "main_video",
            "overlay",
            "subtitle",
            "title",
        ],
        "videoClips": clips,
        "audio": audio,
        "textSegments": text_segments,
        "overlay": overlay,
        "transition": {
            "type": "叠化",
            "durationUs": draft.tim("0.5s"),
            "attachedToVideoClipIndex": 0,
        },
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
