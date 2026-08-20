import { useState } from "react";
import { MessageSquareText } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useDialogReturnFocus } from "../hooks/useDialogReturnFocus";

type FeedbackCategory = "problem" | "suggestion" | "experience";

export function BetaFeedbackButton({ collapsed }: { collapsed: boolean }) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<FeedbackCategory>("problem");
  const [description, setDescription] = useState("");
  const [contact, setContact] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState("");
  const returnFocusRef = useDialogReturnFocus(open);

  const exportFeedback = async () => {
    if (!window.videoAnalyzer?.exportBetaFeedback || description.trim().length < 10) return;
    setSubmitting(true);
    setStatus("");
    try {
      const result = await window.videoAnalyzer.exportBetaFeedback({
        category,
        description,
        contact: contact.trim() || undefined,
      });
      if (!result.cancelled) setStatus("反馈包已生成");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <button
        onClick={() => { setStatus(""); setOpen(true); }}
        title={collapsed ? "Beta 反馈" : undefined}
        className={[
          "flex items-center rounded-lg border border-transparent text-left text-[14px] text-slate-700 transition-colors hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-800/60",
          collapsed ? "justify-center py-[9px]" : "gap-2.5 px-2.5 py-[9px]",
        ].join(" ")}
      >
        <MessageSquareText className="h-4 w-4 shrink-0" strokeWidth={1.5} />
        {!collapsed && <span className="flex-1">Beta 反馈</span>}
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent finalFocus={() => returnFocusRef.current} className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Beta 反馈</DialogTitle>
            <DialogDescription>
              生成可发送的反馈包，附带脱敏的版本、系统和最近任务状态。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">类型</label>
              <Select value={category} onValueChange={(value) => setCategory(value as FeedbackCategory)}>
                <SelectTrigger aria-label="反馈类型"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="problem">问题</SelectItem>
                  <SelectItem value="suggestion">建议</SelectItem>
                  <SelectItem value="experience">使用感受</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="beta-feedback-description" className="text-xs font-medium text-slate-700 dark:text-slate-300">反馈内容</label>
              <Textarea
                id="beta-feedback-description"
                autoFocus
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="描述发生了什么、期望结果和实际结果"
                className="min-h-28 resize-y"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="beta-feedback-contact" className="text-xs font-medium text-slate-700 dark:text-slate-300">联系方式（可选）</label>
              <Input
                id="beta-feedback-contact"
                value={contact}
                onChange={(event) => setContact(event.target.value)}
                placeholder="邮箱或其他联系方式"
              />
            </div>
            <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
              反馈包不包含 API Key、视频、字幕或完整文件路径。
            </p>
            {status && <p className="text-xs text-slate-600 dark:text-slate-300">{status}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>取消</Button>
            <Button
              onClick={exportFeedback}
              disabled={submitting || description.trim().length < 10 || !window.videoAnalyzer?.exportBetaFeedback}
            >
              {submitting ? "正在生成" : "生成反馈包"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
