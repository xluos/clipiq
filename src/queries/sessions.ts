import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ipc } from "./ipc-client";
import type { StudioSession } from "../types";

export function useSessions() {
  return useQuery({
    queryKey: ["sessions"],
    queryFn: () => ipc.listSessions(),
    staleTime: 60_000,
  });
}

export function useUpsertSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (session: StudioSession) => ipc.upsertSession(session),
    onMutate: async (session) => {
      await qc.cancelQueries({ queryKey: ["sessions"] });
      const previous = qc.getQueryData<StudioSession[]>(["sessions"]) ?? [];
      qc.setQueryData<StudioSession[]>(["sessions"], (current = []) => {
        const index = current.findIndex((item) => item.id === session.id);
        if (index < 0) return [session, ...current];
        const next = [...current];
        next[index] = session;
        return next;
      });
      return { previous };
    },
    onError: (_error, _session, context) => {
      if (context?.previous) qc.setQueryData(["sessions"], context.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

export function useDeleteSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => ipc.deleteSession(sessionId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sessions"] }),
  });
}
