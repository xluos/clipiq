import { describe, expect, it } from "vitest";
import {
  routeAnalysisProviders,
} from "../electron/analysis-provider-routing";

describe("analysis provider routing", () => {
  const remote = {
    id: "remote",
    source: "remote",
    model: "qwen-vl-max",
    baseUrl: "https://example.com/v1",
    apiKeyRef: "secret",
  };
  const remoteMedium = {
    id: "remote-medium",
    source: "remote",
    model: "qwen-plus",
    baseUrl: "https://example.com/v1",
    apiKeyRef: "secret",
  };
  const local = {
    id: "local",
    source: "local_llama",
    model: "qwen-local",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKeyRef: "local",
  };

  it("prefers configured remote providers by default (cloud_first)", () => {
    const routed = routeAnalysisProviders({
      complexVisionProvider: remote,
      configuredMediumTextProvider: remoteMedium,
      localUtilityProvider: local,
    });

    expect(routed.complexVisionProvider).toBe(remote);
    expect(routed.mediumTextProvider).toBe(remoteMedium);
    expect(routed.configuredMediumTextProvider).toBe(remoteMedium);
    expect(routed.mode).toBe("cloud_first");
  });

  it("uses remote complex provider when medium slot is local or unset by default", () => {
    const routed = routeAnalysisProviders({
      complexVisionProvider: remote,
      configuredMediumTextProvider: local,
      localUtilityProvider: local,
    });

    expect(routed.complexVisionProvider).toBe(remote);
    expect(routed.mediumTextProvider).toBe(remote);
    expect(routed.mode).toBe("cloud_first");
  });

  it("routes intermediate text work locally when preferLocalOffline is enabled", () => {
    const routed = routeAnalysisProviders({
      complexVisionProvider: remote,
      configuredMediumTextProvider: remoteMedium,
      localUtilityProvider: local,
      preferLocalOffline: true,
    });

    expect(routed.complexVisionProvider).toBe(remote);
    expect(routed.mediumTextProvider).toBe(local);
    expect(routed.configuredMediumTextProvider).toBe(remoteMedium);
    expect(routed.mode).toBe("local_fallback");
  });

  it("falls back to local llama when no remote provider is configured", () => {
    const localMedium = {
      ...local,
      id: "local-medium",
      model: "qwen-4b",
    };
    const localSmall = {
      ...local,
      id: "local-small",
      model: "qwen-2b",
    };

    const routed = routeAnalysisProviders({
      complexVisionProvider: null,
      configuredMediumTextProvider: localMedium,
      localUtilityProvider: localSmall,
    });

    expect(routed.mediumTextProvider).toBe(localSmall);
    expect(routed.configuredMediumTextProvider).toBe(localMedium);
    expect(routed.mode).toBe("local_fallback");
  });

  it("falls back to remote when preferLocalOffline is true but local inference is incomplete", () => {
    const routed = routeAnalysisProviders({
      complexVisionProvider: remote,
      configuredMediumTextProvider: remoteMedium,
      localUtilityProvider: { ...local, model: "" },
      preferLocalOffline: true,
    });

    expect(routed.mediumTextProvider).toBe(remoteMedium);
    expect(routed.mode).toBe("cloud_first");
  });
});
