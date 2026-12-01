"""Convert a ClipIQ EditPlan into an isolated editable Jianying draft.

The target contract is the plaintext legacy draft accepted and upgraded by
Jianying Pro 11.1.0.14287. Supports multi-lane video (A-roll + B-roll cutaways),
Vlog transitions, motion scale keyframes (Ken Burns / punch-in), entry animations,
styled titles/chapter capsules with text animations, audio volume ducking keyframes,
and optional atmospheric scene effects.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import pyJianYingDraft as draft


TRANSITION_BY_TYPE: dict[str, str] = {
    "dissolve": "叠化",
    "fade": "闪黑",
    "slide": "横向滑动",
    "flash_white": "闪白",
    "zoom_in": "溶解推进",
    "whip_pan": "横向模糊",
    "film_burn": "胶片闪光",
    "glitch": "信号故障",
}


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


def overlay_clip_settings(value: dict[str, Any] | None) -> draft.ClipSettings:
    """Convert normalized [0, 1] ClipIQ overlay coordinates to Jianying [-1, 1] NDC."""
    transform = value or {}
    raw_x = float(transform.get("x", 0.5))
    raw_y = float(transform.get("y", 0.5))
    ndc_x = max(-0.92, min(0.92, (raw_x - 0.5) * 2.0))
    ndc_y = max(-0.92, min(0.92, (0.5 - raw_y) * 2.0))
    return draft.ClipSettings(
        alpha=max(0.0, min(1.0, float(transform.get("opacity", 1.0)))),
        rotation=float(transform.get("rotationDeg", 0.0)),
        scale_x=positive_float(transform.get("scaleX"), 1.0),
        scale_y=positive_float(transform.get("scaleY"), 1.0),
        transform_x=ndc_x,
        transform_y=ndc_y,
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
        if kind == "video" and track.get("role") != "broll":
            # Primary video track stays on a single main track so Jianying transitions work cleanly
            lane_count = 1
        else:
            _, lane_count = assign_lanes(kind, track.get("items", []))
        lane_names = [
            f"clipiq_{kind}_{counters[kind]}_{lane + 1}"
            for lane in range(lane_count)
        ]
        names[str(track.get("id", lane_names[0]))] = lane_names
        if kind == "video":
            track_type = draft.TrackType.video
        elif kind == "audio":
            track_type = draft.TrackType.audio
        elif kind == "overlay":
            has_media_overlay = any(
                item.get("kind") != "text" and item.get("assetPath")
                for item in track.get("items", [])
            )
            track_type = draft.TrackType.video if has_media_overlay else draft.TrackType.text
        else:
            track_type = draft.TrackType.text
        specs.extend(draft.TrackSpec(track_type, name) for name in lane_names)

    scene_effects = plan.get("sceneEffects") or []
    if isinstance(scene_effects, list) and len(scene_effects) > 0:
        effect_track_Type = getattr(draft.TrackType, "effect", None)
        if effect_track_Type is not None:
            specs.append(draft.TrackSpec(effect_track_Type, "clipiq_effect_1"))
            names["__scene_effects__"] = ["clipiq_effect_1"]

    script.append_tracks(specs)
    return names


def resolve_transition_enum(transition: dict[str, Any]) -> Any:
    explicit_name = str(transition.get("jianyingTransitionName") or "").strip()
    if explicit_name and hasattr(draft.TransitionType, explicit_name):
        return getattr(draft.TransitionType, explicit_name)
    t_type = str(transition.get("type", "cut")).strip()
    mapped_name = TRANSITION_BY_TYPE.get(t_type, "叠化")
    if hasattr(draft.TransitionType, mapped_name):
        return getattr(draft.TransitionType, mapped_name)
    return draft.TransitionType.叠化


def apply_video_craft(
    segment: draft.VideoSegment,
    item: dict[str, Any],
    target_duration: int,
    warnings: list[str],
) -> None:
    # 1. Motion keyframes (Ken Burns subtle push/pull)
    keyframes = item.get("motionKeyframes")
    if isinstance(keyframes, list) and len(keyframes) >= 2 and hasattr(draft, "KeyframeProperty"):
        kp = draft.KeyframeProperty
        scale_prop = getattr(kp, "uniform_scale", getattr(kp, "scale_x", None))
        if scale_prop is not None:
            for kf in keyframes:
                if not isinstance(kf, dict):
                    continue
                ratio = max(0.0, min(1.0, float(kf.get("offsetRatio", 0.0))))
                scale = positive_float(kf.get("scale"), 1.0)
                offset_us = max(0, min(target_duration, int(round(ratio * target_duration))))
                try:
                    segment.add_keyframe(scale_prop, offset_us, scale)
                except Exception as exc:
                    warnings.append(f"片段 {item.get('id', '')} 关键帧跳过: {exc}")
                    break

    # 2. Entry animation (e.g. Cold Open punch)
    entry_anim = str(item.get("entryAnimation") or "").strip()
    if entry_anim and hasattr(draft, "IntroType") and hasattr(draft.IntroType, entry_anim):
        try:
            segment.add_animation(getattr(draft.IntroType, entry_anim))
        except Exception:
            pass


def add_video_tracks(
    script: draft.ScriptFile,
    plan: dict[str, Any],
    track_names: dict[str, list[str]],
    warnings: list[str],
) -> tuple[int, dict[str, draft.VideoSegment]]:
    count = 0
    by_clip_id: dict[str, draft.VideoSegment] = {}
    material_cache: dict[str, draft.VideoMaterial] = {}
    clip_duration_by_id: dict[str, int] = {}

    for track in plan.get("tracks", []):
        if track.get("kind") != "video":
            continue
        is_broll = track.get("role") == "broll"
        lane_names = track_names[str(track.get("id"))]
        raw_items = sorted(track.get("items", []), key=lambda item: item.get("timelineInUs", 0))

        # Build transition overlap lookup for primary track so adjacent segments never collide in Jianying
        overlap_before_by_id: dict[str, int] = {}
        if not is_broll:
            for transition in plan.get("transitions", []):
                t_type = str(transition.get("type", "cut"))
                dur = positive_int(transition.get("durationUs"))
                to_id = str(transition.get("toClipId", ""))
                if t_type != "cut" and dur > 0 and to_id:
                    overlap_before_by_id[to_id] = dur

        cursor_us = 0
        for idx, item in enumerate(raw_items):
            source_path = str(Path(item["sourcePath"]).resolve())
            material = material_cache.get(source_path)
            if material is None:
                material = draft.VideoMaterial(source_path)
                material_cache[source_path] = material
            source_start = positive_int(item.get("sourceInUs"))
            source_duration = positive_int(item.get("sourceOutUs")) - source_start
            mat_duration = getattr(material, "duration", None)
            if isinstance(mat_duration, (int, float)) and mat_duration > 0:
                max_avail = int(mat_duration) - source_start
                if max_avail <= 0:
                    warnings.append(f"跳过起始时间超出素材时长的视频片段 {item.get('id', '')}")
                    continue
                if source_duration > max_avail:
                    source_duration = max_avail
            speed = positive_float(item.get("speed"), 1.0)
            target_duration = positive_int(source_duration / speed)
            if source_duration <= 0 or target_duration <= 0:
                warnings.append(f"跳过无有效时长的视频片段 {item.get('id', '')}")
                continue

            clip_id = str(item.get("id", ""))
            if is_broll:
                timeline_in = positive_int(item.get("timelineInUs"))
                track_name = lane_names[min(idx, len(lane_names) - 1)] if len(lane_names) > 1 else lane_names[0]
            else:
                # In Jianying's single main track, segments sit back-to-back and transitions attach onto segment[i]
                timeline_in = cursor_us if idx > 0 else positive_int(item.get("timelineInUs"))
                cursor_us = timeline_in + target_duration
                track_name = lane_names[0]

            segment = draft.VideoSegment(
                material,
                draft.Timerange(timeline_in, target_duration),
                source_timerange=draft.Timerange(source_start, source_duration),
                speed=speed,
                volume=0.0 if is_broll else max(0.0, float(item.get("volume", 1.0))),
                clip_settings=clip_settings(item.get("transform")),
            )
            apply_video_craft(segment, item, target_duration, warnings)
            script.add_segment(segment, track_name)
            if clip_id:
                by_clip_id[clip_id] = segment
                clip_duration_by_id[clip_id] = target_duration
            if item.get("crop"):
                warnings.append(f"视频片段 {clip_id} 的裁剪参数需在剪映中复核")
            count += 1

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
        trans_enum = resolve_transition_enum(transition)
        try:
            by_clip_id[from_id].add_transition(trans_enum, duration=safe_duration)
        except Exception:
            by_clip_id[from_id].add_transition(draft.TransitionType.叠化, duration=safe_duration)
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
            mat_duration = getattr(material, "duration", None)
            if isinstance(mat_duration, (int, float)) and mat_duration > 0:
                max_avail = int(mat_duration) - source_start
                if max_avail <= 0:
                    warnings.append(f"跳过起始时间超出素材时长的音频片段 {item.get('id', '')}")
                    continue
                if source_duration > max_avail:
                    source_duration = max_avail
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

            # Apply smooth speech-ducking volume keyframes if provided
            vol_kfs = item.get("volumeKeyframes")
            if isinstance(vol_kfs, list) and hasattr(segment, "add_keyframe"):
                for kf in vol_kfs:
                    if not isinstance(kf, dict):
                        continue
                    offset_us = max(0, min(source_duration, positive_int(kf.get("offsetUs"))))
                    vol = max(0.0, min(2.0, float(kf.get("volume", 0.5))))
                    try:
                        segment.add_keyframe(offset_us, vol)
                    except Exception:
                        break

            script.add_segment(segment, track_name)
            count += 1
    return count


def resolve_free_font(candidates: list[str]) -> Any:
    font_cls = getattr(draft, "FontType", None)
    if font_cls is None:
        return None
    for name in candidates:
        attr = getattr(font_cls, name, None)
        if attr is not None and not getattr(getattr(attr, "value", None), "is_vip", False):
            return attr
    return None


def add_caption_tracks(
    script: draft.ScriptFile,
    plan: dict[str, Any],
    track_names: dict[str, list[str]],
) -> int:
    count = 0
    caption_font = resolve_free_font(["抖音美好体", "HarmonyOS_Sans_SC_Medium", "SourceHanSansCN_Medium"])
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
                font=caption_font,
                style=draft.TextStyle(
                    size=7.0,
                    color=(1.0, 1.0, 1.0),
                    align=1,
                    auto_wrapping=True,
                    max_line_width=0.78,
                ),
                clip_settings=draft.ClipSettings(transform_y=-0.78),
                border=draft.TextBorder(color=(0.06, 0.06, 0.08), width=34),
                shadow=draft.TextShadow(
                    alpha=0.45,
                    color=(0.0, 0.0, 0.0),
                    diffuse=16,
                    distance=3,
                ),
            )
            script.add_segment(segment, track_name)
            count += 1
    return count


def build_styled_text_overlay(
    item: dict[str, Any],
    start: int,
    duration: int,
) -> draft.TextSegment:
    text = str(item["text"]).strip()
    preset = str(item.get("textStylePreset") or "").strip()
    settings = overlay_clip_settings(item.get("transform"))

    if preset == "chapter_capsule":
        font = resolve_free_font(["得意黑", "HarmonyOS_Sans_SC_Bold", "优设标题圆"])
        bg_kwargs: dict[str, Any] = {"color": "#16181D", "alpha": 0.56, "round_radius": 0.35}
        bg = draft.TextBackground(**bg_kwargs) if hasattr(draft, "TextBackground") else None
        seg = draft.TextSegment(
            text,
            draft.Timerange(start, duration),
            font=font,
            style=draft.TextStyle(
                size=6.2,
                bold=True,
                color=(0.98, 0.98, 0.99),
                align=0,
            ),
            clip_settings=settings,
            background=bg,
        )
    elif preset == "punch_handwriting":
        font = resolve_free_font(["飒爽手写", "默陌手写", "仓耳小丸子"])
        seg = draft.TextSegment(
            text,
            draft.Timerange(start, duration),
            font=font,
            style=draft.TextStyle(
                size=9.6,
                bold=True,
                color=(1.0, 0.94, 0.42),
                align=1,
            ),
            clip_settings=settings,
            border=draft.TextBorder(color=(0.16, 0.10, 0.08), width=42),
            shadow=draft.TextShadow(alpha=0.55, color=(0.0, 0.0, 0.0), diffuse=18, distance=5),
        )
    elif preset == "punch_bold_pop":
        font = resolve_free_font(["抖音美好体", "优设标题黑", "站酷酷黑体"])
        seg = draft.TextSegment(
            text,
            draft.Timerange(start, duration),
            font=font,
            style=draft.TextStyle(
                size=9.2,
                bold=True,
                color=(1.0, 0.99, 0.96),
                align=1,
            ),
            clip_settings=settings,
            border=draft.TextBorder(color=(0.90, 0.34, 0.24), width=44),
            shadow=draft.TextShadow(alpha=0.50, color=(0.12, 0.04, 0.03), diffuse=20, distance=5),
        )
    elif preset == "punch_editorial":
        font = resolve_free_font(["LXGWWenKai_Bold", "思源粗宋", "SourceHanSerifCN_Bold"])
        seg = draft.TextSegment(
            text,
            draft.Timerange(start, duration),
            font=font,
            style=draft.TextStyle(
                size=8.8,
                bold=True,
                color=(0.99, 0.98, 0.94),
                align=1,
            ),
            clip_settings=settings,
            border=draft.TextBorder(color=(0.10, 0.11, 0.14), width=32),
            shadow=draft.TextShadow(alpha=0.60, color=(0.0, 0.0, 0.0), diffuse=22, distance=4),
        )
    elif preset == "punch_mint":
        font = resolve_free_font(["站酷仓耳渔阳体_W04", "优设标题圆", "抖音美好体"])
        seg = draft.TextSegment(
            text,
            draft.Timerange(start, duration),
            font=font,
            style=draft.TextStyle(
                size=8.8,
                bold=True,
                color=(0.74, 0.98, 0.90),
                align=1,
            ),
            clip_settings=settings,
            border=draft.TextBorder(color=(0.08, 0.18, 0.20), width=40),
            shadow=draft.TextShadow(alpha=0.50, color=(0.0, 0.0, 0.0), diffuse=18, distance=4),
        )
    else:
        font = resolve_free_font(["抖音美好体", "HarmonyOS_Sans_SC_Bold"])
        seg = draft.TextSegment(
            text,
            draft.Timerange(start, duration),
            font=font,
            style=draft.TextStyle(
                size=8.8,
                bold=True,
                color=(1.0, 0.96, 0.62),
                align=1,
            ),
            clip_settings=settings,
            border=draft.TextBorder(color=(0.08, 0.08, 0.10), width=38),
            shadow=draft.TextShadow(alpha=0.50, color=(0.0, 0.0, 0.0), diffuse=18, distance=4),
        )

    intro_name = str(item.get("jianyingIntro") or "").strip()
    if intro_name and hasattr(draft, "TextIntro") and hasattr(draft.TextIntro, intro_name):
        try:
            seg.add_animation(getattr(draft.TextIntro, intro_name))
        except Exception:
            pass
    elif hasattr(draft, "TextIntro") and hasattr(draft.TextIntro, "弹入"):
        try:
            seg.add_animation(draft.TextIntro.弹入)
        except Exception:
            pass

    outro_name = str(item.get("jianyingOutro") or "").strip()
    if outro_name and hasattr(draft, "TextOutro") and hasattr(draft.TextOutro, outro_name):
        try:
            seg.add_animation(getattr(draft.TextOutro, outro_name))
        except Exception:
            pass
    return seg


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
                segment = build_styled_text_overlay(item, start, duration)
            elif item.get("assetPath"):
                segment = draft.VideoSegment(
                    str(Path(item["assetPath"]).resolve()),
                    draft.Timerange(start, duration),
                    clip_settings=overlay_clip_settings(item.get("transform")),
                )
            else:
                warnings.append(f"叠加项 {item.get('id', '')} 没有可导出的内容")
                continue
            script.add_segment(segment, track_name)
            count += 1
    return count


def add_scene_effect_tracks(
    script: draft.ScriptFile,
    plan: dict[str, Any],
    track_names: dict[str, list[str]],
    warnings: list[str],
) -> int:
    effect_lanes = track_names.get("__scene_effects__")
    if not effect_lanes or not hasattr(draft, "VideoSceneEffectType") or not hasattr(script, "add_effect"):
        return 0
    track_name = effect_lanes[0]
    count = 0
    last_end = 0
    for fx in sorted(plan.get("sceneEffects") or [], key=lambda x: positive_int(x.get("startUs"))):
        start = positive_int(fx.get("startUs"))
        end = positive_int(fx.get("endUs"))
        if end <= start or start < last_end:
            continue
        fx_name = str(fx.get("jianyingEffectName") or "").strip()
        if not fx_name or not hasattr(draft.VideoSceneEffectType, fx_name):
            continue
        try:
            script.add_effect(
                getattr(draft.VideoSceneEffectType, fx_name),
                draft.Timerange(start, end - start),
                track_name=track_name,
            )
            last_end = end
            count += 1
        except Exception as exc:
            warnings.append(f"场景特效 {fx_name} 跳过: {exc}")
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
    add_scene_effect_tracks(script, plan, track_names, warnings)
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
