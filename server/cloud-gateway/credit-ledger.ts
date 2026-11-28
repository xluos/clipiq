import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  CreditAccount,
  CreditOperation,
  CreditQuoteRequest,
  CreditQuoteResponse,
  CreditTransaction,
  ExecutionTier,
  GatewayJob,
  GatewayJobRouteUsage,
  TierPricingRule,
} from "./types";

export class CreditLedgerError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(
    code: string,
    statusCode: number,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "CreditLedgerError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

type PersistedLedgerState = {
  version: number;
  accounts: Record<string, CreditAccount>;
  jobs: Record<string, GatewayJob>;
  transactions: CreditTransaction[];
};

export type CreditLedgerOptions = {
  /** Path to JSON persistence file. Pass null or ":memory:" for in-memory only. */
  dataPath?: string | null;
  /** When true, brand-new users receive `starterCredits` automatically. */
  devMode?: boolean;
  /** Default starter credits granted to new users in devMode (default 500). */
  starterCredits?: number;
};

export type HoldRequest = {
  userId: string;
  tier: ExecutionTier;
  estimatedCredits: number;
  metadata?: Record<string, unknown>;
};

export type HoldResult = {
  job: GatewayJob;
  account: CreditAccount;
  transaction: CreditTransaction;
};

export type SettleOptions = {
  actualCredits?: number;
  usageSummary?: Record<string, unknown>;
};

export type SettleResult = {
  job: GatewayJob;
  account: CreditAccount;
  chargedCredits: number;
  refundedCredits: number;
  idempotent: boolean;
};

export type RefundResult = {
  job: GatewayJob;
  account: CreditAccount;
  refundedCredits: number;
  idempotent: boolean;
};

export type TopupResult = {
  account: CreditAccount;
  transaction: CreditTransaction;
};

function createEmptyState(): PersistedLedgerState {
  return {
    version: 1,
    accounts: {},
    jobs: {},
    transactions: [],
  };
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

export function calculateCreditQuote(
  input: {
    tier: ExecutionTier;
    totalDurationSec: number;
    cachedDurationSec?: number;
    operation?: CreditOperation;
  },
  pricing: Record<ExecutionTier, TierPricingRule>,
  currentBalance: number,
): CreditQuoteResponse {
  const tier = input.tier;
  const operation: CreditOperation = input.operation ?? "roughcut";
  const rule = pricing[tier];
  if (!rule) {
    throw new CreditLedgerError(
      "INVALID_TIER",
      400,
      `Unsupported execution tier: ${String(tier)}`,
    );
  }

  const totalDurationSec = Math.max(0, Number(input.totalDurationSec) || 0);
  const cachedDurationSec = Math.min(
    totalDurationSec,
    Math.max(0, Number(input.cachedDurationSec) || 0),
  );
  const totalMinutes =
    totalDurationSec > 0 ? Math.ceil(totalDurationSec / 60) : 0;

  if (tier === "local") {
    const uncachedSec = Math.max(0, totalDurationSec - cachedDurationSec);
    const uncachedMinutes = uncachedSec > 0 ? Math.ceil(uncachedSec / 60) : 0;
    const cachedMinutesSaved =
      operation === "replan"
        ? totalMinutes
        : Math.max(0, totalMinutes - uncachedMinutes);
    return {
      tier,
      operation,
      estimatedCredits: 0,
      uncachedMinutes: operation === "replan" ? 0 : uncachedMinutes,
      cachedMinutesSaved,
      unitRate: 0,
      affordable: true,
      currentBalance,
      currency: "credits",
    };
  }

  if (operation === "replan") {
    const estimatedCredits = Math.max(0, Math.round(rule.replanCredits));
    return {
      tier,
      operation,
      estimatedCredits,
      uncachedMinutes: 0,
      cachedMinutesSaved: totalMinutes,
      unitRate: rule.replanCredits,
      affordable: currentBalance >= estimatedCredits,
      currentBalance,
      currency: "credits",
    };
  }

  const uncachedSec = Math.max(0, totalDurationSec - cachedDurationSec);
  const uncachedMinutes = uncachedSec > 0 ? Math.ceil(uncachedSec / 60) : 0;
  const cachedMinutesSaved = Math.max(0, totalMinutes - uncachedMinutes);
  const rawCredits = Math.ceil(uncachedMinutes * rule.creditsPerMinute);
  const estimatedCredits = Math.max(rule.minCredits, rawCredits);

  return {
    tier,
    operation,
    estimatedCredits,
    uncachedMinutes,
    cachedMinutesSaved,
    unitRate: rule.creditsPerMinute,
    affordable: currentBalance >= estimatedCredits,
    currentBalance,
    currency: "credits",
  };
}

export class CreditLedger {
  private state: PersistedLedgerState;
  private readonly dataPath: string | null;
  private readonly devMode: boolean;
  private readonly starterCredits: number;

  constructor(options: CreditLedgerOptions = {}) {
    const rawPath = options.dataPath;
    this.dataPath =
      rawPath && rawPath !== ":memory:" ? path.resolve(rawPath) : null;
    this.devMode = options.devMode ?? true;
    this.starterCredits = options.starterCredits ?? 500;
    this.state = this.loadState();
  }

  private loadState(): PersistedLedgerState {
    if (!this.dataPath || !fs.existsSync(this.dataPath)) {
      return createEmptyState();
    }
    try {
      const content = fs.readFileSync(this.dataPath, "utf8");
      if (!content.trim()) return createEmptyState();
      const parsed = JSON.parse(content) as Partial<PersistedLedgerState>;
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        accounts:
          parsed.accounts && typeof parsed.accounts === "object"
            ? parsed.accounts
            : {},
        jobs:
          parsed.jobs && typeof parsed.jobs === "object" ? parsed.jobs : {},
        transactions: Array.isArray(parsed.transactions)
          ? parsed.transactions
          : [],
      };
    } catch {
      return createEmptyState();
    }
  }

  private persist(): void {
    if (!this.dataPath) return;
    const dir = path.dirname(this.dataPath);
    fs.mkdirSync(dir, { recursive: true });
    const serialized = JSON.stringify(this.state, null, 2);
    const tmpPath = `${this.dataPath}.tmp.${process.pid}.${Date.now()}.${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    fs.writeFileSync(tmpPath, serialized, "utf8");
    try {
      fs.renameSync(tmpPath, this.dataPath);
    } catch {
      fs.writeFileSync(this.dataPath, serialized, "utf8");
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
  }

  private ensureAccount(userId: string): CreditAccount {
    const normalized = String(userId || "").trim();
    if (!normalized) {
      throw new CreditLedgerError(
        "INVALID_USER",
        400,
        "userId is required",
      );
    }
    const existing = this.state.accounts[normalized];
    if (existing) return existing;

    const now = new Date().toISOString();
    const initialBalance = this.devMode ? Math.max(0, this.starterCredits) : 0;
    const account: CreditAccount = {
      userId: normalized,
      balance: initialBalance,
      heldCredits: 0,
      currency: "credits",
      createdAt: now,
      updatedAt: now,
    };
    this.state.accounts[normalized] = account;
    if (initialBalance > 0) {
      this.state.transactions.push({
        id: makeId("txn"),
        userId: normalized,
        type: "starter",
        amount: initialBalance,
        balanceAfter: account.balance,
        heldAfter: account.heldCredits,
        note: "Dev starter credits",
        createdAt: now,
      });
    }
    this.persist();
    return account;
  }

  getBalance(userId: string): CreditAccount {
    return { ...this.ensureAccount(userId) };
  }

  topup(userId: string, amount: number, note?: string): TopupResult {
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
      throw new CreditLedgerError(
        "INVALID_AMOUNT",
        400,
        "Topup amount must be a positive number",
      );
    }
    const credits = Math.round(amount);
    if (credits <= 0) {
      throw new CreditLedgerError(
        "INVALID_AMOUNT",
        400,
        "Topup amount must be at least 1 credit",
      );
    }
    const account = this.ensureAccount(userId);
    const now = new Date().toISOString();
    account.balance += credits;
    account.updatedAt = now;

    const transaction: CreditTransaction = {
      id: makeId("txn"),
      userId: account.userId,
      type: "topup",
      amount: credits,
      balanceAfter: account.balance,
      heldAfter: account.heldCredits,
      note: note?.trim() || "Manual credit topup",
      createdAt: now,
    };
    this.state.transactions.push(transaction);
    this.persist();

    return {
      account: { ...account },
      transaction: { ...transaction },
    };
  }

  quote(
    request: CreditQuoteRequest & { userId: string },
    pricing: Record<ExecutionTier, TierPricingRule>,
  ): CreditQuoteResponse {
    const account = this.ensureAccount(request.userId);
    return calculateCreditQuote(request, pricing, account.balance);
  }

  hold(request: HoldRequest): HoldResult {
    const account = this.ensureAccount(request.userId);
    if (
      typeof request.estimatedCredits !== "number" ||
      !Number.isFinite(request.estimatedCredits) ||
      request.estimatedCredits < 0
    ) {
      throw new CreditLedgerError(
        "INVALID_AMOUNT",
        400,
        "estimatedCredits must be a non-negative number",
      );
    }
    const amount = Math.ceil(request.estimatedCredits);
    if (account.balance < amount) {
      throw new CreditLedgerError(
        "INSUFFICIENT_CREDITS",
        402,
        `Insufficient credits: need ${amount}, available ${account.balance}`,
        {
          required: amount,
          available: account.balance,
          held: account.heldCredits,
        },
      );
    }

    const now = new Date().toISOString();
    account.balance -= amount;
    account.heldCredits += amount;
    account.updatedAt = now;

    const job: GatewayJob = {
      jobId: makeId("job"),
      userId: account.userId,
      tier: request.tier,
      status: "held",
      estimatedCredits: amount,
      heldCredits: amount,
      metadata: request.metadata ? { ...request.metadata } : undefined,
      usage: {
        callCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        routesUsed: [],
      },
      createdAt: now,
      updatedAt: now,
    };
    this.state.jobs[job.jobId] = job;

    const transaction: CreditTransaction = {
      id: makeId("txn"),
      userId: account.userId,
      type: "hold",
      amount: -amount,
      balanceAfter: account.balance,
      heldAfter: account.heldCredits,
      jobId: job.jobId,
      tier: request.tier,
      note: `Hold credits for ${request.tier} job`,
      metadata: request.metadata,
      createdAt: now,
    };
    this.state.transactions.push(transaction);
    this.persist();

    return {
      job: structuredClone(job),
      account: { ...account },
      transaction: { ...transaction },
    };
  }

  settle(jobId: string, options: SettleOptions = {}): SettleResult {
    const job = this.state.jobs[jobId];
    if (!job) {
      throw new CreditLedgerError(
        "JOB_NOT_FOUND",
        404,
        `Job not found: ${jobId}`,
      );
    }
    const account = this.ensureAccount(job.userId);

    if (job.status === "settled") {
      return {
        job: structuredClone(job),
        account: { ...account },
        chargedCredits: job.actualCredits ?? 0,
        refundedCredits: job.refundedCredits ?? 0,
        idempotent: true,
      };
    }

    if (job.status === "refunded") {
      throw new CreditLedgerError(
        "JOB_ALREADY_REFUNDED",
        409,
        `Job ${jobId} was already refunded and cannot be settled`,
      );
    }

    const rawActual =
      options.actualCredits !== undefined
        ? Number(options.actualCredits)
        : job.heldCredits;
    if (!Number.isFinite(rawActual) || rawActual < 0) {
      throw new CreditLedgerError(
        "INVALID_AMOUNT",
        400,
        "actualCredits must be a non-negative number",
      );
    }

    const chargedCredits = Math.min(job.heldCredits, Math.round(rawActual));
    const refundedCredits = Math.max(0, job.heldCredits - chargedCredits);
    const now = new Date().toISOString();

    account.heldCredits = Math.max(0, account.heldCredits - job.heldCredits);
    account.balance += refundedCredits;
    account.updatedAt = now;

    job.status = "settled";
    job.actualCredits = chargedCredits;
    job.refundedCredits = refundedCredits;
    job.settledAt = now;
    job.updatedAt = now;
    if (options.usageSummary) {
      job.metadata = {
        ...(job.metadata ?? {}),
        clientUsageSummary: options.usageSummary,
      };
    }

    this.state.transactions.push({
      id: makeId("txn"),
      userId: account.userId,
      type: "settle",
      amount: refundedCredits,
      balanceAfter: account.balance,
      heldAfter: account.heldCredits,
      jobId: job.jobId,
      tier: job.tier,
      note:
        refundedCredits > 0
          ? `Settled ${chargedCredits} credits, refunded ${refundedCredits}`
          : `Settled ${chargedCredits} credits`,
      metadata: {
        heldCredits: job.heldCredits,
        chargedCredits,
        refundedCredits,
      },
      createdAt: now,
    });
    this.persist();

    return {
      job: structuredClone(job),
      account: { ...account },
      chargedCredits,
      refundedCredits,
      idempotent: false,
    };
  }

  refund(jobId: string, reason?: string): RefundResult {
    const job = this.state.jobs[jobId];
    if (!job) {
      throw new CreditLedgerError(
        "JOB_NOT_FOUND",
        404,
        `Job not found: ${jobId}`,
      );
    }
    const account = this.ensureAccount(job.userId);

    if (job.status === "refunded") {
      return {
        job: structuredClone(job),
        account: { ...account },
        refundedCredits: job.refundedCredits ?? 0,
        idempotent: true,
      };
    }

    if (job.status === "settled") {
      throw new CreditLedgerError(
        "JOB_ALREADY_SETTLED",
        409,
        `Job ${jobId} was already settled and cannot be refunded`,
      );
    }

    const refundedCredits = job.heldCredits;
    const now = new Date().toISOString();

    account.heldCredits = Math.max(0, account.heldCredits - refundedCredits);
    account.balance += refundedCredits;
    account.updatedAt = now;

    job.status = "refunded";
    job.refundedCredits = refundedCredits;
    job.actualCredits = 0;
    job.reason = reason?.trim() || "Job cancelled";
    job.refundedAt = now;
    job.updatedAt = now;

    this.state.transactions.push({
      id: makeId("txn"),
      userId: account.userId,
      type: "refund",
      amount: refundedCredits,
      balanceAfter: account.balance,
      heldAfter: account.heldCredits,
      jobId: job.jobId,
      tier: job.tier,
      note: job.reason,
      createdAt: now,
    });
    this.persist();

    return {
      job: structuredClone(job),
      account: { ...account },
      refundedCredits,
      idempotent: false,
    };
  }

  getJob(jobId: string): GatewayJob | undefined {
    const job = this.state.jobs[jobId];
    return job ? structuredClone(job) : undefined;
  }

  recordJobUsage(jobId: string, entry: GatewayJobRouteUsage): GatewayJob | null {
    const job = this.state.jobs[jobId];
    if (!job) return null;
    job.usage.callCount += 1;
    job.usage.promptTokens += entry.promptTokens;
    job.usage.completionTokens += entry.completionTokens;
    job.usage.totalTokens += entry.totalTokens;
    job.usage.routesUsed.push(entry);
    job.updatedAt = new Date().toISOString();
    this.persist();
    return structuredClone(job);
  }

  listTransactions(userId: string, limit = 50): CreditTransaction[] {
    const maxItems = Math.max(1, Math.min(500, Math.round(limit) || 50));
    const filtered = this.state.transactions.filter(
      (txn) => txn.userId === userId,
    );
    return filtered
      .slice(-maxItems)
      .reverse()
      .map((txn) => ({ ...txn }));
  }
}
