export type AnalysisProviderLike = {
  id?: string;
  name?: string;
  source?: string;
  model?: string;
  baseUrl?: string;
  apiKeyRef?: string;
};

export type AnalysisProviderRoutingMode = "cloud_first" | "local_fallback";

export type AnalysisProviderRouting = {
  complexVisionProvider: AnalysisProviderLike | null;
  mediumTextProvider: AnalysisProviderLike | null;
  configuredMediumTextProvider: AnalysisProviderLike | null;
  mode: AnalysisProviderRoutingMode;
};

function isUsableProvider(
  provider: AnalysisProviderLike | null | undefined,
): provider is AnalysisProviderLike {
  return Boolean(
    provider
    && provider.model
    && provider.baseUrl
    && provider.apiKeyRef,
  );
}

function isLocalProvider(
  provider: AnalysisProviderLike | null | undefined,
): boolean {
  return provider?.source === "local_llama";
}

function isUsableRemoteProvider(
  provider: AnalysisProviderLike | null | undefined,
): provider is AnalysisProviderLike {
  return isUsableProvider(provider) && !isLocalProvider(provider);
}

function isUsableLocalProvider(
  provider: AnalysisProviderLike | null | undefined,
): provider is AnalysisProviderLike {
  return isUsableProvider(provider) && isLocalProvider(provider);
}

/**
 * Per-video analysis routes cloud-first by default: configured remote
 * providers handle both visual and intermediate text work so quality and
 * throughput are not bottlenecked on a local sidecar. Local llama.cpp is
 * selected only when `preferLocalOffline === true` or when no usable remote
 * provider is configured.
 */
export function routeAnalysisProviders(input: {
  complexVisionProvider: AnalysisProviderLike | null;
  configuredMediumTextProvider: AnalysisProviderLike | null;
  localUtilityProvider: AnalysisProviderLike | null;
  preferLocalOffline?: boolean;
}): AnalysisProviderRouting {
  const configuredMediumTextProvider = input.configuredMediumTextProvider;
  const localUtilityProvider = input.localUtilityProvider;
  const preferLocalOffline = input.preferLocalOffline === true;

  const remoteMediumCandidate = isUsableRemoteProvider(configuredMediumTextProvider)
    ? configuredMediumTextProvider
    : isUsableRemoteProvider(input.complexVisionProvider)
      ? input.complexVisionProvider
      : null;

  const localMediumCandidate = isUsableLocalProvider(localUtilityProvider)
    ? localUtilityProvider
    : isUsableLocalProvider(configuredMediumTextProvider)
      ? configuredMediumTextProvider
      : isUsableLocalProvider(input.complexVisionProvider)
        ? input.complexVisionProvider
        : null;

  if (!preferLocalOffline && remoteMediumCandidate) {
    return {
      complexVisionProvider: input.complexVisionProvider,
      configuredMediumTextProvider,
      mediumTextProvider: remoteMediumCandidate,
      mode: "cloud_first",
    };
  }

  if (localMediumCandidate) {
    return {
      complexVisionProvider: input.complexVisionProvider,
      configuredMediumTextProvider,
      mediumTextProvider: localMediumCandidate,
      mode: "local_fallback",
    };
  }

  if (remoteMediumCandidate) {
    return {
      complexVisionProvider: input.complexVisionProvider,
      configuredMediumTextProvider,
      mediumTextProvider: remoteMediumCandidate,
      mode: "cloud_first",
    };
  }

  return {
    complexVisionProvider: input.complexVisionProvider,
    configuredMediumTextProvider,
    mediumTextProvider: configuredMediumTextProvider,
    mode: isLocalProvider(configuredMediumTextProvider)
      ? "local_fallback"
      : "cloud_first",
  };
}
