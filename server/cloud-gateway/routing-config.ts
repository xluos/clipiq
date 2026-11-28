import fs from "node:fs";
import path from "node:path";
import type {
  CloudExecutionTier,
  ExecutionTier,
  GatewayTaskType,
  ModelRouteTarget,
  SanitizedModelRouteTarget,
  SanitizedTierRoutingConfig,
  TierPricingRule,
  TierRoutingConfig,
  TierRoutingPatch,
} from "./types";

export const DEFAULT_DASHSCOPE_BASE_URL =
  "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const DEFAULT_OPENAI_RELAY_BASE_URL = "https://api.openai.com/v1";

export const EXECUTION_TIERS: readonly ExecutionTier[] = [
  "local",
  "standard",
  "pro",
];

export const CLOUD_EXECUTION_TIERS: readonly CloudExecutionTier[] = [
  "standard",
  "pro",
];

export const GATEWAY_TASK_TYPES: readonly GatewayTaskType[] = [
  "material_analyze",
  "roughcut_plan",
  "video_analyze",
  "asr",
];

export type ResolvedRouteTarget = ModelRouteTarget & {
  resolvedApiKey: string;
  resolvedBaseUrl: string;
};

export function createDefaultTierPricing(): Record<ExecutionTier, TierPricingRule> {
  return {
    local: {
      tier: "local",
      creditsPerMinute: 0,
      minCredits: 0,
      replanCredits: 0,
    },
    standard: {
      tier: "standard",
      creditsPerMinute: 1,
      minCredits: 1,
      replanCredits: 2,
    },
    pro: {
      tier: "pro",
      creditsPerMinute: 3,
      minCredits: 1,
      replanCredits: 5,
    },
  };
}

