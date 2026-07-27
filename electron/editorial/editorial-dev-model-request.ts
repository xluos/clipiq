import { createHash } from "node:crypto";
import type {
  EditorialModelExecutionStage,
  EditorialOperatorDeclaredModelIdentity,
} from "../../src/types";
import {
  buildAlignedEvidenceSegments,
} from "../editing/aligned-evidence";
import type { VlogCandidate } from "../editing/candidate-builder";
import type {
  EditPlanShotSource,
} from "../editing/edit-plan-compiler";
import {
  canonicalEditorialCasesJson,
} from "./editorial-cases";
import type {
  EditorialEvidenceBundle,
} from "./editorial-evidence-bundle";

export type EditorialDevResponseFormat = {
  type: "json_schema";
  name: string;
  strict: false;
  schema: unknown;
};

export function editorialDevResponseFormat(
  stage: EditorialModelExecutionStage,
  schema: unknown,
): EditorialDevResponseFormat {
  return {
    type: "json_schema",
    name: `editorial_dev_${stage}`,
    strict: false,
    schema,
  };
}

function canonicalDigest(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\n`, "utf8")
    .update(canonicalEditorialCasesJson(value), "utf8")
    .digest("hex");
}

/**
 * Rebuilds the exact prompt/request digests used by the formal Dev executor.
 * A verifier must supply the prompt rebuilt from verified artifacts and the
 * sampling snapshot bound by the execution profile.
 */
export function digestEditorialDevModelRequest(input: {
  stage: EditorialModelExecutionStage;
  prompt: { systemText: string; userText: string };
  schema: unknown;
  seed: number;
  identity: EditorialOperatorDeclaredModelIdentity;
  sampling: Record<string, unknown>;
}): { promptDigestSha256: string; inputDigestSha256: string } {
  const responseFormat = editorialDevResponseFormat(
    input.stage,
    input.schema,
  );
  const promptDigestSha256 = canonicalDigest(
    `clipiq/editorial-dev/${input.stage}-prompt/v1`,
    {
      systemText: input.prompt.systemText,
      userText: input.prompt.userText,
      responseFormat,
    },
  );
  return {
    promptDigestSha256,
    inputDigestSha256: canonicalDigest(
      `clipiq/editorial-dev/${input.stage}-input/v1`,
      {
        seed: input.seed,
        identity: input.identity,
        sampling: input.sampling,
        promptDigestSha256,
        systemText: input.prompt.systemText,
        userText: input.prompt.userText,
        responseFormat,
      },
    ),
  };
}

export type EditorialEvidenceCandidateBuildResult = {
  candidates: VlogCandidate[];
  shotSources: Map<string, EditPlanShotSource["shot"]>;
};

/**
 * Converts a verified Evidence Bundle into the exact Candidate/Shot objects
 * consumed by Curator, Planner, and the compiler. Source paths do not enter
 * either model prompt, but real paths are required when compiling a plan.
 */
export function buildEditorialEvidenceCandidates(
  bundle: EditorialEvidenceBundle,
  sourcePaths: Readonly<Record<string, string>> = {},
): EditorialEvidenceCandidateBuildResult {
  const evidenceById = new Map(
    bundle.evidence.map((item) => [item.id, item]),
  );
  const sourcePathFor = (videoId: string): string =>
    sourcePaths[videoId] || `verified://${videoId}`;
  const shotSources = new Map<string, EditPlanShotSource["shot"]>();
  for (const [shotIndex, shot] of bundle.shots.entries()) {
    const records = shot.evidenceIds.map((id) => evidenceById.get(id)!);
    const eventSegments = records
      .filter((item) => item.kind !== "subtitle")
      .map((item) => ({
        startSec: item.startUs / 1_000_000,
        endSec: item.endUs / 1_000_000,
        summary: item.text,
        granularity: (
          item.startUs === shot.startUs && item.endUs === shot.endUs
            ? "shot"
            : "segment"
        ) as "shot" | "segment",
        source: item.kind === "analysis_node"
          ? "analysis_node" as const
          : "shot_description" as const,
        sourceNodeId: item.id,
        ...(item.confidence === undefined
          ? {}
          : { confidence: item.confidence }),
      }));
    const subtitleSegments = records
      .filter((item) => item.kind === "subtitle")
      .map((item) => ({
        startSec: item.startUs / 1_000_000,
        endSec: item.endUs / 1_000_000,
        text: item.text,
      }));
    shotSources.set(shot.shotId, {
      id: shot.shotId,
      videoId: shot.videoId,
      assetProjectId: shot.videoId,
      shotIndex,
      startSec: shot.startUs / 1_000_000,
      endSec: shot.endUs / 1_000_000,
      description: shot.description,
      usageTags: [],
      ...(eventSegments.length > 0 ? { eventSegments } : {}),
      ...(subtitleSegments.length > 0 ? { subtitleSegments } : {}),
      transcriptGranularity:
        subtitleSegments.length > 0 ? "segment" : undefined,
    });
  }
  const candidates = bundle.candidates.map((candidate) => {
    const records = candidate.evidenceIds.map((id) => evidenceById.get(id)!);
    const eventSegments = records
      .filter((item) => item.kind !== "subtitle")
      .map((item) => ({
        startUs: item.startUs,
        endUs: item.endUs,
        summary: item.text,
        granularity: (
          item.startUs === candidate.startUs
          && item.endUs === candidate.endUs
            ? "shot"
            : "segment"
        ) as "shot" | "segment",
        source: item.kind === "analysis_node"
          ? "analysis_node" as const
          : "shot_description" as const,
        sourceNodeId: item.id,
        ...(item.confidence === undefined
          ? {}
          : { confidence: item.confidence }),
      }));
    const subtitleSegments = records
      .filter((item) => item.kind === "subtitle")
      .map((item) => ({
        startUs: item.startUs,
        endUs: item.endUs,
        text: item.text,
      }));
    return {
      candidateId: candidate.candidateId,
      shotId: candidate.shotId,
      videoId: candidate.videoId,
      sourcePath: sourcePathFor(candidate.videoId),
      startUs: candidate.startUs,
      endUs: candidate.endUs,
      durationUs: candidate.endUs - candidate.startUs,
      description: candidate.description,
      eventSegments,
      subtitleSegments,
      ...(subtitleSegments.length > 0
        ? { transcriptGranularity: "segment" as const }
        : {}),
      personAppearances: [],
      speakerTracks: [],
      alignedSegments: buildAlignedEvidenceSegments({
        startUs: candidate.startUs,
        endUs: candidate.endUs,
        eventSummary: candidate.description,
        eventSegments,
        ...(subtitleSegments.length > 0
          ? {
            transcriptGranularity: "segment" as const,
            subtitleSegments,
          }
          : {}),
      }),
      boundaryReason: candidate.boundaryReason,
      personIds: [],
      speakerIds: [],
      usageTags: [],
      qualityScore: 1,
      qualitySignals: [
        "frozen_evidence_bundle",
        ...candidate.evidenceIds.map((id) => `evidence:${id}`),
      ],
    } satisfies VlogCandidate;
  });
  return { candidates, shotSources };
}

export function buildEditorialEditPlanSources(
  candidates: readonly VlogCandidate[],
  shotSources: ReadonlyMap<string, EditPlanShotSource["shot"]>,
): EditPlanShotSource[] {
  return candidates.map((candidate) => {
    const shot = shotSources.get(candidate.shotId);
    if (!shot) {
      throw new Error(
        `Candidate ${candidate.candidateId} is missing its frozen Shot.`,
      );
    }
    return {
      candidateId: candidate.candidateId,
      shot,
      videoId: candidate.videoId,
      sourcePath: candidate.sourcePath,
      sourceInUs: candidate.startUs,
      sourceOutUs: candidate.endUs,
    };
  });
}

export function sumEditorialUsefulRangesUs(
  assessments: readonly {
    usefulRangesUs: readonly { startUs: number; endUs: number }[];
  }[],
): number {
  return assessments.reduce(
    (total, assessment) => total + assessment.usefulRangesUs.reduce(
      (rangeTotal, range) => rangeTotal + range.endUs - range.startUs,
      0,
    ),
    0,
  );
}
