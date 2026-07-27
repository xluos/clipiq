import type {
  IdentityEvidenceBatch,
  PersonAppearanceEvidence,
} from "../repositories/identity-repository";
import type { SpeakerTrack } from "../../src/types";
import {
  validateFaceProviderForUse,
  type FaceAnalysisFrame,
  type FaceAnalysisProvider,
  type FaceProviderUsePolicy,
} from "./face-analysis-provider";
import {
  buildFaceTrackAppearances,
  buildFaceTracks,
  type FaceTrackPolicy,
} from "./face-tracker";
import {
  assignPersonIdentities,
  SFACE_AUTO_IDENTITY_POLICY,
} from "./person-identity-assignment";
import {
  planAutomaticPersonMerges,
  SFACE_AUTO_CLUSTER_POLICY,
} from "./person-auto-clustering";
import {
  planUnassignedPersonClusters,
  SFACE_DENSITY_CLUSTER_POLICY,
  type AutomaticPersonCluster,
} from "./person-density-clustering";
import type { PersonMatchPolicy } from "./person-clusterer";
import {
  linkSpeakerTracksToPeople,
  type SpeakerPersonLinkDecision,
} from "./speaker-person-linker";

export type PersonAnalysisRepository = {
  replaceEvidenceForVideo(videoId: string, batch: IdentityEvidenceBatch): void;
  listAppearanceEvidence?(videoId?: string): PersonAppearanceEvidence[];
  listPeople?(): import("../../src/types").Person[];
  listDifferentPersonPairs?(): Array<{ leftPersonId: string; rightPersonId: string }>;
  listSpeakerTracks?(videoId?: string): SpeakerTrack[];
  materializeAutomaticPersonClusters?(clusters: AutomaticPersonCluster[]): {
    personCount: number;
    appearanceCount: number;
  };
  mergePeopleAutomatically?(merges: Array<{
    sourcePersonId: string;
    targetPersonId: string;
    similarity: number;
    sourceRunnerUpSimilarity?: number;
    targetRunnerUpSimilarity?: number;
  }>): number;
};

export type PersonAnalysisResult = {
  status: "completed" | "unavailable";
  videoId: string;
  analyzedFrameCount: number;
  trackCount: number;
  appearanceCount: number;
  embeddingTrackCount: number;
  assignedTrackCount: number;
  matchedExistingPersonCount: number;
  createdPersonCount: number;
  deferredTrackCount: number;
  automaticallyMergedPersonCount: number;
  linkedSpeakerTrackCount: number;
  speakerLinkDecisions: SpeakerPersonLinkDecision[];
  reason?: string;
};

export type RunPersonAnalysisInput = {
  videoId: string;
  frames: FaceAnalysisFrame[];
  provider: FaceAnalysisProvider;
  repository: PersonAnalysisRepository;
  usePolicy: FaceProviderUsePolicy;
  trackPolicy?: Partial<FaceTrackPolicy>;
  identityPolicy?: Partial<PersonMatchPolicy>;
};

function validateInputFrames(videoId: string, frames: FaceAnalysisFrame[]): void {
  const frameIds = new Set<string>();
  for (const frame of frames) {
    if (frame.videoId !== videoId) {
      throw new Error(`人物分析帧 ${frame.frameId || "unknown"} 不属于视频 ${videoId}`);
    }
    if (!frame.frameId || frameIds.has(frame.frameId)) {
      throw new Error(`人物分析帧 ID 无效或重复: ${frame.frameId || "unknown"}`);
    }
    if (!Number.isFinite(frame.timeSec) || frame.timeSec < 0 || !frame.imagePath) {
      throw new Error(`人物分析帧无效: ${frame.frameId}`);
    }
    frameIds.add(frame.frameId);
  }
}

/**
 * 把人脸 Provider 与持久化解耦。
 *
 * Provider 未就绪时不清空旧证据；只有一次完整推理成功并通过归属校验后，
 * 才以原子 repository 操作替换该视频的自动人物出镜证据。
 */
