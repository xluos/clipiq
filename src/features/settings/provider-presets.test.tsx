import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  BUILTIN_QUICK_PROVIDER_PRESETS,
  DASHSCOPE_BASE_URL,
  OPENAI_COMPAT_BASE_URL,
  buildProviderFromPreset,
  mergeQuickProviderPresets,
  resolveAdapterLabel,
} from "./provider-presets";
import { ExecutionModeCard } from "./ExecutionModeCard";
import { useConfigStore } from "../../stores/config";
import type { AppConfig } from "../../types";

beforeEach(() => {
  useConfigStore.getState().hydrate({} as AppConfig);
});

describe("provider-presets helpers", () => {
  it("builds DashScope preset with official compatible baseUrl and recommended Qwen models", () => {
    const dashscopePreset = BUILTIN_QUICK_PROVIDER_PRESETS.find(
      (p) => p.adapterId === "dashscope",
    )!;
    const provider = buildProviderFromPreset(dashscopePreset, "test");

    expect(provider.id).toBe("dashscope-test");
    expect(provider.adapterId).toBe("dashscope");
    expect(provider.baseUrl).toBe(DASHSCOPE_BASE_URL);
    expect(provider.inputMode).toBe("direct_video");
    expect(provider.models.map((m) => m.id)).toEqual([
      "qwen3-vl-flash",
      "qwen-vl-plus",
      "qwen3-max",
      "qwen-plus",
    ]);
  });

  it("builds OpenAI-compatible relay preset cleanly", () => {
    const compatPreset = BUILTIN_QUICK_PROVIDER_PRESETS.find(
      (p) => p.adapterId === "openai_compatible",
    )!;
    const provider = buildProviderFromPreset(compatPreset, "relay");

    expect(provider.id).toBe("openai_compatible-relay");
    expect(provider.adapterId).toBe("openai_compatible");
    expect(provider.baseUrl).toBe(OPENAI_COMPAT_BASE_URL);
    expect(provider.inputMode).toBe("auto");
    expect(provider.models.length).toBeGreaterThanOrEqual(1);
  });

  it("merges future dynamic remote adapter presets without duplicating built-ins", () => {
    const merged = mergeQuickProviderPresets([
      {
        adapterId: "dashscope",
        label: "阿里百炼 (DashScope)",
        description: "duplicate",
        defaultBaseUrl: DASHSCOPE_BASE_URL,
        defaultEndpointType: "openai_chat_completions",
        models: [],
      },
      {
        adapterId: "volcengine_doubao",
        label: "火山方舟 (Doubao)",
        description: "豆包视觉与文本模型",
        defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        defaultEndpointType: "openai_chat_completions",
        models: [
          {
            id: "doubao-seed-2-0",
            label: "Doubao Seed 2.0",
            capabilities: {
              supportsDirectVideo: true,
              supportsVision: true,
              supportsJsonSchema: true,
              supportsThinkingControl: true,
              defaultContextSize: 256_000,
              recommendedConcurrency: 10,
            },
            recommendedRoles: ["strong_vision"],
          },
        ],
      },
    ]);

    expect(merged.map((p) => p.adapterId)).toEqual([
      "dashscope",
      "openai_compatible",
      "volcengine_doubao",
    ]);
    expect(merged[2].inputMode).toBe("direct_video");
    expect(merged[2].models[0].id).toBe("doubao-seed-2-0");
  });

  it("resolves human-readable adapter labels", () => {
    expect(
      resolveAdapterLabel({
        source: "remote",
        baseUrl: DASHSCOPE_BASE_URL,
        endpointType: "openai_chat_completions",
      }),
    ).toBe("阿里百炼");
    expect(
      resolveAdapterLabel({
        source: "remote",
        adapterId: "openai_compatible",
        baseUrl: "https://relay.example.com/v1",
        endpointType: "openai_chat_completions",
      }),
    ).toBe("OpenAI 兼容");
    expect(
      resolveAdapterLabel({
        source: "local_llama",
        baseUrl: "http://127.0.0.1:8080/v1",
        endpointType: "local_llama_server",
      }),
    ).toBe("本地 llama.cpp");
  });
});

describe("ExecutionModeCard", () => {
  it("switches between cloud-hybrid (default) and pure local offline and displays rough-cut roles", () => {
    render(<ExecutionModeCard />);

    expect(screen.getByText("视觉理解（Flash 档）")).toBeTruthy();
    expect(screen.getByText("剪辑规划（强推理档）")).toBeTruthy();
    expect(screen.getByText("字幕识别")).toBeTruthy();

    const cloudBtn = screen.getByRole("radio", { name: "云边协同（默认）" });
    const localBtn = screen.getByRole("radio", { name: "纯离线本地" });
    expect(cloudBtn.getAttribute("aria-checked")).toBe("true");
    expect(localBtn.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(localBtn);
    expect(useConfigStore.getState().preferLocalOffline).toBe(true);
    expect(localBtn.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(cloudBtn);
    expect(useConfigStore.getState().preferLocalOffline).toBe(false);
    expect(cloudBtn.getAttribute("aria-checked")).toBe("true");
  });
});
