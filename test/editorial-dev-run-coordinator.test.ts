import { describe, expect, it } from "vitest";
import {
  digestEditorialCases,
} from "../electron/editorial/editorial-cases";
import {
  digestEditorialDevMachineConfiguration,
  type EditorialEvaluationMachineChainConfiguration,
} from "../electron/editorial/editorial-dev-machine-contract";
import {
  inspectEditorialDevMachineExecutionEligibility,
  prepareEditorialDevMachineExecution,
  type EditorialDevVerifiedResumeInspection,
} from "../electron/editorial/editorial-dev-run-coordinator";
import {
  EDITORIAL_EVALUATION_PLAN_VERSION,
  EDITORIAL_EVALUATION_RUNNER_VERSION,
  EDITORIAL_EVALUATION_STAGES,
  createEditorialEvaluationCheckpoint,
  editorialEvaluationRunId,
  inspectEditorialEvaluationRunPlan,
  type EditorialEvaluationCheckpoint,
  type EditorialEvaluationRunPlan,
  type EditorialEvaluationRunPlanEntry,
} from "../electron/editorial/editorial-evaluation-runner";

const MACHINE_ARTIFACT_KINDS = [
  "evidence_bundle",
  "useful_inventory",
  "edit_plan",
  "edit_script",
  "script_evaluation",
  "proxy",
  "proxy_manifest",
  "ffprobe",
  "render_attestation_request",
  "render_attestation_receipt",
] as const;

function available<T>(value: T): { status: "available"; value: T } {
  return { status: "available", value };
}

function unavailable<T>(reason: string): {
  status: "unavailable";
  reason: string;
} {
  return { status: "unavailable", reason };
}

function configuration(
  seed: number,
): EditorialEvaluationMachineChainConfiguration {
  return {
    version: 1,
    planId: `coordinator-plan-${seed}`,
    sessionId: `coordinator-session-${seed}`,
    generatedAt: 1_720_000_000_000 + seed * 10,
    curatorAssessedAt: 1_720_000_000_001 + seed * 10,
    criticCreatedAt: 1_720_000_000_002 + seed * 10,
    goal: "剪出完整且有证据约束的事件叙事。",
    targetDurationUs: 30_000_000,
    canvas: { width: 1_920, height: 1_080, fps: 30 },
    minimumUsefulContentRecall: 0.85,
    methodologyIds: ["R-VLOG-001"],
    sampling: { temperature: 0 },
    render: {
      quality: "proxy",
      subtitleMode: "external",
      requestId: `coordinator/render/${seed}`,
      requestedAt: new Date(
        Date.UTC(2026, 6, 26, 0, 0, seed),
      ).toISOString(),
      executor: {
        executorId: "fixture-renderer",
        executorVersion: "fixture-v1",
        buildSha256: "d".repeat(64),
        configurationSha256: "e".repeat(64),
      },
    },
  };
}

function rehashPlan(plan: EditorialEvaluationRunPlan): void {
  plan.runs.forEach((run, ordinal) => {
    run.ordinal = ordinal;
    run.runId = editorialEvaluationRunId({
      datasetId: plan.datasetId,
      casesId: plan.casesId,
      datasetDigest: plan.datasetDigest,
      casesDigest: plan.casesDigest,
      executionIdentityDigest: plan.executionIdentityDigest,
      run,
    });
  });
  plan.runCount = plan.runs.length;
  plan.planDigest = digestEditorialCases({
    version: plan.version,
    runnerVersion: plan.runnerVersion,
    datasetId: plan.datasetId,
    casesId: plan.casesId,
    datasetDigest: plan.datasetDigest,
    casesDigest: plan.casesDigest,
    executionIdentityDigest: plan.executionIdentityDigest,
    splits: plan.splits,
    seeds: plan.seeds,
    expectedStages: plan.expectedStages,
    runs: plan.runs,
    completionEligibility:
      plan.completionEligibility.status === "available"
        ? {
          status: "available",
          value: plan.completionEligibility.value,
        }
        : { status: "unavailable" },
  });
}