export async function runPersonAppearanceAnalysis(
  input: RunPersonAnalysisInput,
): Promise<PersonAnalysisResult> {
  const {
    videoId,
    frames,
    provider,
    repository,
    usePolicy,
    trackPolicy,
    identityPolicy,
  } = input;
  if (!videoId) throw new Error("人物分析缺少 videoId");
  validateInputFrames(videoId, frames);

  const providerIssues = validateFaceProviderForUse(provider.descriptor, usePolicy);
  if (providerIssues.length > 0) {
    throw new Error(providerIssues.join("；"));
  }
  const readiness = await provider.getReadiness();
  if (readiness.ready === false) {
    return {
      status: "unavailable",
      videoId,
      analyzedFrameCount: 0,
      trackCount: 0,
      appearanceCount: 0,
      embeddingTrackCount: 0,
      assignedTrackCount: 0,
      matchedExistingPersonCount: 0,
      createdPersonCount: 0,
      deferredTrackCount: 0,
      automaticallyMergedPersonCount: 0,
      linkedSpeakerTrackCount: 0,
      speakerLinkDecisions: [],
      reason: readiness.reason,
    };
  }

  const requestedFrames = new Map(frames.map((frame) => [frame.frameId, frame]));
  const analyses = await provider.analyzeFrames(frames);
  for (const analysis of analyses) {
    const requested = requestedFrames.get(analysis.frame.frameId);
    if (
      !requested
      || analysis.frame.videoId !== videoId
      || analysis.frame.imagePath !== requested.imagePath
      || analysis.frame.timeSec !== requested.timeSec
      || analysis.frame.evidenceStartSec !== requested.evidenceStartSec
      || analysis.frame.evidenceEndSec !== requested.evidenceEndSec
    ) {
      throw new Error(`人脸 Provider 返回了越界或被篡改的帧: ${analysis.frame.frameId}`);
    }
    if (
      !provider.descriptor.capabilities.speakingActivity
      && analysis.detections.some((detection) =>
        detection.speakingConfidence != null)
    ) {
      throw new Error(
        `人脸 Provider ${provider.descriptor.id} 返回了未声明的口型活动证据`,
      );
    }
  }

  const tracks = buildFaceTracks(analyses, trackPolicy);
  const rawAppearances: PersonAppearanceEvidence[] = buildFaceTrackAppearances(tracks);
  const identity = assignPersonIdentities({
    videoId,
    appearances: rawAppearances,
    existingEvidence: repository.listAppearanceEvidence?.() || [],
    people: repository.listPeople?.() || [],
    differentPersonPairs: repository.listDifferentPersonPairs?.() || [],
    ...(identityPolicy
      ? { policy: { ...SFACE_AUTO_IDENTITY_POLICY, ...identityPolicy } }
      : {}),
  });
  const batch: IdentityEvidenceBatch = {
    appearances: identity.appearances,
    ...(identity.people.length ? { people: identity.people } : {}),
  };
  repository.replaceEvidenceForVideo(videoId, batch);
  let createdPersonCount = 0;
  const createdPersonIds: string[] = [];
  if (
    repository.materializeAutomaticPersonClusters
    && repository.listAppearanceEvidence
    && repository.listPeople
  ) {
    const densityPolicy = {
      ...SFACE_DENSITY_CLUSTER_POLICY,
      ...(identityPolicy?.minimumQuality == null
        ? {}
        : { minimumQuality: identityPolicy.minimumQuality }),
      ...(identityPolicy?.autoMergeThreshold == null
        ? {}
        : {
          neighborThreshold: identityPolicy.autoMergeThreshold,
          minimumClusterSimilarity: Math.min(
            identityPolicy.autoMergeThreshold,
            SFACE_DENSITY_CLUSTER_POLICY.minimumClusterSimilarity,
          ),
        }),
    };
    const clusters = planUnassignedPersonClusters({
      appearances: repository.listAppearanceEvidence(),
      people: repository.listPeople(),
      policy: densityPolicy,
    });
    const materialized = repository.materializeAutomaticPersonClusters(clusters);
    createdPersonCount = materialized.personCount;
    createdPersonIds.push(...clusters.map((cluster) => cluster.person.id));
  }
  const persistedCurrentAppearances = (
    repository.listAppearanceEvidence?.(videoId) || []
  ).filter((appearance) => appearance.videoId === videoId);
  const currentAppearances = persistedCurrentAppearances.length > 0
    ? persistedCurrentAppearances
    : identity.appearances;
  const linkedSpeakers = linkSpeakerTracksToPeople({
    speakerTracks: repository.listSpeakerTracks?.(videoId) || [],
    appearances: currentAppearances,
  });
  if (linkedSpeakers.speakerTracks.length > 0) {
    repository.replaceEvidenceForVideo(videoId, {
      speakerTracks: linkedSpeakers.speakerTracks,
    });
  }
  let automaticallyMergedPersonCount = 0;
  const clusterPolicy = {
    ...SFACE_AUTO_CLUSTER_POLICY,
    ...identityPolicy,
  };
  if (
    repository.mergePeopleAutomatically
    && repository.listAppearanceEvidence
    && repository.listPeople
    && repository.listDifferentPersonPairs
  ) {
    for (let round = 0; round < 4; round += 1) {
      const merges = planAutomaticPersonMerges({
        people: repository.listPeople(),
        appearances: repository.listAppearanceEvidence(),
        differentPersonPairs: repository.listDifferentPersonPairs(),
        policy: clusterPolicy,
        mergeableSourcePersonIds: [
          ...identity.people.map((person) => person.id),
          ...createdPersonIds,
        ],
      });
      if (merges.length === 0) break;
      const merged = repository.mergePeopleAutomatically(merges);
      automaticallyMergedPersonCount += merged;
      if (merged === 0) break;
    }
  }
  return {
    status: "completed",
    videoId,
    analyzedFrameCount: analyses.length,
    trackCount: tracks.length,
    appearanceCount: identity.appearances.length,
    embeddingTrackCount: tracks.filter((track) => track.prototypeEmbedding).length,
    assignedTrackCount: new Set(
      currentAppearances
        .filter((appearance) => appearance.personId)
        .map((appearance) => appearance.trackId),
    ).size,
    matchedExistingPersonCount: identity.decisions.filter(
      (decision) => decision.reason === "matched",
    ).length,
    createdPersonCount,
    deferredTrackCount: identity.decisions.filter(
      (decision) => decision.reason === "deferred",
    ).length,
    automaticallyMergedPersonCount,
    linkedSpeakerTrackCount: linkedSpeakers.linkedTrackCount,
    speakerLinkDecisions: linkedSpeakers.decisions,
  };
}
