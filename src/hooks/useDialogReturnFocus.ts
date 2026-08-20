import { useRef } from "react";

/** Capture the element that opened a controlled dialog before focus moves inside it. */
export function useDialogReturnFocus(open: boolean) {
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  if (open && !wasOpenRef.current && typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
    returnFocusRef.current = document.activeElement;
  }
  wasOpenRef.current = open;

  return returnFocusRef;
}
