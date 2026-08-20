import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ipc } from "./ipc-client";
import type { Video, VideoRole } from "../types";

type VideoFilter = {
  accountId?: string;
  collectionId?: string;
  platform?: string;
  status?: string;
  videoRole?: VideoRole;
  /** 既不属于任何账号、也不在任何收藏夹的散视频。 */
  unassigned?: boolean;
};

export function useVideos(filter?: VideoFilter) {
  return useQuery({
    queryKey: ["videos", filter ?? {}],
    queryFn: () => ipc.listVideos(filter),
  });
}

export function useDeleteVideo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (videoId: string) => ipc.deleteVideo(videoId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["videos"] });
      qc.invalidateQueries({ queryKey: ["analyses"] });
    },
  });
}

export function useUpsertVideo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (video: Video) => ipc.upsertVideo(video),
    onMutate: async (video) => {
      await qc.cancelQueries({ queryKey: ["videos"] });
      const previous = qc.getQueryData<Video[]>(["videos", {}]);
      qc.setQueryData<Video[]>(["videos", {}], (current = []) => {
        const index = current.findIndex((item) => item.id === video.id);
        if (index < 0) return [video, ...current];
        return current.map((item, itemIndex) => itemIndex === index ? video : item);
      });
      return { previous };
    },
    onError: (_error, _video, context) => {
      if (context?.previous) qc.setQueryData(["videos", {}], context.previous);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["videos"] }),
  });
}
