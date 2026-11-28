import type {
  AdapterRequest,
  AdapterResponse,
  ProviderEndpointKind,
} from "../../electron/providers/types";

export type ExecutionTier = "local" | "standard" | "pro";
export type CloudExecutionTier = Exclude<ExecutionTier, "local">;

export type GatewayTaskType =
  | "material_analyze"
  | "roughcut_plan"
  | "video_analyze"
  | "asr";

export type CreditOperation = "roughcut" | "replan" | "analyze";

export type TierPricingRule = {
  tier: ExecutionTier;
  /** Credits per uncached source minute. */
  creditsPerMinute: number;
  /** Minimum credits charged for a cloud roughcut/analyze run. */
  minCredits: number;
  /** Fixed credits charged for a replan-only run (materials already cached). */
  replanCredits: number;
};

export type ModelRouteTarget = {
  id: string;
  adapterId: "dashscope" | "openai_compatible" | (string & {});
  model: string;
  baseUrl?: string;
  /** Environment variable name holding the upstream API key (e.g. DASHSCOPE_API_KEY). */
  apiKeyEnv?: string;
  /** Optional inline API key (redacted in admin API responses). */
  apiKey?: string;
  endpointType?: ProviderEndpointKind;
  enableThinking?: boolean;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
  enabled?: boolean;
  notes?: string;
};

export type TierTaskRoutes = Record<GatewayTaskType, ModelRouteTarget[]>;

export type TierRoutingConfig = {
  version: number;
  updatedAt: string;
  pricing: Record<ExecutionTier, TierPricingRule>;
  routes: Record<CloudExecutionTier, TierTaskRoutes>;
};

export type SanitizedModelRouteTarget = Omit<ModelRouteTarget, "apiKey"> & {
  hasApiKey: boolean;
};

export type SanitizedTierRoutingConfig = {
  version: number;
  updatedAt: string;
  pricing: Record<ExecutionTier, TierPricingRule>;
  routes: Record<
    CloudExecutionTier,
    Record<GatewayTaskType, SanitizedModelRouteTarget[]>
  >;
};

export type TierRoutingPatch = {
  pricing?: Partial<Record<ExecutionTier, Partial<TierPricingRule>>>;
  routes?: Partial<
    Record<CloudExecutionTier, Partial<Record<GatewayTaskType, ModelRouteTarget[]>>>
  >;
};

export type CreditQuoteRequest = {
  userId?: string;
  tier: ExecutionTier;
  totalDurationSec: number;
  cachedDurationSec?: number;
  operation?: CreditOperation;
};

export type CreditQuoteResponse = {
  tier: ExecutionTier;
  operation: CreditOperation;
  estimatedCredits: number;
  uncachedMinutes: number;
  cachedMinutesSaved: number;
  unitRate: number;
  affordable: boolean;
  currentBalance: number;
  currency: "credits";
};

export type CreditAccount = {
  userId: string;
  balance: number;
  heldCredits: number;
  currency: "credits";
  createdAt: string;
  updatedAt: string;
};

export type CreditTransactionType =
  | "starter"
  | "topup"
  | "hold"
  | "settle"
  | "refund";

export type CreditTransaction = {
  id: string;
  userId: string;
  type: CreditTransactionType;
  amount: number;
  balanceAfter: number;
  heldAfter: number;
  jobId?: string;
  tier?: ExecutionTier;
  note?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
};

export type GatewayJobStatus = "held" | "settled" | "refunded";

export type GatewayJobRouteUsage = {
  taskType: GatewayTaskType;
  targetId: string;
  adapterId: string;
  model: string;
  latencyMs: number;
  fallbackUsed: boolean;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  recordedAt: string;
};

export type GatewayJobUsageSummary = {
  callCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  routesUsed: GatewayJobRouteUsage[];
};

export type GatewayJob = {
  jobId: string;
  userId: string;
  tier: ExecutionTier;
  status: GatewayJobStatus;
  estimatedCredits: number;
  heldCredits: number;
  actualCredits?: number;
  refundedCredits?: number;
  reason?: string;
  metadata?: Record<string, unknown>;
  usage: GatewayJobUsageSummary;
  createdAt: string;
  updatedAt: string;
  settledAt?: string;
  refundedAt?: string;
};

export type RouteAttemptFailure = {
  targetId: string;
  adapterId: string;
  model: string;
  error: string;
  status?: number;
  code?: string;
};

export type RouteUsedInfo = {
  tier: CloudExecutionTier;
  taskType: GatewayTaskType;
  targetId: string;
  adapterId: string;
  model: string;
  attemptIndex: number;
  fallbackUsed: boolean;
  failedTargets: RouteAttemptFailure[];
};

export type GatewayAdapterRequestPayload = Omit<
  AdapterRequest,
  "model" | "signal"
> & {
  model?: string;
};

export type LlmCompleteJsonRequest = {
  tier: ExecutionTier;
  taskType: GatewayTaskType;
  jobId?: string;
  request: GatewayAdapterRequestPayload;
};

export type LlmCompleteJsonResponse<T = unknown> = AdapterResponse<T> & {
  routeUsed: RouteUsedInfo;
  remainingCredits: number;
  jobId?: string;
};

export type HealthResponse = {
  ok: true;
  service: "clipiq-cloud-gateway";
  version: string;
  uptimeSec: number;
  devMode: boolean;
  configuredProviders: {
    dashscope: boolean;
    openaiRelay: boolean;
  };
  routingVersion: number;
};

export type BalanceResponse = {
  userId: string;
  balance: number;
  held: number;
  heldCredits: number;
  currency: "credits";
  transactions?: CreditTransaction[];
};

export type TopupRequest = {
  amount: number;
  note?: string;
};

export type TopupResponse = {
  ok: true;
  userId: string;
  amount: number;
  balance: number;
  held: number;
  heldCredits: number;
  currency: "credits";
  transaction: CreditTransaction;
};

export type StartJobRequest = {
  tier: ExecutionTier;
  estimatedCredits?: number;
  totalDurationSec?: number;
  cachedDurationSec?: number;
  operation?: CreditOperation;
  metadata?: Record<string, unknown>;
};

export type StartJobResponse = {
  ok: true;
  jobId: string;
  job: GatewayJob;
  estimatedCredits: number;
  balance: number;
  held: number;
  heldCredits: number;
  currency: "credits";
};

export type CompleteJobRequest = {
  actualCredits?: number;
  usageSummary?: Record<string, unknown>;
};

export type CompleteJobResponse = {
  ok: true;
  jobId: string;
  job: GatewayJob;
  chargedCredits: number;
  refundedCredits: number;
  balance: number;
  held: number;
  heldCredits: number;
  currency: "credits";
  idempotent?: boolean;
};

export type CancelJobRequest = {
  reason?: string;
};

export type CancelJobResponse = {
  ok: true;
  jobId: string;
  job: GatewayJob;
  refundedCredits: number;
  balance: number;
  held: number;
  heldCredits: number;
  currency: "credits";
  idempotent?: boolean;
};

export type GatewayErrorResponse = {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};
