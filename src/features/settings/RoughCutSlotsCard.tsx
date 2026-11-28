import { PipelineRow, type PipelineStage, type SlotMeta } from "../../components/PipelineSlotPicker";
import { useConfigStore } from "../../stores/config";
import type { SlotAssignment, TaskSlotKey } from "../../types";

const ROUGHCUT_STAGES: PipelineStage[] = [
  {
    num: "01",
    title: "视觉理解（Flash 档）",
    badges: ["flash · vision"],
    desc: "高并发理解素材画面与自然语义分段，推荐 Qwen3-VL-Flash 或 GPT-4.1 Mini。",
    slot: "simple_vision",
  },
  {
    num: "02",
    title: "剪辑规划（强推理档）",
    badges: ["strong · text"],
    desc: "全局筛选多素材并生成自由剪辑方案，推荐 Qwen3-Max / Qwen-Plus / Claude / GPT-4.1。",
    slot: "complex_text",
    isKey: true,
  },
  {
    num: "03",
    title: "字幕识别",
    badges: ["local whisper"],
    desc: "本地 Whisper 提取词级时间戳字幕，用于口播对齐与防截断。",
    slot: "__audio__",
  },
];

const ROUGHCUT_METAS: Record<string, SlotMeta> = {
  simple_vision: {
    key: "simple_vision",
    label: "视觉理解（Flash 档）",
    difficulty: "simple",
    axis: "vision",
    hint: "高并发素材理解",
    used: true,
  },
  complex_text: {
    key: "complex_text",
    label: "剪辑规划（强推理档）",
    difficulty: "complex",
    axis: "text",
    hint: "全局叙事规划与粗剪",
    used: true,
  },
  __audio__: {
    key: "__audio__" as unknown as TaskSlotKey,
    label: "字幕识别",
    difficulty: "simple",
    axis: "text",
    hint: "本地 Whisper ASR",
    used: true,
  },
};

type RoughCutSlotsCardProps = {
  readyLocalIds: Set<string>;
  readyWhisperIds: Set<string>;
};

export function RoughCutSlotsCard({
  readyLocalIds,
  readyWhisperIds,
}: RoughCutSlotsCardProps) {
  const providers = useConfigStore((state) => state.providers);
  const taskSlots = useConfigStore((state) => state.taskSlots);
  const audioSlot = useConfigStore((state) => state.audioSlot);
  const setTaskSlot = useConfigStore((state) => state.setTaskSlot);
  const setAudioSlot = useConfigStore((state) => state.setAudioSlot);

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">智能粗剪</h3>
        <p className="text-[12.5px] text-slate-500 dark:text-slate-400">
          云边协同粗剪使用两个云端模型角色与本地 Whisper 字幕识别。
        </p>
      </div>
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] overflow-hidden">
        {ROUGHCUT_STAGES.map((stage, idx) => {
          const isAudio = stage.slot === "__audio__";
          const assignment: SlotAssignment = isAudio
            ? audioSlot
            : taskSlots[stage.slot as TaskSlotKey];
          const onChange = (next: SlotAssignment) => {
            if (isAudio) setAudioSlot(next);
            else setTaskSlot(stage.slot as TaskSlotKey, next);
          };
          return (
            <PipelineRow
              key={stage.slot}
              stage={stage}
              isFirst={idx === 0}
              providers={providers}
              meta={ROUGHCUT_METAS[stage.slot]}
              assignment={assignment}
              onChange={onChange}
              audioMode={isAudio}
              readyLocalIds={readyLocalIds}
              readyWhisperIds={readyWhisperIds}
            />
          );
        })}
      </div>
    </div>
  );
}
