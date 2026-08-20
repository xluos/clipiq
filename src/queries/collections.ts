import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ipc } from "./ipc-client";
import type { Collection } from "../types";

export function useCollections() {
  return useQuery({
    queryKey: ["collections"],
    queryFn: () => ipc.listCollections(),
    staleTime: 60_000,
  });
}

export function useUpsertCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (collection: Collection) => ipc.upsertCollection(collection),
    onSuccess: async (_result, collection) => {
      await qc.invalidateQueries({ queryKey: ["collections"] });
      qc.setQueryData<Collection[]>(["collections"], (current = []) => {
        const existingIndex = current.findIndex((item) => item.id === collection.id);
        if (existingIndex < 0) return [...current, collection];
        return current.map((item, index) => index === existingIndex ? collection : item);
      });
    },
  });
}

export function useDeleteCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (collectionId: string) => ipc.deleteCollection(collectionId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collections"] });
      qc.invalidateQueries({ queryKey: ["videos"] });
    },
  });
}

export function useAddVideoToCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ collectionId, videoId }: { collectionId: string; videoId: string }) =>
      ipc.addVideoToCollection(collectionId, videoId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["videos"] }),
  });
}

export function useRemoveVideoFromCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ collectionId, videoId }: { collectionId: string; videoId: string }) =>
      ipc.removeVideoFromCollection(collectionId, videoId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["videos"] }),
  });
}
