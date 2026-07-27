import {
  EDITORIAL_NARRATIVE_TECHNIQUES,
  EDITORIAL_STORY_BEAT_ROLES,
  EDITORIAL_STRESS_CONDITIONS,
  canonicalEditorialCasesJson,
} from "./editorial-cases";
import {
  buildEditorialCaseHumanReviewWorksheet,
  inspectEditorialCaseAuthoringPacket,
  type EditorialCaseAuthoringPacket,
  type EditorialCaseAuthoringValidation,
  type EditorialCaseHumanReviewWorksheet,
} from "./editorial-case-authoring";

export const EDITORIAL_CASE_REVIEW_FORM_SCHEMA =
  "clipiq.editorial-case-review-form/v1" as const;

export type EditorialCaseReviewFormBootstrap = {
  schemaVersion: typeof EDITORIAL_CASE_REVIEW_FORM_SCHEMA;
  packet: EditorialCaseAuthoringPacket;
  worksheet: EditorialCaseHumanReviewWorksheet;
  finalValueTemplates: Record<string, unknown>;
  enums: {
    storyBeatRoles: readonly string[];
    narrativeTechniques: readonly string[];
    stressConditions: readonly string[];
    reversalKinds: readonly ["authentic", "false_positive"];
    brollRelations: readonly ["relevant", "unrelated"];
    cutPointKinds: readonly ["allowed", "forbidden"];
    musicWindowKinds: readonly ["entry", "emotion_change", "exit"];
  };
};

function cloneCanonical<T>(value: T): T {
  return JSON.parse(canonicalEditorialCasesJson(value)) as T;
}

function identifierPrefix(packet: EditorialCaseAuthoringPacket): string {
  const normalized = packet.group
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || "editorial-case";
}

function storyBeatRole(beat: string): string {
  return beat === "action" ? "attempt" : beat;
}