export function createDefaultTierRoutingConfig(
  env: NodeJS.ProcessEnv = process.env,
): TierRoutingConfig {
  const dashscopeBaseUrl =
    (env.DASHSCOPE_BASE_URL || "").trim() || DEFAULT_DASHSCOPE_BASE_URL;
  const openaiRelayBaseUrl =
    (env.OPENAI_RELAY_BASE_URL || "").trim() || DEFAULT_OPENAI_RELAY_BASE_URL;

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    pricing: createDefaultTierPricing(),
    routes: {
      standard: {
        material_analyze: [
          {
            id: "standard-dashscope-qwen3-vl-flash",
            adapterId: "dashscope",
            model: "qwen3-vl-flash",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
            notes: "Primary fast multimodal vision model for Standard tier",
          },
          {
            id: "standard-dashscope-qwen3-vl-plus-fallback",
            adapterId: "dashscope",
            model: "qwen3-vl-plus",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
            notes: "DashScope vision fallback for Standard tier",
          },
          {
            id: "standard-relay-gpt-4.1-mini-fallback",
            adapterId: "openai_compatible",
            model: "gpt-4.1-mini",
            baseUrl: openaiRelayBaseUrl,
            apiKeyEnv: "OPENAI_RELAY_API_KEY",
            endpointType: "openai_chat_completions",
            enabled: true,
            notes: "OpenAI-compatible cross-provider fallback",
          },
        ],
        roughcut_plan: [
          {
            id: "standard-dashscope-qwen-plus",
            adapterId: "dashscope",
            model: "qwen-plus",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
            notes: "Primary rough-cut planner for Standard tier",
          },
          {
            id: "standard-relay-gpt-4.1-mini-plan-fallback",
            adapterId: "openai_compatible",
            model: "gpt-4.1-mini",
            baseUrl: openaiRelayBaseUrl,
            apiKeyEnv: "OPENAI_RELAY_API_KEY",
            endpointType: "openai_chat_completions",
            enabled: true,
            notes: "OpenAI-compatible planner fallback",
          },
        ],
        video_analyze: [
          {
            id: "standard-dashscope-video-qwen3-vl-flash",
            adapterId: "dashscope",
            model: "qwen3-vl-flash",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
          },
          {
            id: "standard-dashscope-video-qwen3-vl-plus-fallback",
            adapterId: "dashscope",
            model: "qwen3-vl-plus",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
          },
          {
            id: "standard-relay-video-gpt-4.1-mini-fallback",
            adapterId: "openai_compatible",
            model: "gpt-4.1-mini",
            baseUrl: openaiRelayBaseUrl,
            apiKeyEnv: "OPENAI_RELAY_API_KEY",
            endpointType: "openai_chat_completions",
            enabled: true,
          },
        ],
        asr: [
          {
            id: "standard-dashscope-asr",
            adapterId: "dashscope",
            model: "qwen-audio-turbo",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enabled: true,
          },
          {
            id: "standard-relay-asr-fallback",
            adapterId: "openai_compatible",
            model: "gpt-4o-mini-transcribe",
            baseUrl: openaiRelayBaseUrl,
            apiKeyEnv: "OPENAI_RELAY_API_KEY",
            endpointType: "openai_chat_completions",
            enabled: true,
          },
        ],
      },
      pro: {
        material_analyze: [
          {
            id: "pro-dashscope-qwen3-vl-max",
            adapterId: "dashscope",
            model: "qwen3-vl-max",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
            notes: "Flagship multimodal vision model for Pro tier",
          },
          {
            id: "pro-dashscope-qwen3-vl-plus-fallback",
            adapterId: "dashscope",
            model: "qwen3-vl-plus",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
          },
          {
            id: "pro-relay-gpt-4.1-fallback",
            adapterId: "openai_compatible",
            model: "gpt-4.1",
            baseUrl: openaiRelayBaseUrl,
            apiKeyEnv: "OPENAI_RELAY_API_KEY",
            endpointType: "openai_chat_completions",
            enabled: true,
          },
        ],
        roughcut_plan: [
          {
            id: "pro-dashscope-qwen3-max",
            adapterId: "dashscope",
            model: "qwen3-max",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: true,
            enabled: true,
            notes: "Flagship narrative rough-cut planner for Pro tier",
          },
          {
            id: "pro-relay-gpt-4.1-plan-fallback",
            adapterId: "openai_compatible",
            model: "gpt-4.1",
            baseUrl: openaiRelayBaseUrl,
            apiKeyEnv: "OPENAI_RELAY_API_KEY",
            endpointType: "openai_chat_completions",
            enabled: true,
          },
          {
            id: "pro-dashscope-qwen-plus-fallback",
            adapterId: "dashscope",
            model: "qwen-plus",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
          },
        ],
        video_analyze: [
          {
            id: "pro-dashscope-video-qwen3-vl-max",
            adapterId: "dashscope",
            model: "qwen3-vl-max",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enableThinking: false,
            enabled: true,
          },
          {
            id: "pro-relay-video-gpt-4.1-fallback",
            adapterId: "openai_compatible",
            model: "gpt-4.1",
            baseUrl: openaiRelayBaseUrl,
            apiKeyEnv: "OPENAI_RELAY_API_KEY",
            endpointType: "openai_chat_completions",
            enabled: true,
          },
        ],
        asr: [
          {
            id: "pro-dashscope-asr",
            adapterId: "dashscope",
            model: "qwen-audio-asr",
            baseUrl: dashscopeBaseUrl,
            apiKeyEnv: "DASHSCOPE_API_KEY",
            enabled: true,
          },
          {
            id: "pro-relay-asr-fallback",
            adapterId: "openai_compatible",
            model: "gpt-4o-transcribe",
            baseUrl: openaiRelayBaseUrl,
            apiKeyEnv: "OPENAI_RELAY_API_KEY",
            endpointType: "openai_chat_completions",
            enabled: true,
          },
        ],
      },
    },
  };
}

