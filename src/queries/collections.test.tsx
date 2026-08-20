import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Collection } from "../types";
import { useCollections, useUpsertCollection } from "./collections";

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function collection(overrides: Partial<Collection> = {}): Collection {
  return {
    id: "collection-1",
    name: "钩子合集",
    kind: "manual",
    createdAt: "2026-08-20T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  (window as unknown as { videoAnalyzer: unknown }).videoAnalyzer = {
    listCollections: vi.fn().mockResolvedValue([]),
    upsertCollection: vi.fn().mockResolvedValue({ ok: true }),
  };
});

describe("useUpsertCollection", () => {
  it("在服务端列表刷新为空时仍先把新收藏夹回填到查询缓存", async () => {
    const created = collection();
    const { result } = renderHook(() => ({
      list: useCollections(),
      upsert: useUpsertCollection(),
    }), { wrapper });

    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    await act(async () => { await result.current.upsert.mutateAsync(created); });

    expect(queryClient.getQueryData(["collections"])).toEqual([created]);
  });

  it("更新同一收藏夹时替换缓存项而不产生重复", async () => {
    queryClient.setQueryData(["collections"], [collection()]);
    const updated = collection({ name: "新版钩子合集" });
    const { result } = renderHook(() => useUpsertCollection(), { wrapper });

    await act(async () => { await result.current.mutateAsync(updated); });

    expect(queryClient.getQueryData(["collections"])).toEqual([updated]);
  });
});
