import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

type ReviewedCaption = {
  fromMs: number;
  toMs: number;
  text: string;
};

type ReviewedClip = {
  clipIndex: number;
  captions: ReviewedCaption[];
};

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredOption(name: string): string {
  const value = option(name)?.trim();
  if (!value) throw new Error(`缺少参数 ${name}`);
  return value;
}

function jsonContent(value: string): string {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced?.[1] || trimmed;
}

function normalizedText(value: string): string {
  return value.normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "");
}

async function main(): Promise<void> {
  const transcriptDir = path.resolve(requiredOption("--transcript-dir"));
  const outputPath = path.resolve(requiredOption("--output"));
  const providerId = requiredOption("--provider-id");
  const model = requiredOption("--model");
  const configPath = path.resolve(
    option("--config")
      || path.join(
        process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
        "clipiq",
        "config.json",
      ),
  );
  const config = JSON.parse(await fs.readFile(configPath, "utf8")) as {
    providers?: Array<{
      id?: string;
      baseUrl?: string;
      apiKeyRef?: string;
    }>;
  };
  const provider = config.providers?.find((item) => item.id === providerId);
  if (!provider?.baseUrl || !provider.apiKeyRef) {
    throw new Error(`供应商不可用：${providerId}`);
  }

  const names = (await fs.readdir(transcriptDir))
    .filter((name) => /^clip-\d+\.wav\.json$/i.test(name))
    .sort((left, right) => left.localeCompare(right));
  if (names.length === 0) throw new Error("没有找到 Whisper clip JSON");
  const clips = await Promise.all(names.map(async (name) => {
    const clipIndex = Number(name.match(/\d+/)?.[0]);
    const parsed = JSON.parse(
      await fs.readFile(path.join(transcriptDir, name), "utf8"),
    ) as {
      transcription?: Array<{
        offsets?: { from?: number; to?: number };
        text?: string;
      }>;
    };
    return {
      clipIndex,
      segments: (parsed.transcription || []).flatMap((segment) => {
        const fromMs = Number(segment.offsets?.from);
        const toMs = Number(segment.offsets?.to);
        const text = String(segment.text || "").trim();
        return Number.isFinite(fromMs)
          && Number.isFinite(toMs)
          && toMs > fromMs
          && text
          ? [{ fromMs, toMs, text }]
          : [];
      }),
    };
  }));
  const prompt = [
    "你是中文视频字幕复审员。",
    "输入是杭州郭庄一日出行 vlog 按剪辑片段独立运行 Whisper Large V3 Turbo 得到的转写。",
    "只根据转写修正明显同音字和标点；删除纯语气词、明显噪声、无意义重复和无法判断的乱码。",
    "语境词可校正为：小杨、旗袍照、郭庄、妆发、妆造、杭州小苏州、坐地铁。",
    "可确认的短语包括：头发怎么这样子、果断选择、出发郭庄拍照咯、天空格外地蓝。",
    "若不同且不相邻的片段出现完全相同的长句，视为背景声或幻听并删除，除非上下文明确证明重复说过。",
    "严禁添加转写里没有说出的叙述，严禁为了故事完整编造字幕。",
    "可合并同一片段内相邻句，但 fromMs 取第一句、toMs 取最后一句。",
    `只返回 JSON：{"clips":[{"clipIndex":1,"captions":[{"fromMs":0,"toMs":1000,"text":"字幕"}]}]}`,
    `必须返回 ${clips.length} 个 clipIndex；无字幕时 captions 为空。`,
    `输入：${JSON.stringify(clips)}`,
  ].join("\n");
  const response = await fetch(
    `${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${provider.apiKeyRef}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
        response_format: { type: "json_object" },
      }),
    },
  );
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`字幕复审请求失败（HTTP ${response.status}）：${responseText.slice(0, 300)}`);
  }
  const envelope = JSON.parse(responseText) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const reviewed = JSON.parse(
    jsonContent(String(envelope.choices?.[0]?.message?.content || "")),
  ) as { clips?: ReviewedClip[] };
  const reviewedByIndex = new Map(
    (reviewed.clips || []).map((clip) => [clip.clipIndex, clip]),
  );
  const normalizedClips = clips.map(({ clipIndex }) => {
    const reviewedClip = reviewedByIndex.get(clipIndex);
    return {
      clipIndex,
      captions: (reviewedClip?.captions || []).flatMap((caption) => {
        const fromMs = Math.max(0, Math.round(Number(caption.fromMs)));
        const toMs = Math.max(0, Math.round(Number(caption.toMs)));
        const text = String(caption.text || "").trim();
        return toMs > fromMs && text ? [{ fromMs, toMs, text }] : [];
      }),
    };
  });
  const occurrences = new Map<string, Set<number>>();
  for (const clip of normalizedClips) {
    for (const caption of clip.captions) {
      const key = normalizedText(caption.text);
      if (key.length < 4) continue;
      const indexes = occurrences.get(key) || new Set<number>();
      indexes.add(clip.clipIndex);
      occurrences.set(key, indexes);
    }
  }
  for (const clip of normalizedClips) {
    clip.captions = clip.captions.filter((caption) => {
      const key = normalizedText(caption.text);
      if (/^(好|嗯|啊|哦|耶)$/u.test(key)) return false;
      if ((occurrences.get(key)?.size || 0) > 1) return false;
      const adjacent = normalizedClips.find((candidate) =>
        Math.abs(candidate.clipIndex - clip.clipIndex) === 1
        && candidate.captions.some((item) => {
          const candidateKey = normalizedText(item.text);
          return candidateKey.length > key.length && candidateKey.includes(key);
        }));
      return !adjacent;
    });
  }
  const normalized = {
    version: 1,
    source: "whisper-large-v3-turbo+llm-review",
    clips: normalizedClips,
  };
  await fs.writeFile(outputPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify({
    outputPath,
    clipCount: normalized.clips.length,
    captionCount: normalized.clips.reduce(
      (total, clip) => total + clip.captions.length,
      0,
    ),
  }, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exitCode = 1;
});
