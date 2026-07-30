import { describe, expect, it } from "vitest";
import {
  routeAnalysisProviders,
} from "../electron/analysis-provider-routing";

describe("analysis provider routing", () => {
  const remote = {
    id: "remote",
    source: "remote",
    model: "large",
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

  it("keeps complex vision remote but routes intermediate text work locally", () => {
    const routed = routeAnalysisProviders({
      complexVisionProvider: remote,
      configuredMediumTextProvider: remote,
      localUtilityProvider: local,
    });

    expect(routed.complexVisionProvider).toBe(remote);
    expect(routed.mediumTextProvider).toBe(local);
    expect(routed.configuredMediumTextProvider).toBe(remote);
    expect(routed.mode).toBe("local_first");
  });

  it("falls back to the configured medium provider when local inference is unavailable", () => {
    const routed = routeAnalysisProviders({
      complexVisionProvider: remote,
      configuredMediumTextProvider: remote,
      localUtilityProvider: { ...local, model: "" },
    });

    expect(routed.mediumTextProvider).toBe(remote);
    expect(routed.mode).toBe("configured");
  });

  it("keeps intermediate work on the small utility model to avoid a cold model switch", () => {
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
      complexVisionProvider: remote,
      configuredMediumTextProvider: localMedium,
      localUtilityProvider: localSmall,
    });

    expect(routed.mediumTextProvider).toBe(localSmall);
    expect(routed.configuredMediumTextProvider).toBe(localMedium);
    expect(routed.mode).toBe("local_first");
  });
});
