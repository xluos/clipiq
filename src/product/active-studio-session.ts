const ACTIVE_SESSION_KEY = "clipiq-active-session-id";

export function activeStudioSessionId(): string | null {
  try {
    return window.sessionStorage.getItem(ACTIVE_SESSION_KEY);
  } catch {
    return null;
  }
}

export function setActiveStudioSessionId(id: string | null): void {
  try {
    if (id) window.sessionStorage.setItem(ACTIVE_SESSION_KEY, id);
    else window.sessionStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // sessionStorage may be unavailable in browser privacy modes.
  }
}
