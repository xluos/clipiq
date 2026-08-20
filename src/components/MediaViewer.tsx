import { type ReactNode, type RefObject, useRef, useState } from "react";
import { PhotoProvider, PhotoView } from "react-photo-view";
import "react-photo-view/dist/react-photo-view.css";
import { X, Play } from "lucide-react";
import { PlayableVideoPlayer } from "./PlayableVideoPlayer";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

// ── 图片查看器 ──
// 单张: <ImageView src={url}><img .../></ImageView>
// 画廊: <ImageGallery> 包裹多个 <ImageView>

export function ImageGallery({ children }: { children: ReactNode }) {
  return <PhotoProvider maskOpacity={0.85} speed={() => 200}>{children}</PhotoProvider>;
}

export function ImageView({ src, children }: { src: string; children: ReactNode }) {
  return <PhotoView src={src}>{children}</PhotoView>;
}

// ── 视频播放器弹窗 ──

export function VideoPlayerModal({ videoId, src, playUrl, poster, open, onClose, returnFocusRef }: {
  videoId?: string;
  src: string;
  playUrl?: string;
  poster?: string;
  open: boolean;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <DialogContent
        finalFocus={() => returnFocusRef?.current ?? null}
        showCloseButton={false}
        overlayClassName="bg-black/70 backdrop-blur-none"
        className="aspect-video w-[80vw] overflow-hidden rounded-xl bg-black p-0 gap-0 shadow-2xl sm:max-w-6xl"
      >
        <DialogTitle className="sr-only">视频播放器</DialogTitle>
        <DialogDescription className="sr-only">播放当前视频。</DialogDescription>
        <DialogClose
          className="absolute top-3 right-3 z-10 w-8 h-8 rounded-full bg-black/50 hover:bg-black/70 flex items-center justify-center text-white"
        >
          <X className="w-4 h-4" strokeWidth={2} />
          <span className="sr-only">关闭播放器</span>
        </DialogClose>
        <PlayableVideoPlayer
          videoId={videoId}
          sourceUrl={src}
          playUrl={playUrl}
          poster={poster}
          autoPlay
          preload="auto"
          controllerClassName="h-full w-full"
        />
      </DialogContent>
    </Dialog>
  );
}

// ── 视频缩略图 + 点击弹窗 ──

function toMediaUrl(p: string | undefined): string | undefined {
  if (!p) return undefined;
  if (p.startsWith("media://")) return p;
  return `media://external/${encodeURIComponent(p)}`;
}

export function VideoThumbnail({ videoId, localVideoPath, playUrl, thumbnailUrl, title, className }: {
  videoId?: string;
  localVideoPath?: string;
  playUrl?: string;
  thumbnailUrl?: string;
  title?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const src = toMediaUrl(localVideoPath);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={!src}
        aria-label={src ? `播放视频${title ? `：${title}` : ""}` : undefined}
        className={`rounded-lg bg-slate-200 dark:bg-slate-800 shrink-0 overflow-hidden relative text-left disabled:cursor-default ${src ? "cursor-pointer" : ""} ${className || "h-[120px]"}`}
        onClick={() => src && setOpen(true)}
      >
        {thumbnailUrl
          ? <img src={thumbnailUrl} alt={title || ""} referrerPolicy="no-referrer" className="h-full w-auto object-cover" />
          : <span className="flex items-center justify-center h-full w-[120px] text-[11px] font-mono text-slate-400">无封面</span>}
        {src && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/20 hover:bg-black/30 transition-colors">
            <Play className="w-8 h-8 text-white/90" strokeWidth={1.5} fill="currentColor" />
          </div>
        )}
      </button>
      {src && (
        <VideoPlayerModal
          videoId={videoId}
          src={src}
          playUrl={playUrl}
          poster={thumbnailUrl}
          open={open}
          onClose={() => setOpen(false)}
          returnFocusRef={triggerRef}
        />
      )}
    </>
  );
}
