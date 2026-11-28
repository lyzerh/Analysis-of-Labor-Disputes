export function resolveBrowserLocalStorage(): Storage | undefined {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function readVersionedJson<T>(
  key: string,
  deserialize: (parsed: unknown) => T,
  fallback: () => T,
  storage: Storage | undefined = resolveBrowserLocalStorage(),
): T {
  if (!storage) return fallback();
  try {
    const raw = storage.getItem(key);
    if (!raw) return fallback();
    return deserialize(JSON.parse(raw));
  } catch {
    return fallback();
  }
}

export function writeVersionedJson(
  key: string,
  value: unknown,
  storage: Storage | undefined = resolveBrowserLocalStorage(),
  options: { onError?: (error: unknown) => void; rethrow?: boolean } = {},
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    options.onError?.(error);
    if (options.rethrow) throw error;
    return false;
  }
}

export function removeVersionedStorageKey(
  key: string,
  storage: Storage | undefined = resolveBrowserLocalStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Best-effort removal must not break callers.
  }
}
