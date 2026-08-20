const ACTIVE_COLLECTION_KEY = "clipiq-active-collection-id";

export function activeCollectionId(): string | null {
  try {
    return window.sessionStorage.getItem(ACTIVE_COLLECTION_KEY);
  } catch {
    return null;
  }
}

export function setActiveCollectionId(id: string | null): void {
  try {
    if (id) window.sessionStorage.setItem(ACTIVE_COLLECTION_KEY, id);
    else window.sessionStorage.removeItem(ACTIVE_COLLECTION_KEY);
  } catch {
    // sessionStorage may be unavailable in browser privacy modes.
  }
}