function planFixture(
  cacheState: "cold" | "hot" | "unknown" | "mixed" = "unknown",
): EditorialEvaluationRunPlan {
  const common = {
    caseId: "case-dev-coordinator",
    split: "dev" as const,
    eventKey: "event-dev-coordinator",
    materialKeys: ["material-dev-1"],
    caseDigest: "1".repeat(64),
    materialManifestDigest: "2".repeat(64),
    mediaContentDigest: available("3".repeat(64)),
    mediaContentBindings: available({
      "material-dev-1": "4".repeat(64),
    }),
    renderSourceIdentities: available({
      "material-dev-1": {
        mediaSha256: "4".repeat(64),
        bytes: 12_500_000,
        ffprobeDigestSha256: "5".repeat(64),
      },
    }),
    mediaProbeDigest: available("6".repeat(64)),
    mediaSourceBindings: available({
      "material-dev-1": "7".repeat(64),
    }),
    mediaDurationsUs: available({
      "material-dev-1": 60_000_000,
    }),
    mediaWorkload: available({
      totalBytes: 12_500_000,
      totalDurationSec: 60,
      estimatedSourceFrames: 1_800,
    }),
    cacheState: available(cacheState),
    evidenceBundleDigest: available("8".repeat(64)),
    plannerIdentityDigest: available("9".repeat(64)),
    curatorIdentityDigest: available("a".repeat(64)),
    criticIdentityDigest: available("b".repeat(64)),
    renderTrustStoreDigest: available("c".repeat(64)),
    humanReviewTrustStoreDigest: unavailable<string>(
      "Human-review trust is intentionally unavailable at machine stage.",
    ),
  };
  const runs: EditorialEvaluationRunPlanEntry[] = [1, 2].map(
    (seed, ordinal) => {
      const machineChainConfiguration = configuration(seed);
      return {
        runId: "pending",
        ordinal,
        seed,
        ...structuredClone(common),
        machineChainConfiguration: available(machineChainConfiguration),
        machineChainConfigurationDigest: available(
          digestEditorialDevMachineConfiguration(machineChainConfiguration),
        ),
      };
    },
  );
  const plan: EditorialEvaluationRunPlan = {
    version: EDITORIAL_EVALUATION_PLAN_VERSION,
    runnerVersion: EDITORIAL_EVALUATION_RUNNER_VERSION,
    datasetId: "coordinator-dataset-v1",
    casesId: "coordinator-cases-v1",
    planDigest: "0".repeat(64),
    datasetDigest: "f".repeat(64),
    casesDigest: "0".repeat(64),
    executionIdentityDigest: "1".repeat(64),
    splits: ["dev"],
    seeds: [1, 2],
    runCount: runs.length,
    expectedStages: [...EDITORIAL_EVALUATION_STAGES],
    runs,
    completionEligibility: unavailable(
      "Human review and calibrated completion gates remain unavailable.",
    ),
  };
  rehashPlan(plan);
  expect(inspectEditorialEvaluationRunPlan(plan)).toEqual({
    valid: true,
    errors: [],
  });
  return plan;
}

function checkpointFixture(
  plan: EditorialEvaluationRunPlan,
): EditorialEvaluationCheckpoint {
  return createEditorialEvaluationCheckpoint(
    plan,
    "2026-07-26T00:10:00.000Z",
  );
}

function machineArtifacts(runId: string) {
  return MACHINE_ARTIFACT_KINDS.map((kind, index) => ({
    kind,
    sha256: ((index + 2) % 16).toString(16).repeat(64),
    bytes: index + 1,
    relativePath: `runs/${runId}/${kind}.json`,
  }));
}

function markAwaiting(
  checkpoint: EditorialEvaluationCheckpoint,
  index: number,
): void {
  const runId = checkpoint.runs[index].runId;
  checkpoint.runs[index] = {
    runId,
    status: "awaiting_human_review",
    attempt: 1,
    startedAt: "2026-07-26T00:01:00.000Z",
    stageMeasurements: [],
    artifacts: machineArtifacts(runId),
  };
}

function verifiedResume(
  plan: EditorialEvaluationRunPlan,
  checkpoint: EditorialEvaluationCheckpoint,
): EditorialDevVerifiedResumeInspection {
  return {
    checkpointDigest: digestEditorialCases(checkpoint),
    inspection: {
      compatible: true,
      errors: [],
      completedRunIds: checkpoint.runs
        .filter((run) => run.status === "completed")
        .map((run) => run.runId)
        .sort(),
      pendingRunIds: plan.runs
        .filter((run) =>
          checkpoint.runs.find((item) => item.runId === run.runId)?.status
            !== "completed")
        .map((run) => run.runId)
        .sort(),
    },
  };
}

function prepareInput(
  plan: EditorialEvaluationRunPlan,
  checkpoint: EditorialEvaluationCheckpoint,
  overrides: Partial<Parameters<
    typeof prepareEditorialDevMachineExecution
  >[0]> = {},
) {
  return {
    plan,
    expectedPlanDigest: plan.planDigest,
    checkpoint,
    selector: "next" as const,
    startedAt: "2026-07-26T00:20:00.000Z",
    ...overrides,
  };
}