function buildFinalValueTemplates(
  packet: EditorialCaseAuthoringPacket,
): Record<string, unknown> {
  const prefix = identifierPrefix(packet);
  const firstMaterial = packet.materials[0]?.materialKey || "";
  const result: Record<string, unknown> = {};

  for (const checklist of packet.unresolvedChecklist) {
    if (checklist.id === "event-boundary") {
      result[checklist.id] = cloneCanonical(
        checklist.machineSuggestionProjection || {
          caseId: `${prefix}-case-v1`,
          title: packet.machineSuggestions.eventName,
          eventKey: packet.group,
          materialKeys: packet.materialKeys,
          stressors: [],
          humanReference: {
            summary: "",
            notes: [""],
            frameAccurateReplicationRequired: false,
          },
        },
      );
      continue;
    }

    if (checklist.kind === "material" && checklist.materialKey) {
      const material = packet.materials.find(
        (item) => item.materialKey === checklist.materialKey,
      );
      result[checklist.id] = {
        materialKey: checklist.materialKey,
        ranges: (material?.machineSuggestions.ranges || []).map((range) => ({
          id: range.id,
          materialKey: checklist.materialKey,
          startSec: range.startSec,
          endSec: range.endSec,
          description: range.description,
        })),
        mustKeepRangeIds: [],
        suggestedDeleteRangeIds: [],
      };
      continue;
    }

    if (checklist.kind === "story_beat" && checklist.beat) {
      result[checklist.id] = {
        id: `${prefix}-beat-${checklist.beat}`,
        role: storyBeatRole(checklist.beat),
        rangeIds: [],
        summary: "",
      };
      continue;
    }

    if (checklist.id === "techniques") {
      result[checklist.id] = {
        available: [
          {
            id: `${prefix}-tech-open-loop`,
            technique: "open_loop",
            rationale: "",
            evidenceRangeIds: [],
          },
          {
            id: `${prefix}-tech-reversal`,
            technique: "reversal",
            rationale: "",
            evidenceRangeIds: [],
          },
        ],
        unavailable: [],
      };
      continue;
    }

    if (checklist.id === "negative-examples") {
      result[checklist.id] = {
        setupPayoffPairs: [{
          id: `${prefix}-setup-payoff-1`,
          technique: "open_loop",
          setupRangeIds: [],
          payoffRangeIds: [],
          rationale: "",
        }],
        reversals: [
          {
            id: `${prefix}-reversal-authentic-1`,
            kind: "authentic",
            expectationRangeIds: [],
            outcomeRangeIds: [],
            audienceExpectation: "",
            actualOutcome: "",
            rationale: "",
          },
          {
            id: `${prefix}-reversal-false-positive-1`,
            kind: "false_positive",
            expectationRangeIds: [],
            outcomeRangeIds: [],
            audienceExpectation: "",
            actualOutcome: "",
            rationale: "",
          },
        ],
      };
      continue;
    }

    if (checklist.id === "broll-pairs") {
      result[checklist.id] = [
        {
          id: `${prefix}-broll-relevant-1`,
          relation: "relevant",
          dialogueRangeId: "",
          visualRangeId: "",
          rationale: "",
        },
        {
          id: `${prefix}-broll-unrelated-1`,
          relation: "unrelated",
          dialogueRangeId: "",
          visualRangeId: "",
          rationale: "",
        },
      ];
      continue;
    }

    if (checklist.id === "cut-points") {
      result[checklist.id] = [
        {
          id: `${prefix}-cut-allowed-1`,
          kind: "allowed",
          materialKey: firstMaterial,
          atSec: 0,
          rationale: "",
        },
        {
          id: `${prefix}-cut-forbidden-1`,
          kind: "forbidden",
          materialKey: firstMaterial,
          atSec: 0,
          rationale: "",
        },
      ];
      continue;
    }

    if (checklist.id === "music-windows") {
      result[checklist.id] = [
        {
          id: `${prefix}-music-entry-1`,
          kind: "entry",
          materialKey: firstMaterial,
          startSec: 0,
          endSec: 0,
          rationale: "",
        },
        {
          id: `${prefix}-music-emotion-change-1`,
          kind: "emotion_change",
          materialKey: firstMaterial,
          startSec: 0,
          endSec: 0,
          emotion: "",
          rationale: "",
        },
        {
          id: `${prefix}-music-exit-1`,
          kind: "exit",
          materialKey: firstMaterial,
          startSec: 0,
          endSec: 0,
          rationale: "",
        },
      ];
    }
  }

  return result;
}

/**
 * Produces the immutable packet-bound data embedded in the offline review form.
 * It only inspects packet JSON and never resolves or opens source media.
 */
export function buildEditorialCaseReviewFormBootstrap(
  packetValue: unknown,
): EditorialCaseAuthoringValidation<EditorialCaseReviewFormBootstrap> {
  const packetInspection = inspectEditorialCaseAuthoringPacket(packetValue);
  if (!packetInspection.valid) {
    return { valid: false, errors: packetInspection.errors };
  }
  const worksheet = buildEditorialCaseHumanReviewWorksheet(
    packetInspection.value,
  );
  if (!worksheet.valid) {
    return { valid: false, errors: worksheet.errors };
  }
  const packet = cloneCanonical(packetInspection.value);
  return {
    valid: true,
    value: {
      schemaVersion: EDITORIAL_CASE_REVIEW_FORM_SCHEMA,
      packet,
      worksheet: cloneCanonical(worksheet.value),
      finalValueTemplates: buildFinalValueTemplates(packet),
      enums: {
        storyBeatRoles: [...EDITORIAL_STORY_BEAT_ROLES],
        narrativeTechniques: [...EDITORIAL_NARRATIVE_TECHNIQUES],
        stressConditions: [...EDITORIAL_STRESS_CONDITIONS],
        reversalKinds: ["authentic", "false_positive"],
        brollRelations: ["relevant", "unrelated"],
        cutPointKinds: ["allowed", "forbidden"],
        musicWindowKinds: ["entry", "emotion_change", "exit"],
      },
    },
    errors: [],
  };
}

export function serializeEditorialCaseReviewFormBootstrap(
  value: EditorialCaseReviewFormBootstrap,
): string {
  return canonicalEditorialCasesJson(value);
}
