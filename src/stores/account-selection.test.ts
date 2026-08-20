import { beforeEach, describe, expect, it } from "vitest";
import { useAccountSelectionStore } from "./account-selection";

describe("account selection store", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    useAccountSelectionStore.setState({ activeAccountId: null });
  });

  it("keeps the selected account in memory and session storage", () => {
    useAccountSelectionStore.getState().setActiveAccountId("account-1");

    expect(useAccountSelectionStore.getState().activeAccountId).toBe("account-1");
    expect(window.sessionStorage.getItem("clipiq-active-account-id")).toBe("account-1");
  });

  it("clears both representations together", () => {
    useAccountSelectionStore.getState().setActiveAccountId("account-1");
    useAccountSelectionStore.getState().setActiveAccountId(null);

    expect(useAccountSelectionStore.getState().activeAccountId).toBeNull();
    expect(window.sessionStorage.getItem("clipiq-active-account-id")).toBeNull();
  });
});

