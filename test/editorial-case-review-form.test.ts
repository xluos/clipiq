import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import {
  buildEditorialCaseAuthoringPacket,
  digestEditorialCaseAuthoringFrozenSelection,
  type EditorialCaseAuthoringPacket,
} from "../electron/editorial/editorial-case-authoring";
import {
  buildEditorialCaseReviewFormBootstrap,
  EDITORIAL_CASE_REVIEW_FORM_SCHEMA,
} from "../electron/editorial/editorial-case-review-form";
import {
  renderEditorialReviewFormHtml,
  runGenerateEditorialReviewFormCli,
  type EditorialReviewFormAssets,
} from "../scripts/generate-editorial-review-form";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const sha = (character: string): string => character.repeat(64);
const fixtureMediaBytes = Buffer.alloc(1_000);
const fixtureMediaSha256 = createHash("sha256")
  .update(fixtureMediaBytes)
  .digest("hex");

function jsonSha(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

async function assets(): Promise<EditorialReviewFormAssets> {
  const directory = path.join(ROOT, "scripts", "editorial-review-form");
  const [template, style, runtime] = await Promise.all([
    readFile(path.join(directory, "template.html"), "utf8"),
    readFile(path.join(directory, "styles.css"), "utf8"),
    readFile(path.join(directory, "runtime.js"), "utf8"),
  ]);
  return { template, style, runtime };
}

async function packetFixture(
  machineEventName = "步道入口到第一处观景点",
): Promise<EditorialCaseAuthoringPacket> {
  const candidatePool = [
    {
      split: "dev",
      group: "dev-friendly-form-v1",
      materialKey: "dev-material-1",
      file: "素材 01.mp4",
      durationSec: 60,
      sizeBytes: 1_000,
      width: 3840,
      height: 2160,
      fps: 30,
      codec: "hevc",
      bitDepth: 10,
      audioChannels: 2,
      storageClass: "local_ssd",
      frameReviewed: true,
      reviewStatus: "machine_assisted_draft",
      machineEventName,
      machineStoryRoles: ["setup", "action", "ending"],
      machineRanges: [
        {
          id: "machine-range-setup",
          startSec: 1,
          endSec: 4,
          description: "建立地点",
        },
        {
          id: "machine-range-delete",
          startSec: 4,
          endSec: 6,
          description: "重复画面",
        },
      ],
    },
    {
      split: "holdout",
      group: "sealed-synthetic",
      materialKey: "sealed-synthetic-1",
      file: "sealed-synthetic.mp4",
      durationSec: 10,
      sizeBytes: 2_000,
      width: 1920,
      height: 1080,
      fps: 30,
      codec: "h264",
      bitDepth: 8,
      audioChannels: 2,
      storageClass: "unknown",
      frameReviewed: false,
      reviewStatus: "sealed_holdout",
      machineEventName: null,
      machineStoryRoles: [],
    },
  ];
  const mediaDigestMap = [
    {
      materialKey: "dev-material-1",
      file: "素材 01.mp4",
      sizeBytes: 1_000,
      sha256: fixtureMediaSha256,
    },
    {
      materialKey: "sealed-synthetic-1",
      file: "sealed-synthetic.mp4",
      sizeBytes: 2_000,
      sha256: sha("b"),
    },
  ];
  const selection = {
    schemaVersion: "clipiq.editorial-candidate-selection/v2",
    status: "machine_assisted_draft",
    createdAt: "2026-07-27",
    selectionDigestSha256: jsonSha(candidatePool),
    digestScope: "SHA256(JSON.stringify(parsed candidate-pool.json))",
    mediaDigestMapSha256: jsonSha(
      [...mediaDigestMap].sort((left, right) =>
        left.materialKey.localeCompare(right.materialKey)),
    ),
    mediaDigestScope: "materialKey-sorted parsed media digest map",
    roots: {
      wuchaoshan: "C:\\synthetic\\dev",
      guozhuang: "C:\\synthetic\\other",
      dali: "C:\\synthetic\\stress",
    },
    counts: { dev: 1, holdout: 1, total: 2 },
    workload: {
      durationSecFromRoundedEntries: 70,
      totalBytes: 3_000,
      landscapeCount: 2,
      portraitCount: 0,
      decodeTier: "D3",
      ioTier: "I3",
      storageClass: "local_ssd",
      storageEvidence: "synthetic fixture",
    },
    devMachineEventDrafts: [{
      group: "dev-friendly-form-v1",
      eventName: machineEventName,
      materials: ["dev-material-1"],
    }],
    holdoutPolicy: {
      groups: ["sealed-synthetic"],
      preservedFromSelectionVersion: "synthetic-v1",
      contentReviewed: false,
      metadataReusedWithoutSourceRead: true,
      allowedBeforeMilestone: ["metadata"],
      forbiddenBeforeMilestone: ["frame decode", "audio playback"],
    },
    reviewState: {
      semanticGroundTruthComplete: false,
      audioListeningComplete: false,
      humanEditorialCasesComplete: false,
    },
    limitations: ["机器建议不是人工真值。"],
  };
  const frozenSelection = {
    version: 1,
    trustedCandidatePoolSelectionDigestSha256:
      selection.selectionDigestSha256,
    trustedMediaDigestMapDigestSha256: selection.mediaDigestMapSha256,
    allowedDevGroups: [{
      group: "dev-friendly-form-v1",
      allowedDevMaterialKeys: ["dev-material-1"],
    }],
  };
  const result = await buildEditorialCaseAuthoringPacket({
    candidatePool,
    mediaDigestMap,
    selection,
    frozenSelection,
    expectedFrozenSelectionDigestSha256:
      digestEditorialCaseAuthoringFrozenSelection(frozenSelection),
    datasetId: "dataset-friendly-form-v1",
    group: "dev-friendly-form-v1",
    createdAt: "2026-07-27T04:00:00.000Z",
    resolveSource: () => ({
      materialKey: "dev-material-1",
      file: "素材 01.mp4",
      sha256: fixtureMediaSha256,
      sizeBytes: 1_000,
      ffprobe: {
        documentDigestSha256: sha("c"),
        durationSec: 60,
        width: 3840,
        height: 2160,
        fps: 30,
        codec: "hevc",
        bitDepth: 10,
        audioChannels: 2,
      },
    }),
  });
  if (!result.valid) throw new Error(JSON.stringify(result.errors));
  return result.value;
}

describe("editorial case review form", () => {
  it("从已校验 packet 生成带完整类型模板的 incomplete 表单数据", async () => {
    const packet = await packetFixture();
    const result = buildEditorialCaseReviewFormBootstrap(packet);
    expect(result.valid).toBe(true);
    if (!result.valid) return;

    expect(result.value.schemaVersion).toBe(
      EDITORIAL_CASE_REVIEW_FORM_SCHEMA,
    );
    expect(result.value.worksheet).toMatchObject({
      reviewStatus: "incomplete",
      packetId: packet.packetId,
      packetDigestSha256: packet.packetDigestSha256,
    });
    expect(result.value.finalValueTemplates["event-boundary"]).toEqual(
      packet.unresolvedChecklist.find((item) =>
        item.id === "event-boundary")?.machineSuggestionProjection,
    );
    expect(
      result.value.finalValueTemplates["material:dev-material-1"],
    ).toMatchObject({
      materialKey: "dev-material-1",
      mustKeepRangeIds: [],
      suggestedDeleteRangeIds: [],
      ranges: [
        {
          id: "machine-range-setup",
          materialKey: "dev-material-1",
          startSec: 1,
          endSec: 4,
        },
        {
          id: "machine-range-delete",
          materialKey: "dev-material-1",
          startSec: 4,
          endSec: 6,
        },
      ],
    });
    expect(result.value.finalValueTemplates.techniques).toMatchObject({
      available: [
        { technique: "open_loop" },
        { technique: "reversal" },
      ],
      unavailable: [],
    });
    expect(
      result.value.finalValueTemplates["negative-examples"],
    ).toMatchObject({
      setupPayoffPairs: [{ technique: "open_loop" }],
      reversals: [
        { kind: "authentic" },
        { kind: "false_positive" },
      ],
    });
    expect(result.value.finalValueTemplates["broll-pairs"]).toHaveLength(2);
    expect(result.value.finalValueTemplates["cut-points"]).toHaveLength(2);
    expect(result.value.finalValueTemplates["music-windows"]).toHaveLength(3);
  });

  it("输出自包含 CSP 页面，packet 文本只以 Base64 数据嵌入", async () => {
    const xss = "</script><img src=x onerror=alert(1)>";
    const packet = await packetFixture(xss);
    const built = buildEditorialCaseReviewFormBootstrap(packet);
    expect(built.valid).toBe(true);
    if (!built.valid) return;
    const pageAssets = await assets();
    const html = renderEditorialReviewFormHtml(built.value, pageAssets);
    const crlfAssets = Object.fromEntries(
      Object.entries(pageAssets).map(([key, value]) => [
        key,
        value.replace(/\r\n?|\n/g, "\r\n"),
      ]),
    ) as EditorialReviewFormAssets;
    const crlfHtml = renderEditorialReviewFormHtml(
      built.value,
      crlfAssets,
    );

    expect(html).toContain("default-src 'none'");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("media-src blob:");
    expect(html).not.toContain(xss);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toMatch(/\b(?:src|href)=["']https?:/i);
    expect(pageAssets.runtime).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|webkitdirectory/,
    );
    expect(pageAssets.runtime).not.toMatch(
      /\b(?:fetch|XMLHttpRequest|WebSocket|sendBeacon)\b/,
    );

    const match = html.match(/data-payload="([A-Za-z0-9+/=]+)"/);
    expect(match).not.toBeNull();
    const decoded = JSON.parse(
      Buffer.from(match?.[1] || "", "base64").toString("utf8"),
    ) as { packet: EditorialCaseAuthoringPacket };
    expect(decoded.packet.packetDigestSha256).toBe(
      packet.packetDigestSha256,
    );
    expect(decoded.packet.machineSuggestions.eventName).toBe(xss);

    const normalizedStyle = pageAssets.style.replace(/\r\n?/g, "\n");
    const normalizedRuntime = pageAssets.runtime.replace(/\r\n?/g, "\n");
    const styleHash = createHash("sha256")
      .update(normalizedStyle, "utf8")
      .digest("base64");
    const runtimeHash = createHash("sha256")
      .update(normalizedRuntime, "utf8")
      .digest("base64");
    expect(html).toContain(`style-src 'sha256-${styleHash}'`);
    expect(html).toContain(`script-src 'sha256-${runtimeHash}'`);
    const inlineStyle = html.match(/<style>([\s\S]*?)<\/style>/)?.[1];
    const inlineRuntime = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(inlineStyle).toBeDefined();
    expect(inlineRuntime).toBeDefined();
    expect(createHash("sha256")
      .update(inlineStyle || "", "utf8")
      .digest("base64")).toBe(styleHash);
    expect(createHash("sha256")
      .update(inlineRuntime || "", "utf8")
      .digest("base64")).toBe(runtimeHash);
    expect(crlfHtml).toBe(html);
  });

  it("在 JSDOM 中渲染八步表单并 fail closed 导入错 packet 草稿", async () => {
    const packet = await packetFixture();
    const built = buildEditorialCaseReviewFormBootstrap(packet);
    expect(built.valid).toBe(true);
    if (!built.valid) return;
    const html = renderEditorialReviewFormHtml(
      built.value,
      await assets(),
    );
    const consoleErrors: string[] = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on("jsdomError", (error) => {
      consoleErrors.push(error.message);
    });
    const exactMediaFile = {
      name: "素材 01.mp4",
      size: fixtureMediaBytes.length,
      slice(start: number, end: number) {
        const chunk = Uint8Array.from(
          fixtureMediaBytes.subarray(start, end),
        );
        return {
          arrayBuffer: async () => chunk.buffer,
        };
      },
    };
    const directoryEntries = vi.fn(() => {
      throw new Error("directory enumeration is forbidden");
    });
    const getDirectoryHandle = vi.fn(() => {
      throw new Error("fixture has no nested directory");
    });
    const getFileHandle = vi.fn(async () => ({
      getFile: async () => exactMediaFile,
    }));
    const showDirectoryPicker = vi.fn(async () => ({
      entries: directoryEntries,
      getDirectoryHandle,
      getFileHandle,
    }));
    const dom = new JSDOM(html, {
      runScripts: "dangerously",
      pretendToBeVisual: true,
      url: "https://local.clipiq.invalid/review-form",
      virtualConsole,
      beforeParse(window) {
        Object.defineProperty(window, "TextDecoder", {
          configurable: true,
          value: TextDecoder,
        });
        Object.defineProperty(window, "TextEncoder", {
          configurable: true,
          value: TextEncoder,
        });
        Object.defineProperty(window.URL, "createObjectURL", {
          configurable: true,
          value: vi.fn(() => "blob:synthetic"),
        });
        Object.defineProperty(window.URL, "revokeObjectURL", {
          configurable: true,
          value: vi.fn(),
        });
        Object.defineProperty(window.HTMLMediaElement.prototype, "load", {
          configurable: true,
          value: vi.fn(),
        });
        Object.defineProperty(window.HTMLMediaElement.prototype, "pause", {
          configurable: true,
          value: vi.fn(),
        });
        Object.defineProperty(window.HTMLMediaElement.prototype, "play", {
          configurable: true,
          value: vi.fn(() => Promise.resolve()),
        });
        Object.defineProperty(window, "confirm", {
          configurable: true,
          value: vi.fn(() => false),
        });
        Object.defineProperty(window, "showDirectoryPicker", {
          configurable: true,
          value: showDirectoryPicker,
        });
        Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", {
          configurable: true,
          value: vi.fn(),
        });
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dom.window.document.querySelectorAll(".step-button")).toHaveLength(8);
    expect(dom.window.document.querySelectorAll(".form-section")).toHaveLength(8);
    expect(dom.window.document.querySelector("#page-title")?.textContent)
      .toBe("步道入口到第一处观景点");
    expect(dom.window.document.querySelector("#exact-files-input")
      ?.hasAttribute("webkitdirectory")).toBe(false);
    const api = (dom.window as unknown as {
      __clipiqEditorialReviewForm: {
        getWorksheet(completed?: boolean): unknown;
        validate(): Array<{ section: string; message: string }>;
        loadWorksheet(value: unknown): void;
        sha256Text(value: string): string;
        sha256File(file: {
          size: number;
          slice(start: number, end: number): {
            arrayBuffer(): Promise<ArrayBuffer>;
          };
        }): Promise<string>;
        verifyExactFiles(files: Array<{
          name: string;
          size: number;
          slice(start: number, end: number): {
            arrayBuffer(): Promise<ArrayBuffer>;
          };
        }>): Promise<number>;
      };
    }).__clipiqEditorialReviewForm;
    expect(api).toBeDefined();
    expect(api.validate().length).toBeGreaterThan(0);
    expect(api.sha256Text("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb924"
        + "27ae41e4649b934ca495991b7852b855",
    );
    expect(api.sha256Text("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223"
        + "b00361a396177a9cb410ff61f20015ad",
    );
    expect(api.sha256Text("a".repeat(1_000_000))).toBe(
      "cdc76e5c9914fb9281a1c7e284d73e67"
        + "f1809a48a497200e046d39ccc7112cd0",
    );
    const fileBytes = new dom.window.Uint8Array(65);
    fileBytes.fill(0x61);
    await expect(api.sha256File({
      size: fileBytes.length,
      slice(start, end) {
        const chunk = fileBytes.slice(start, end);
        return {
          arrayBuffer: async () => chunk.buffer,
        };
      },
    })).resolves.toBe(
      createHash("sha256").update(Buffer.alloc(65, 0x61)).digest("hex"),
    );
    const chunkBoundaryBytes = new dom.window.Uint8Array(
      (4 * 1024 * 1024) + 1,
    );
    chunkBoundaryBytes.fill(0x5a);
    await expect(api.sha256File({
      size: chunkBoundaryBytes.length,
      slice(start, end) {
        const chunk = chunkBoundaryBytes.slice(start, end);
        return {
          arrayBuffer: async () => chunk.buffer,
        };
      },
    })).resolves.toBe(
      createHash("sha256")
        .update(Buffer.alloc(chunkBoundaryBytes.length, 0x5a))
        .digest("hex"),
    );
    const wrongMediaBytes = new dom.window.Uint8Array(1_000);
    wrongMediaBytes.fill(1);
    await expect(api.verifyExactFiles([{
      name: "素材 01.mp4",
      size: wrongMediaBytes.length,
      slice(start, end) {
        const chunk = wrongMediaBytes.slice(start, end);
        return {
          arrayBuffer: async () => chunk.buffer,
        };
      },
    }])).rejects.toThrow(/SHA-256 与 packet 不一致/);
    expect(api.validate().map((item) => item.message)).toEqual(
      expect.arrayContaining([expect.stringContaining("SHA-256 核对")]),
    );

    const directoryButton = dom.window.document.querySelector(
      "#pick-directory-button",
    ) as HTMLButtonElement | null;
    directoryButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(showDirectoryPicker).toHaveBeenCalledTimes(1);
    expect(getFileHandle).toHaveBeenCalledWith("素材 01.mp4");
    expect(getDirectoryHandle).not.toHaveBeenCalled();
    expect(directoryEntries).not.toHaveBeenCalled();
    expect(api.validate().map((item) => item.message)).not.toEqual(
      expect.arrayContaining([expect.stringContaining("SHA-256 核对")]),
    );

    await expect(api.verifyExactFiles([{
      name: "素材 01.mp4",
      size: wrongMediaBytes.length,
      slice(start, end) {
        const chunk = wrongMediaBytes.slice(start, end);
        return {
          arrayBuffer: async () => chunk.buffer,
        };
      },
    }])).rejects.toThrow(/SHA-256 与 packet 不一致/);
    expect(api.validate().map((item) => item.message)).not.toEqual(
      expect.arrayContaining([expect.stringContaining("SHA-256 核对")]),
    );
    expect(api.getWorksheet()).toMatchObject({
      reviewStatus: "incomplete",
      packetDigestSha256: packet.packetDigestSha256,
    });
    const wrongPacket = structuredClone(api.getWorksheet()) as {
      packetDigestSha256: string;
    };
    wrongPacket.packetDigestSha256 = sha("f");
    expect(() => api.loadWorksheet(wrongPacket)).toThrow(
      /不属于当前 packet/,
    );
    const beforeMalformedImport = api.getWorksheet();
    const malformed = structuredClone(beforeMalformedImport) as {
      checklist: Array<{
        checklistId: string;
        finalValue?: unknown;
      }>;
    };
    const malformedMaterial = malformed.checklist.find((item) =>
      item.checklistId === "material:dev-material-1");
    if (!malformedMaterial) throw new Error("missing material checklist");
    malformedMaterial.finalValue = { ranges: "not-an-array" };
    expect(() => api.loadWorksheet(malformed)).toThrow(/结构无效/);
    expect(api.getWorksheet()).toEqual(beforeMalformedImport);

    const whitespaceOnly = structuredClone(beforeMalformedImport) as {
      checklist: Array<{
        checklistId: string;
        decision: string | null;
        note: string;
        machineProjection: any;
        finalValue?: any;
      }>;
    };
    const whitespaceEvent = whitespaceOnly.checklist.find((item) =>
      item.checklistId === "event-boundary");
    if (!whitespaceEvent) throw new Error("missing event checklist");
    whitespaceEvent.decision = "change";
    whitespaceEvent.note = "只增加了不可见的首尾空白";
    whitespaceEvent.finalValue = structuredClone(
      whitespaceEvent.machineProjection,
    );
    whitespaceEvent.finalValue.title =
      `${whitespaceEvent.finalValue.title}   `;
    api.loadWorksheet(whitespaceOnly);
    expect(api.validate().map((item) => item.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("人工结论必须不同于机器建议"),
      ]),
    );
    const normalizedWhitespace = api.getWorksheet() as {
      checklist: Array<{
        checklistId: string;
        finalValue?: any;
      }>;
    };
    expect(normalizedWhitespace.checklist.find((item) =>
      item.checklistId === "event-boundary")?.finalValue.title).toBe(
        whitespaceEvent.machineProjection.title,
      );

    const divergent = structuredClone(beforeMalformedImport) as {
      manifestId: string;
      checklist: Array<{
        checklistId: string;
        decision: string | null;
        note: string;
        machineProjection: unknown;
        finalValue?: any;
      }>;
    };
    divergent.manifestId = "manifest id with spaces";
    const event = divergent.checklist.find((item) =>
      item.checklistId === "event-boundary");
    const material = divergent.checklist.find((item) =>
      item.checklistId === "material:dev-material-1");
    const negative = divergent.checklist.find((item) =>
      item.checklistId === "negative-examples");
    const techniques = divergent.checklist.find((item) =>
      item.checklistId === "techniques");
    const broll = divergent.checklist.find((item) =>
      item.checklistId === "broll-pairs");
    const cuts = divergent.checklist.find((item) =>
      item.checklistId === "cut-points");
    const music = divergent.checklist.find((item) =>
      item.checklistId === "music-windows");
    if (
      !event
      || !material
      || !negative
      || !techniques
      || !broll
      || !cuts
      || !music
    ) {
      throw new Error("missing fixture checklist");
    }
    event.decision = "change";
    event.note = "人工仍未修改机器投影";
    event.finalValue = structuredClone(event.machineProjection);
    event.finalValue.title = `${event.finalValue.title} `;
    event.finalValue.stressors = ["unsupported_stressor"];
    const firstBoundaryNote = event.finalValue.humanReference.notes[0];
    event.finalValue.humanReference.notes = [
      firstBoundaryNote,
      firstBoundaryNote,
    ];
    material.finalValue.mustKeepRangeIds = ["machine-range-setup"];
    material.finalValue.suggestedDeleteRangeIds = [
      "machine-range-delete",
      "machine-range-delete",
    ];
    material.finalValue.ranges[0].description = "建立地点   ";
    negative.finalValue.setupPayoffPairs[0].setupRangeIds =
      ["machine-range-delete"];
    negative.finalValue.setupPayoffPairs[0].payoffRangeIds =
      ["machine-range-setup"];
    if (!techniques.finalValue.available.some(
      (item: { technique: string }) => item.technique === "reversal",
    )) {
      throw new Error("missing reversal technique");
    }
    techniques.finalValue.available = techniques.finalValue.available.filter(
      (item: { technique: string }) => item.technique !== "reversal",
    );
    broll.finalValue.push({
      ...structuredClone(broll.finalValue[0]),
      id: "invalid-broll-relation",
      relation: "decorative",
    });
    cuts.finalValue.push({
      ...structuredClone(cuts.finalValue[0]),
      id: "invalid-cut-kind",
      kind: "maybe",
    });
    music.finalValue.push({
      ...structuredClone(music.finalValue[0]),
      id: "invalid-music-kind",
      kind: "bridge",
    });
    api.loadWorksheet(divergent);
    const validationMessages = api.validate().map((item) => item.message);
    expect(validationMessages).toEqual(expect.arrayContaining([
      "Manifest ID 格式无效。",
      expect.stringContaining("铺垫时间段必须早于全部兑现时间段"),
      expect.stringContaining("压力条件包含重复或不支持的值"),
      expect.stringContaining("边界备注不能重复"),
      expect.stringContaining("删除引用不能重复"),
      expect.stringContaining("必须把 reversal 标为可用"),
      expect.stringContaining("B-roll 关系无效"),
      expect.stringContaining("切点类型无效"),
      expect.stringContaining("音乐窗口类型无效"),
    ]));
    const normalizedWorksheet = api.getWorksheet() as {
      checklist: Array<{
        checklistId: string;
        finalValue?: any;
      }>;
    };
    expect(normalizedWorksheet.checklist.find((item) =>
      item.checklistId === "material:dev-material-1")
      ?.finalValue.ranges[0].description).toBe("建立地点");
    expect(consoleErrors).toEqual([]);
    dom.window.close();
  });

  it("CLI 在输出已存在时不读 packet；成功时返回可审计摘要", async () => {
    let packetReads = 0;
    await expect(runGenerateEditorialReviewFormCli([
      "--packet",
      "never-read.json",
      "--output",
      "existing.html",
    ], {
      outputExists: async () => true,
      readJson: async () => {
        packetReads += 1;
        return {};
      },
    })).rejects.toThrow(/拒绝覆盖/);
    expect(packetReads).toBe(0);

    const packet = await packetFixture();
    let written = "";
    const result = await runGenerateEditorialReviewFormCli([
      "--packet",
      "packet.json",
      "--output",
      "review.html",
    ], {
      outputExists: async () => false,
      readJson: async () => packet,
      readAssets: assets,
      writeTextExclusive: async (_filePath, value) => {
        written = value;
      },
    });
    expect(result).toMatchObject({
      packetId: packet.packetId,
      packetDigestSha256: packet.packetDigestSha256,
      materialCount: 1,
      checklistCount: 14,
      htmlBytes: Buffer.byteLength(written, "utf8"),
    });
    expect(result.htmlSha256).toBe(
      createHash("sha256").update(written, "utf8").digest("hex"),
    );
  });
});
