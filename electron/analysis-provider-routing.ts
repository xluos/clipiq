export type AnalysisProviderLike = {
  id?: string;
  name?: string;
  source?: string;
  model?: string;
  baseUrl?: string;
  apiKeyRef?: string;
};

export type AnalysisProviderRouting = {
  complexVisionProvider: AnalysisProviderLike | null;
  mediumTextProvider: AnalysisProviderLike | null;
  configuredMediumTextProvider: AnalysisProviderLike | null;
  mode: "configured" | "local_first";
};

/**
 * Per-video analysis keeps the high-context visual pass on the configured
 * complex provider, while text-only intermediate work prefers an installed
 * local model. The caller still owns runtime availability checks and fallback.
 */
export function routeAnalysisProviders(input: {
  complexVisionProvider: AnalysisProviderLike | null;
  configuredMediumTextProvider: AnalysisProviderLike | null;
  localUtilityProvider: AnalysisProviderLike | null;
}): AnalysisProviderRouting {
  const configuredMediumTextProvider = input.configuredMediumTextProvider;
  const localUtilityProvider = input.localUtilityProvider;
  const canUseConfiguredLocalMedium = configuredMediumTextProvider?.source === "local_llama"
    && !!configuredMediumTextProvider.model
    && !!configuredMediumTextProvider.baseUrl
    && !!configuredMediumTextProvider.apiKeyRef;
  const canUseLocalUtility = localUtilityProvider?.source === "local_llama"
    && !!localUtilityProvider.model
    && !!localUtilityProvider.baseUrl
    && !!localUtilityProvider.apiKeyRef;
  const localIntermediateProvider = canUseLocalUtility
    ? localUtilityProvider
    : canUseConfiguredLocalMedium
      ? configuredMediumTextProvider
      : null;

  return {
    complexVisionProvider: input.complexVisionProvider,
    configuredMediumTextProvider,
    mediumTextProvider: localIntermediateProvider || configuredMediumTextProvider,
    mode: localIntermediateProvider ? "local_first" : "configured",
  };
}