function cloneConfig(config: TierRoutingConfig): TierRoutingConfig {
  return JSON.parse(JSON.stringify(config)) as TierRoutingConfig;
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function validateRouteTarget(
  raw: unknown,
  tier: CloudExecutionTier,
  taskType: GatewayTaskType,
  index: number,
): ModelRouteTarget {
  if (!raw || typeof raw !== "object") {
    throw new Error(
      `Invalid route target at routes.${tier}.${taskType}[${index}]: expected object`,
    );
  }
  const obj = raw as Record<string, unknown>;
  const adapterId = String(obj.adapterId || "").trim();
  const model = String(obj.model || "").trim();
  if (!adapterId) {
    throw new Error(
      `Route target at routes.${tier}.${taskType}[${index}] is missing adapterId`,
    );
  }
  if (!model) {
    throw new Error(
      `Route target at routes.${tier}.${taskType}[${index}] is missing model`,
    );
  }

  const id =
    String(obj.id || "").trim() || `${tier}-${taskType}-${adapterId}-${index}`;

  const target: ModelRouteTarget = {
    id,
    adapterId,
    model,
    enabled: obj.enabled === undefined ? true : Boolean(obj.enabled),
  };

  if (typeof obj.baseUrl === "string" && obj.baseUrl.trim()) {
    target.baseUrl = obj.baseUrl.trim();
  }
  if (typeof obj.apiKeyEnv === "string" && obj.apiKeyEnv.trim()) {
    target.apiKeyEnv = obj.apiKeyEnv.trim();
  }
  if (typeof obj.apiKey === "string" && obj.apiKey.trim()) {
    target.apiKey = obj.apiKey.trim();
  }
  if (typeof obj.endpointType === "string" && obj.endpointType.trim()) {
    target.endpointType = obj.endpointType.trim();
  }
  if (typeof obj.enableThinking === "boolean") {
    target.enableThinking = obj.enableThinking;
  }
  if (typeof obj.temperature === "number" && Number.isFinite(obj.temperature)) {
    target.temperature = obj.temperature;
  }
  if (
    typeof obj.maxOutputTokens === "number" &&
    Number.isFinite(obj.maxOutputTokens) &&
    obj.maxOutputTokens > 0
  ) {
    target.maxOutputTokens = Math.round(obj.maxOutputTokens);
  }
  if (
    typeof obj.timeoutMs === "number" &&
    Number.isFinite(obj.timeoutMs) &&
    obj.timeoutMs > 0
  ) {
    target.timeoutMs = Math.round(obj.timeoutMs);
  }
  if (obj.extraHeaders && typeof obj.extraHeaders === "object") {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(
      obj.extraHeaders as Record<string, unknown>,
    )) {
      if (typeof v === "string") headers[k] = v;
    }
    if (Object.keys(headers).length > 0) {
      target.extraHeaders = headers;
    }
  }
  if (typeof obj.notes === "string" && obj.notes.trim()) {
    target.notes = obj.notes.trim();
  }
  return target;
}

