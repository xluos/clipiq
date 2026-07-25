"""Convert a ClipIQ EditPlan into an isolated editable Jianying draft.

The target contract is the plaintext legacy draft accepted and upgraded by
Jianying Pro 11.1.0.14287. The caller owns atomic staging/installation and
must provide a draft root containing no project with the requested name.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import pyJianYingDraft as draft


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="导出 ClipIQ EditPlan 为可编辑剪映草稿")
    parser.add_argument("--plan", required=True, type=Path)
    parser.add_argument("--draft-root", required=True, type=Path)
    parser.add_argument("--project-name", required=True)
    return parser.parse_args()


def positive_int(value: Any, fallback: int = 0) -> int:
    try:
        return max(0, int(round(float(value))))
    except (TypeError, ValueError):
        return fallback


def positive_float(value: Any, fallback: float = 1.0) -> float:
    try:
        parsed = float(value)
        return parsed if parsed > 0 else fallback
    except (TypeError, ValueError):
        return fallback


def clip_settings(value: dict[str, Any] | None) -> draft.ClipSettings:
    transform = value or {}
    return draft.ClipSettings(
        alpha=max(0.0, min(1.0, float(transform.get("opacity", 1.0)))),
        rotation=float(transform.get("rotationDeg", 0.0)),
        scale_x=positive_float(transform.get("scaleX"), 1.0),
        scale_y=positive_float(transform.get("scaleY"), 1.0),
        transform_x=float(transform.get("x", 0.0)),
        transform_y=float(transform.get("y", 0.0)),
    )


def item_timerange(kind: str, item: dict[str, Any]) -> tuple[int, int]:
    if kind == "caption" or kind == "overlay":
        start = positive_int(item.get("startUs"))
        return start, positive_int(item.get("endUs"))
    start = positive_int(item.get("timelineInUs"))
    if kind == "audio":
        duration = (
            positive_int(item.get("sourceOutUs"))
            - positive_int(item.get("sourceInUs"))
        )
    else:
        duration = positive_int(
            (
                positive_int(item.get("sourceOutUs"))
                - positive_int(item.get("sourceInUs"))
            )
            / positive_float(item.get("speed"), 1.0)
        )
    return start, start + max(0, duration)


def assign_lanes(
    kind: str,
    items: list[dict[str, Any]],
) -> tuple[list[tuple[dict[str, Any], int]], int]:
    lane_ends: list[int] = []
    assigned: list[tuple[dict[str, Any], int]] = []
    for item in sorted(items, key=lambda value: item_timerange(kind, value)[0]):
        start, end = item_timerange(kind, item)
        lane = next(
            (index for index, lane_end in enumerate(lane_ends) if start >= lane_end),
            len(lane_ends),
        )
        if lane == len(lane_ends):
            lane_ends.append(end)
        else:
            lane_ends[lane] = end
        assigned.append((item, lane))
    return assigned, max(1, len(lane_ends))


def append_tracks(
    script: draft.ScriptFile,
    plan: dict[str, Any],
) -> dict[str, list[str]]:
    names: dict[str, list[str]] = {}
    specs: list[draft.TrackSpec] = []
    counters = {"video": 0, "audio": 0, "caption": 0, "overlay": 0}
    for track in plan.get("tracks", []):
        kind = str(track.get("kind", ""))
        if kind not in counters:
            continue
        counters[kind] += 1
        _, lane_count = assign_lanes(kind, track.get("items", []))
        lane_names = [
            f"clipiq_{kind}_{counters[kind]}_{lane + 1}"
            for lane in range(lane_count)
        ]
        names[str(track.get("id", lane_names[0]))] = lane_names
        if kind == "video" or kind == "overlay":
            track_type = draft.TrackType.video
        elif kind == "audio":
            track_type = draft.TrackType.audio
        else:
            track_type = draft.TrackType.text
        specs.extend(draft.TrackSpec(track_type, name) for name in lane_names)
    script.append_tracks(specs)
    return names


def add_video_tracks(
    script: draft.ScriptFile,
    plan: dict[str, Any],
    track_names: dict[str, list[str]],
    warnings: list[str],
) -> tuple[int, dict[str, draft.VideoSegment]]:
    count = 0
    by_clip_id: dict[str, draft.VideoSegment] = {}
    material_cache: dict[str, draft.VideoMaterial] = {}
    for track in plan.get("tracks", []):
        if track.get("kind") != "video":
            continue
        track_name = track_names[str(track.get("id"))][0]
        items = sorted(track.get("items", []), key=lambda item: item.get("timelineInUs", 0))
        for item in items:
            source_path = str(Path(item["sourcePath"]).resolve())
            material = material_cache.get(source_path)
            if material is None:
                material = draft.VideoMaterial(source_path)
                material_cache[source_path] = material
            source_start = positive_int(item.get("sourceInUs"))
            source_duration = positive_int(item.get("sourceOutUs")) - source_start
            speed = positive_float(item.get("speed"), 1.0)
            target_duration = positive_int(source_duration / speed)
            if source_duration <= 0 or target_duration <= 0:
                warnings.append(f"跳过无有效时长的视频片段 {item.get('id', '')}")
                continue
            segment = draft.VideoSegment(
                material,
                draft.Timerange(positive_int(item.get("timelineInUs")), target_duration),
                source_timerange=draft.Timerange(source_start, source_duration),
                speed=speed,
                volume=max(0.0, float(item.get("volume", 1.0))),
                clip_settings=clip_settings(item.get("transform")),
            )
            script.add_segment(segment, track_name)
            clip_id = str(item.get("id", ""))
            if clip_id:
                by_clip_id[clip_id] = segment
            if item.get("crop"):
                warnings.append(f"视频片段 {clip_id} 的裁剪参数需在剪映中复核")
            count += 1

    clip_duration_by_id = {
        str(item.get("id")): positive_int(
            (positive_int(item.get("sourceOutUs")) - positive_int(item.get("sourceInUs")))
            / positive_float(item.get("speed"), 1.0)
        )
        for track in plan.get("tracks", [])
        if track.get("kind") == "video"
        for item in track.get("items", [])
    }
    for transition in plan.get("transitions", []):
        transition_type = str(transition.get("type", "cut"))
        duration = positive_int(transition.get("durationUs"))
        from_id = str(transition.get("fromClipId", ""))
        to_id = str(transition.get("toClipId", ""))
        if transition_type == "cut" or duration <= 0 or from_id not in by_clip_id:
            continue
        safe_duration = min(
            duration,
            max(0, clip_duration_by_id.get(from_id, 0) // 2),
            max(0, clip_duration_by_id.get(to_id, 0) // 2),
        )
        if safe_duration <= 0:
            continue
        by_clip_id[from_id].add_transition(
            draft.TransitionType.叠化,
            duration=safe_duration,
        )
        if transition_type not in ("dissolve", "fade"):
            warnings.append(f"转场 {transition.get('id', '')} 已降级为叠化")
    return count, by_clip_id


def add_audio_tracks(
    script: draft.ScriptFile,
    plan: dict[str, Any],
    track_names: dict[str, list[str]],
    warnings: list[str],
) -> int:
    count = 0
    material_cache: dict[str, draft.AudioMaterial] = {}
    for track in plan.get("tracks", []):
        if track.get("kind") != "audio":
            continue
        lane_names = track_names[str(track.get("id"))]
        assigned, _ = assign_lanes("audio", track.get("items", []))
        for item, lane in assigned:
            track_name = lane_names[lane]
            source_value = item.get("sourcePath")
            if not source_value:
                warnings.append(f"音频片段 {item.get('id', '')} 没有可移植文件，已跳过")
                continue
            source_path = str(Path(source_value).resolve())
            material = material_cache.get(source_path)
            if material is None:
                material = draft.AudioMaterial(source_path)
                material_cache[source_path] = material
            source_start = positive_int(item.get("sourceInUs"))
            source_duration = positive_int(item.get("sourceOutUs")) - source_start
            if source_duration <= 0:
                warnings.append(f"跳过无有效时长的音频片段 {item.get('id', '')}")
                continue
            segment = draft.AudioSegment(
                material,
                draft.Timerange(positive_int(item.get("timelineInUs")), source_duration),
                source_timerange=draft.Timerange(source_start, source_duration),
                volume=max(0.0, float(item.get("volume", 1.0))),
            )
            fade_in = positive_int(item.get("fadeInUs"))
            fade_out = positive_int(item.get("fadeOutUs"))
            if fade_in > 0 or fade_out > 0:
                segment.add_fade(fade_in, fade_out)
            script.add_segment(segment, track_name)
            count += 1
    return count


def add_caption_tracks(
    script: draft.ScriptFile,
    plan: dict[str, Any],
    track_names: dict[str, list[str]],
) -> int:
    count = 0
    for track in plan.get("tracks", []):
        if track.get("kind") != "caption":
            continue
        lane_names = track_names[str(track.get("id"))]
        assigned, _ = assign_lanes("caption", track.get("items", []))
        for item, lane in assigned:
            track_name = lane_names[lane]
            start = positive_int(item.get("startUs"))
            duration = positive_int(item.get("endUs")) - start
            text = str(item.get("text", "")).strip()
            if duration <= 0 or not text:
                continue
            segment = draft.TextSegment(
                text,
                draft.Timerange(start, duration),
                style=draft.TextStyle(
                    size=7.5,
                    color=(1.0, 1.0, 1.0),
                    align=1,
                    auto_wrapping=True,
                    max_line_width=0.78,
                ),
                clip_settings=draft.ClipSettings(transform_y=-0.78),
                border=draft.TextBorder(color=(0.0, 0.0, 0.0), width=40),
                shadow=draft.TextShadow(
                    alpha=0.5,
                    color=(0.0, 0.0, 0.0),
                    diffuse=18,
                    distance=4,
                ),
            )
            script.add_segment(segment, track_name)
            count += 1
    return count


def add_overlay_tracks(
    script: draft.ScriptFile,
    plan: dict[str, Any],
    track_names: dict[str, list[str]],
    warnings: list[str],
) -> int:
    count = 0
    for track in plan.get("tracks", []):
        if track.get("kind") != "overlay":
            continue
        lane_names = track_names[str(track.get("id"))]
        assigned, _ = assign_lanes("overlay", track.get("items", []))
        for item, lane in assigned:
            track_name = lane_names[lane]
            start = positive_int(item.get("startUs"))
            duration = positive_int(item.get("endUs")) - start
            if duration <= 0:
                continue
            if item.get("kind") == "text" and str(item.get("text", "")).strip():
                segment = draft.TextSegment(
                    str(item["text"]).strip(),
                    draft.Timerange(start, duration),
                    style=draft.TextStyle(
                        size=9,
                        bold=True,
                        color=(1.0, 1.0, 1.0),
                        align=1,
                    ),
                    clip_settings=clip_settings(item.get("transform")),
                    border=draft.TextBorder(color=(0.05, 0.05, 0.05), width=30),
                )
            elif item.get("assetPath"):
                segment = draft.VideoSegment(
                    str(Path(item["assetPath"]).resolve()),
                    draft.Timerange(start, duration),
                    clip_settings=clip_settings(item.get("transform")),
                )
            else:
                warnings.append(f"叠加项 {item.get('id', '')} 没有可导出的内容")
                continue
            script.add_segment(segment, track_name)
            count += 1
    return count


def main() -> None:
    args = parse_args()
    plan_path = args.plan.expanduser().resolve()
    draft_root = args.draft_root.expanduser().resolve()
    project_name = args.project_name.strip()
    if not plan_path.is_file():
        raise FileNotFoundError(f"EditPlan 文件不存在: {plan_path}")
    if not draft_root.is_dir():
        raise NotADirectoryError(f"草稿根目录不存在: {draft_root}")
    if not project_name:
        raise ValueError("project-name 不能为空")

    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    canvas = plan.get("canvas") or {}
    width = positive_int(canvas.get("width"), 1920)
    height = positive_int(canvas.get("height"), 1080)
    fps = max(1, min(60, positive_int(canvas.get("fps"), 30)))

    folder = draft.DraftFolder(str(draft_root))
    script = folder.create_draft(
        project_name,
        width,
        height,
        fps,
        allow_replace=False,
    )
    track_names = append_tracks(script, plan)
    warnings: list[str] = []
    video_count, _ = add_video_tracks(script, plan, track_names, warnings)
    audio_count = add_audio_tracks(script, plan, track_names, warnings)
    caption_count = add_caption_tracks(script, plan, track_names)
    overlay_count = add_overlay_tracks(script, plan, track_names, warnings)
    script.save()

    draft_path = draft_root / project_name
    draft_content_path = draft_path / "draft_content.json"
    draft_content = json.loads(draft_content_path.read_text(encoding="utf-8"))
    result = {
        "projectName": project_name,
        "draftPath": str(draft_path),
        "draftContentPath": str(draft_content_path),
        "planId": str(plan.get("id", "")),
        "durationUs": positive_int(plan.get("actualDurationUs")),
        "width": width,
        "height": height,
        "fps": fps,
        "trackCount": len(draft_content.get("tracks", [])),
        "videoClipCount": video_count,
        "audioClipCount": audio_count,
        "captionCount": caption_count,
        "overlayCount": overlay_count,
        "warnings": warnings,
    }
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
