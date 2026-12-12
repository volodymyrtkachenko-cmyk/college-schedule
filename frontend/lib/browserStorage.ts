import type { ReferenceRecord } from "./api";

// Accessing the localStorage property itself can throw in private or embedded browsers.
export function readStoredItem(key: string): string | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

type DirectoryKey = "schedule:teachers" | "schedule:groups";

export function readCachedDirectoryList(key: DirectoryKey): ReferenceRecord[] {
  const raw = readStoredItem(key);
  if (!raw) return [];
  try {
    const items = JSON.parse(raw);
    if (!Array.isArray(items) || !items.every(item =>
      Number.isSafeInteger(item?.id) && item.id > 0 && typeof item.name === "string" && item.name.trim()
    )) return [];
    return key === "schedule:teachers" ? items.filter(item => !item.name.includes("!")) : items;
  } catch {
    return [];
  }
}

export function cacheDirectoryList(key: DirectoryKey, items: ReferenceRecord[]) {
  try {
    const value = JSON.stringify(items);
    if (readStoredItem(key) !== value) window.localStorage.setItem(key, value);
  } catch {
    // Directory data is still available in React state when storage is full.
  }
}
