export const FIRST_USE_FUNNEL_STORAGE_KEY = "clipiq-first-use-funnel-v1";

export type FirstUseEventName =
  | "first_task_imported"
  | "first_task_confirmed"
  | "first_task_started"
  | "first_task_completed"
  | "first_playback"
  | "first_review"
  | "first_export";

export type FirstUseEvent = {
  name: FirstUseEventName;
  occurredAt: string;
  context?: Record<string, string | number | boolean>;
};

export function readFirstUseFunnel(): FirstUseEvent[] {
  try {
    const raw = window.localStorage.getItem(FIRST_USE_FUNNEL_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Records each first-use milestone once on this device. No event is uploaded. */
export function trackFirstUseEvent(
  name: FirstUseEventName,
  context?: FirstUseEvent["context"],
): boolean {
  const current = readFirstUseFunnel();
  if (current.some((event) => event.name === name)) return false;

  const event: FirstUseEvent = { name, occurredAt: new Date().toISOString(), context };
  try {
    window.localStorage.setItem(FIRST_USE_FUNNEL_STORAGE_KEY, JSON.stringify([...current, event]));
    window.dispatchEvent(new CustomEvent("clipiq:first-use", { detail: event }));
    return true;
  } catch {
    return false;
  }
}