export function mergeTierRoutingConfig(
  base: TierRoutingConfig,
  patch: TierRoutingPatch,
  options: { bumpVersion?: boolean } = {},
): TierRoutingConfig {
  const next = cloneConfig(base);

  if (patch.pricing !== undefined) {
    if (!patch.pricing || typeof patch.pricing !== "object") {
      throw new Error("Invalid pricing patch: expected object");
    }
    for (const tier of EXECUTION_TIERS) {
      const rulePatch = patch.pricing[tier];
      if (!rulePatch) continue;
      if (typeof rulePatch !== "object") {
        throw new Error(`Invalid pricing.${tier}: expected object`);
      }
      const current = next.pricing[tier];
      if (rulePatch.creditsPerMinute !== undefined) {
        if (!isNonNegativeNumber(rulePatch.creditsPerMinute)) {
          throw new Error(
            `pricing.${tier}.creditsPerMinute must be a non-negative number`,
          );
        }
        current.creditsPerMinute = rulePatch.creditsPerMinute;
      }
      if (rulePatch.minCredits !== undefined) {
        if (!isNonNegativeNumber(rulePatch.minCredits)) {
          throw new Error(
            `pricing.${tier}.minCredits must be a non-negative number`,
          );
        }
        current.minCredits = rulePatch.minCredits;
      }
      if (rulePatch.replanCredits !== undefined) {
        if (!isNonNegativeNumber(rulePatch.replanCredits)) {
          throw new Error(
            `pricing.${tier}.replanCredits must be a non-negative number`,
          );
        }
        current.replanCredits = rulePatch.replanCredits;
      }
    }
  }

  if (patch.routes !== undefined) {
    if (!patch.routes || typeof patch.routes !== "object") {
      throw new Error("Invalid routes patch: expected object");
    }
    for (const tier of CLOUD_EXECUTION_TIERS) {
      const tierPatch = patch.routes[tier];
      if (!tierPatch) continue;
      if (typeof tierPatch !== "object") {
        throw new Error(`Invalid routes.${tier}: expected object`);
      }
      for (const taskType of GATEWAY_TASK_TYPES) {
        const rawTargets = tierPatch[taskType];
        if (rawTargets === undefined) continue;
        if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
          throw new Error(
            `routes.${tier}.${taskType} must be a non-empty array of route targets`,
          );
        }
        next.routes[tier][taskType] = rawTargets.map((target, idx) =>
          validateRouteTarget(target, tier, taskType, idx),
        );
      }
    }
  }

  if (options.bumpVersion) {
    next.version = (base.version || 1) + 1;
    next.updatedAt = new Date().toISOString();
  }
  return next;
}

export type RoutingConfigStoreOptions = {
  configPath?: string | null;
  initialConfig?: TierRoutingPatch;
  env?: NodeJS.ProcessEnv;
  persistOnUpdate?: boolean;
};

export class RoutingConfigStore {
  private config: TierRoutingConfig;
  private readonly configPath: string | null;
  private readonly env: NodeJS.ProcessEnv;
  private readonly persistOnUpdate: boolean;

  constructor(options: RoutingConfigStoreOptions = {}) {
    this.env = options.env ?? process.env;
    const rawPath =
      options.configPath !== undefined
        ? options.configPath
        : this.env.CLIPIQ_GATEWAY_CONFIG || null;
    this.configPath = rawPath ? path.resolve(rawPath) : null;
    this.persistOnUpdate = options.persistOnUpdate ?? Boolean(this.configPath);

    let loaded = createDefaultTierRoutingConfig(this.env);
    if (this.configPath && fs.existsSync(this.configPath)) {
      const fileContent = fs.readFileSync(this.configPath, "utf8");
      const parsed = JSON.parse(fileContent) as TierRoutingPatch;
      loaded = mergeTierRoutingConfig(loaded, parsed, { bumpVersion: false });
    }
    if (options.initialConfig) {
      loaded = mergeTierRoutingConfig(loaded, options.initialConfig, {
        bumpVersion: false,
      });
    }
    this.config = loaded;
  }

  getConfig(): TierRoutingConfig {
    return cloneConfig(this.config);
  }

  getPricingRule(tier: ExecutionTier): TierPricingRule {
    return { ...this.config.pricing[tier] };
  }

  getConfiguredProviderSummary(): {
    dashscope: boolean;
    openaiRelay: boolean;
  } {
    const hasDashscopeEnv = Boolean((this.env.DASHSCOPE_API_KEY || "").trim());
    const hasRelayEnv = Boolean((this.env.OPENAI_RELAY_API_KEY || "").trim());

    let hasDashscopeInline = false;
    let hasRelayInline = false;

    for (const tier of CLOUD_EXECUTION_TIERS) {
      for (const taskType of GATEWAY_TASK_TYPES) {
        for (const target of this.config.routes[tier][taskType]) {
          if (target.enabled === false) continue;
          const key = this.resolveTargetApiKey(target);
          if (!key) continue;
          if (target.adapterId === "dashscope") hasDashscopeInline = true;
          if (target.adapterId === "openai_compatible") hasRelayInline = true;
        }
      }
    }

    return {
      dashscope: hasDashscopeEnv || hasDashscopeInline,
      openaiRelay: hasRelayEnv || hasRelayInline,
    };
  }