describe("editorial Dev run coordinator", () => {
  it("returns a detached frozen machine-only template while completion and human trust remain unavailable", () => {
    const plan = planFixture("unknown");
    const checkpoint = checkpointFixture(plan);
    const probes: string[] = [];
    const result = prepareEditorialDevMachineExecution(
      prepareInput(plan, checkpoint, {
        resolverProbe: (probe) => probes.push(probe.runId),
      }),
    );

    expect(result).toMatchObject({
      version: 1,
      planDigest: plan.planDigest,
      attempt: 1,
      startedAt: "2026-07-26T00:20:00.000Z",
      eligibility: {
        eligible: true,
        cacheState: "unknown",
      },
    });
    expect(result.target.runId).toBe(plan.runs[0].runId);
    expect(result.classification).toEqual({
      planned: plan.runs.map((run) => run.runId),
      running: [],
      awaiting_human_review: [],
      completed: [],
      failed: [],
      cancelled: [],
    });
    expect(probes).toEqual([plan.runs[0].runId]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.target)).toBe(true);
    expect(Object.isFrozen(result.checkpointTemplate.runs)).toBe(true);
    expect(Object.isFrozen(result.eligibility.errors)).toBe(true);

    plan.runs[0].caseId = "mutated-after-preflight";
    checkpoint.runs[0].attempt = 99;
    expect(result.target.caseId).toBe("case-dev-coordinator");
    expect(result.targetCheckpoint.attempt).toBe(0);
  });

  it("skips awaiting_human_review for next and selects only the next planned run", () => {
    const plan = planFixture("cold");
    const checkpoint = checkpointFixture(plan);
    markAwaiting(checkpoint, 0);
    const result = prepareEditorialDevMachineExecution(
      prepareInput(plan, checkpoint, {
        verifiedResumeInspection: verifiedResume(plan, checkpoint),
      }),
    );

    expect(result.target.runId).toBe(plan.runs[1].runId);
    expect(result.classification.awaiting_human_review).toEqual([
      plan.runs[0].runId,
    ]);
    expect(result.classification.planned).toEqual([plan.runs[1].runId]);
  });

  it("reports no machine-pending run when every run awaits human review", () => {
    const plan = planFixture();
    const checkpoint = checkpointFixture(plan);
    markAwaiting(checkpoint, 0);
    markAwaiting(checkpoint, 1);
    let probeCalls = 0;
    expect(() =>
      prepareEditorialDevMachineExecution(
        prepareInput(plan, checkpoint, {
          verifiedResumeInspection: verifiedResume(plan, checkpoint),
          resolverProbe: () => {
            probeCalls += 1;
          },
        }),
      )).toThrow(/No planned Dev run/);
    expect(probeCalls).toBe(0);
  });

  it("fails closed for explicit running, awaiting, failed, cancelled, and completed targets", () => {
    for (const status of [
      "running",
      "awaiting_human_review",
      "failed",
      "cancelled",
      "completed",
    ] as const) {
      const plan = planFixture();
      const checkpoint = checkpointFixture(plan);
      const runId = checkpoint.runs[0].runId;
      if (status === "running") {
        checkpoint.runs[0] = {
          runId,
          status,
          attempt: 1,
          startedAt: "2026-07-26T00:01:00.000Z",
          stageMeasurements: [],
          artifacts: [],
        };
      } else if (status === "awaiting_human_review") {
        markAwaiting(checkpoint, 0);
      } else {
        checkpoint.runs[0] = {
          runId,
          status,
          attempt: 1,
          startedAt: "2026-07-26T00:01:00.000Z",
          finishedAt: "2026-07-26T00:02:00.000Z",
          stageMeasurements: [],
          artifacts: [],
          ...(status === "failed" || status === "cancelled"
            ? {
              failure: {
                code: `fixture_${status}`,
                message: `fixture ${status}`,
              },
            }
            : {}),
        };
      }
      let probeCalls = 0;
      expect(() =>
        prepareEditorialDevMachineExecution(
          prepareInput(plan, checkpoint, {
            selector: { runId },
            ...(status === "awaiting_human_review"
              ? {
                verifiedResumeInspection: verifiedResume(plan, checkpoint),
              }
              : {}),
            resolverProbe: () => {
              probeCalls += 1;
            },
          }),
        ), status).toThrow(/never retries or resumes a non-planned target/);
      expect(probeCalls, status).toBe(0);
    }
  });

  it("explicitly rejects terminal siblings unsupported by publisher v1", () => {
    for (const status of ["completed", "failed", "cancelled"] as const) {
      const plan = planFixture();
      const checkpoint = checkpointFixture(plan);
      const runId = checkpoint.runs[0].runId;
      checkpoint.runs[0] = {
        runId,
        status,
        attempt: 1,
        startedAt: "2026-07-26T00:01:00.000Z",
        finishedAt: "2026-07-26T00:02:00.000Z",
        stageMeasurements: [],
        artifacts: [],
        ...(status === "failed" || status === "cancelled"
          ? {
            failure: {
              code: `fixture_${status}`,
              message: `fixture ${status}`,
            },
          }
          : {}),
      };
      expect(() =>
        prepareEditorialDevMachineExecution(
          prepareInput(plan, checkpoint, {
            selector: { runId: plan.runs[1].runId },
          }),
        ), status).toThrow(new RegExp(`Publisher v1.*${status} sibling`));
    }
  });

  it("rejects an internally valid rehashed truncation when the external digest pin remains frozen", () => {
    const original = planFixture();
    const attacked = structuredClone(original);
    attacked.runs.splice(1, 1);
    attacked.seeds = [1];
    rehashPlan(attacked);
    expect(inspectEditorialEvaluationRunPlan(attacked).valid).toBe(true);
    const checkpoint = checkpointFixture(attacked);
    let probeCalls = 0;

    expect(() =>
      prepareEditorialDevMachineExecution({
        ...prepareInput(attacked, checkpoint),
        expectedPlanDigest: original.planDigest,
        resolverProbe: () => {
          probeCalls += 1;
        },
      })).toThrow(/out-of-band expectedPlanDigest/);
    expect(probeCalls).toBe(0);
  });

  it("requires an explicit syntactically valid external digest pin", () => {
    const plan = planFixture();
    const checkpoint = checkpointFixture(plan);
    for (const expectedPlanDigest of [
      undefined,
      "",
      "F".repeat(64),
      "f".repeat(63),
    ]) {
      let probeCalls = 0;
      expect(() =>
        prepareEditorialDevMachineExecution(
          prepareInput(plan, checkpoint, {
            expectedPlanDigest,
            resolverProbe: () => {
              probeCalls += 1;
            },
          }),
        )).toThrow(/expectedPlanDigest.*explicit SHA-256/);
      expect(probeCalls).toBe(0);
    }
  });

  it("rejects stress or holdout plans before any resolver probe", () => {
    for (const split of ["stress", "holdout"] as const) {
      const plan = planFixture();
      plan.splits = [split];
      plan.runs.forEach((run) => {
        run.split = split;
      });
      rehashPlan(plan);
      expect(inspectEditorialEvaluationRunPlan(plan).valid).toBe(true);
      const checkpoint = checkpointFixture(plan);
      let probeCalls = 0;
      expect(() =>
        prepareEditorialDevMachineExecution(
          prepareInput(plan, checkpoint, {
            resolverProbe: () => {
              probeCalls += 1;
            },
          }),
        ), split).toThrow(/exclusively split=dev/);
      expect(probeCalls, split).toBe(0);
    }
  });

  it("rejects checkpoint order and exact-state drift before any resolver probe", () => {
    const plan = planFixture();
    const attacks: Array<(value: EditorialEvaluationCheckpoint) => void> = [
      (value) => {
        value.version = 99 as 1;
      },
      (value) => {
        value.runs[0].runId = "unknown-run-id";
      },
      (value) => {
        value.runs.reverse();
      },
      (value) => {
        Object.assign(value.runs[0], { injected: true });
      },
      (value) => {
        value.planDigest = "f".repeat(64);
      },
    ];
    for (const attack of attacks) {
      const checkpoint = checkpointFixture(plan);
      attack(checkpoint);
      let probeCalls = 0;
      expect(() =>
        prepareEditorialDevMachineExecution(
          prepareInput(plan, checkpoint, {
            resolverProbe: () => {
              probeCalls += 1;
            },
          }),
        )).toThrow();
      expect(probeCalls).toBe(0);
    }
  });

  it("requires every publisher machine prerequisite but not completion or human-review trust", () => {
    const plan = planFixture("hot");
    expect(plan.completionEligibility.status).toBe("unavailable");
    expect(
      plan.runs[0].humanReviewTrustStoreDigest.status,
    ).toBe("unavailable");
    expect(
      inspectEditorialDevMachineExecutionEligibility(plan.runs[0]),
    ).toMatchObject({
      eligible: true,
      cacheState: "hot",
    });

    plan.runs.forEach((run) => {
      run.evidenceBundleDigest = unavailable(
        "Evidence has not been frozen.",
      );
    });
    rehashPlan(plan);
    expect(inspectEditorialEvaluationRunPlan(plan).valid).toBe(true);
    const checkpoint = checkpointFixture(plan);
    let probeCalls = 0;
    expect(() =>
      prepareEditorialDevMachineExecution(
        prepareInput(plan, checkpoint, {
          resolverProbe: () => {
            probeCalls += 1;
          },
        }),
      )).toThrow(/evidenceBundleDigest must be available/);
    expect(probeCalls).toBe(0);
  });

  it("accepts honest unknown/cold/hot cache declarations and rejects mixed", () => {
    for (const cacheState of ["unknown", "cold", "hot"] as const) {
      const plan = planFixture(cacheState);
      const result = prepareEditorialDevMachineExecution(
        prepareInput(plan, checkpointFixture(plan)),
      );
      expect(result.eligibility.cacheState).toBe(cacheState);
    }
    const mixedPlan = planFixture("mixed");
    const checkpoint = checkpointFixture(mixedPlan);
    let probeCalls = 0;
    expect(() =>
      prepareEditorialDevMachineExecution(
        prepareInput(mixedPlan, checkpoint, {
          resolverProbe: () => {
            probeCalls += 1;
          },
        }),
      )).toThrow(/mixed is not executable/);
    expect(probeCalls).toBe(0);
  });

  it("never invokes accessors and rejects polluted prototypes before resolver probes", () => {
    const plan = planFixture();
    const checkpoint = checkpointFixture(plan);
    let getterCalls = 0;
    let probeCalls = 0;
    Object.defineProperty(checkpoint.runs[0], "status", {
      enumerable: true,
      configurable: true,
      get() {
        getterCalls += 1;
        return "planned";
      },
    });
    expect(() =>
      prepareEditorialDevMachineExecution(
        prepareInput(plan, checkpoint, {
          resolverProbe: () => {
            probeCalls += 1;
          },
        }),
      )).toThrow(/enumerable data field/);
    expect(getterCalls).toBe(0);
    expect(probeCalls).toBe(0);

    const pollutedPlan = structuredClone(plan);
    Object.setPrototypeOf(pollutedPlan, { attacker: true });
    expect(() =>
      prepareEditorialDevMachineExecution(
        prepareInput(pollutedPlan, checkpointFixture(plan), {
          resolverProbe: () => {
            probeCalls += 1;
          },
        }),
      )).toThrow(/ordinary Object prototype/);
    expect(probeCalls).toBe(0);

    const reservedPlan = structuredClone(plan) as EditorialEvaluationRunPlan
      & Record<string, unknown>;
    Object.defineProperty(reservedPlan, "__proto__", {
      enumerable: true,
      configurable: true,
      writable: true,
      value: { attacker: true },
    });
    expect(() =>
      prepareEditorialDevMachineExecution(
        prepareInput(reservedPlan, checkpointFixture(plan), {
          resolverProbe: () => {
            probeCalls += 1;
          },
        }),
      )).toThrow(/reserved JSON field/);
    expect(probeCalls).toBe(0);
  });

  it("captures resolverProbe as an own data function before touching public artifacts", () => {
    const plan = planFixture();
    const checkpoint = checkpointFixture(plan);
    const input = prepareInput(plan, checkpoint) as ReturnType<
      typeof prepareInput
    > & {
      resolverProbe?: (probe: unknown) => void;
    };
    let getterCalls = 0;
    Object.defineProperty(input, "resolverProbe", {
      enumerable: true,
      configurable: true,
      get() {
        getterCalls += 1;
        return () => undefined;
      },
    });

    expect(() =>
      prepareEditorialDevMachineExecution(input)).toThrow(
      /resolverProbe must be an enumerable data field/,
    );
    expect(getterCalls).toBe(0);

    const pollutedInput = prepareInput(plan, checkpoint);
    Object.setPrototypeOf(pollutedInput, { attacker: true });
    expect(() =>
      prepareEditorialDevMachineExecution(pollutedInput)).toThrow(
      /coordinator input must use the ordinary Object prototype/,
    );

    const extraInput = Object.assign(
      prepareInput(plan, checkpoint),
      { lateResolver: () => undefined },
    );
    expect(() =>
      prepareEditorialDevMachineExecution(
        extraInput as Parameters<
          typeof prepareEditorialDevMachineExecution
        >[0],
      )).toThrow(/coordinator input contains unknown fields/);
  });
});
