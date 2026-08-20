export type BetaFeedbackInput = {
  category: "problem" | "suggestion" | "experience";
  description: string;
  contact?: string;
};

type DiagnosticSample = {
  outcome?: string;
  totalDurationMs?: number;
  stages?: Array<{ name?: string; durationMs?: number; status?: string }>;
};

export function buildBetaFeedbackBundle(input: BetaFeedbackInput, context: {
  appVersion: string;
  platform: string;
  arch: string;
  electronVersion: string;
  samples?: DiagnosticSample[];
  sanitize: <T>(value: T) => T;
}) {
  const recentSamples = (context.samples || []).slice(-10).map((sample) => ({
    outcome: sample.outcome,
    totalDurationMs: sample.totalDurationMs,
    stages: (sample.stages || []).map((stage) => ({
      name: stage.name,
      durationMs: stage.durationMs,
      status: stage.status,
    })),
  }));
  return context.sanitize({
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    feedback: {
      category: input.category,
      description: input.description.trim(),
      contact: input.contact?.trim() || undefined,
    },
    diagnostics: {
      appVersion: context.appVersion,
      platform: context.platform,
      arch: context.arch,
      electronVersion: context.electronVersion,
      recentSamples,
    },
    privacy: {
      containsMedia: false,
      containsTranscript: false,
      secretsRedacted: true,
    },
  });
}