  resolveTargetApiKey(target: ModelRouteTarget): string {
    if (target.apiKey && target.apiKey.trim()) {
      return target.apiKey.trim();
    }
    if (target.apiKeyEnv) {
      const envVal = (this.env[target.apiKeyEnv] || "").trim();
      if (envVal) return envVal;
    }
    if (target.adapterId === "dashscope") {
      return (this.env.DASHSCOPE_API_KEY || "").trim();
    }
    if (target.adapterId === "openai_compatible") {
      return (
        (this.env.OPENAI_RELAY_API_KEY || "").trim() ||
        (this.env.OPENAI_API_KEY || "").trim()
      );
    }
    return "";
  }

  resolveTargetBaseUrl(target: ModelRouteTarget): string {
    if (target.baseUrl && target.baseUrl.trim()) {
      return target.baseUrl.trim();
    }
    if (target.adapterId === "dashscope") {
      return (
        (this.env.DASHSCOPE_BASE_URL || "").trim() || DEFAULT_DASHSCOPE_BASE_URL
      );
    }
    return (
      (this.env.OPENAI_RELAY_BASE_URL || "").trim() ||
      DEFAULT_OPENAI_RELAY_BASE_URL
    );
  }

  /**
   * Returns ordered enabled targets for `(tier, taskType)`.
   * When at least one target has a resolved API key, targets without API keys are
   * skipped so failover jumps directly to configured providers.
   */
  resolveTargets(
    tier: CloudExecutionTier,
    taskType: GatewayTaskType,
    options: { includeUnconfigured?: boolean } = {},
  ): ResolvedRouteTarget[] {
    const rawTargets = this.config.routes[tier]?.[taskType] ?? [];
    const enabled = rawTargets
      .filter((t) => t.enabled !== false)
      .map((t) => ({
        ...t,
        resolvedApiKey: this.resolveTargetApiKey(t),
        resolvedBaseUrl: this.resolveTargetBaseUrl(t),
      }));

    if (options.includeUnconfigured) {
      return enabled;
    }
    return enabled.filter((t) => Boolean(t.resolvedApiKey));
  }

  getSanitizedConfig(): SanitizedTierRoutingConfig {
    const sanitizeTarget = (
      target: ModelRouteTarget,
    ): SanitizedModelRouteTarget => {
      const { apiKey: _redacted, ...rest } = target;
      return {
        ...rest,
        hasApiKey: Boolean(this.resolveTargetApiKey(target)),
      };
    };

    const sanitizeTier = (tier: CloudExecutionTier) => ({
      material_analyze:
        this.config.routes[tier].material_analyze.map(sanitizeTarget),
      roughcut_plan: this.config.routes[tier].roughcut_plan.map(sanitizeTarget),
      video_analyze: this.config.routes[tier].video_analyze.map(sanitizeTarget),
      asr: this.config.routes[tier].asr.map(sanitizeTarget),
    });

    return {
      version: this.config.version,
      updatedAt: this.config.updatedAt,
      pricing: cloneConfig(this.config).pricing,
      routes: {
        standard: sanitizeTier("standard"),
        pro: sanitizeTier("pro"),
      },
    };
  }

  updateConfig(patch: TierRoutingPatch): SanitizedTierRoutingConfig {
    const next = mergeTierRoutingConfig(this.config, patch, {
      bumpVersion: true,
    });
    this.config = next;
    if (this.persistOnUpdate && this.configPath) {
      this.persistToFile(next);
    }
    return this.getSanitizedConfig();
  }

  private persistToFile(config: TierRoutingConfig): void {
    if (!this.configPath) return;
    const dir = path.dirname(this.configPath);
    fs.mkdirSync(dir, { recursive: true });
    const serialized = JSON.stringify(config, null, 2);
    const tmpPath = `${this.configPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, serialized, "utf8");
    try {
      fs.renameSync(tmpPath, this.configPath);
    } catch {
      fs.writeFileSync(this.configPath, serialized, "utf8");
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}
