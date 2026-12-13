export const favoritesKey = "schedule:favorites:v1";
export type Favorite = { mode: "student" | "teacher"; id: number };

export function isFavorite(items: Favorite[], mode: Favorite["mode"], id: number) {
  return items.some(item => item.mode === mode && item.id === id);
}

export function parseFavorites(raw: string | null): Favorite[] {
  const result: Favorite[] = [];
  try {
    const items = JSON.parse(raw || "[]");
    if (!Array.isArray(items)) return [];
    for (const item of items) {
      if (!item || (item.mode !== "student" && item.mode !== "teacher")) continue;
      if (!Number.isSafeInteger(item.id) || item.id <= 0 || isFavorite(result, item.mode, item.id)) continue;
      result.push({ mode: item.mode, id: item.id });
    }
  } catch { return []; }
  return result;
}

export function toggleFavorite(items: Favorite[], mode: Favorite["mode"], id: number): Favorite[] {
  return isFavorite(items, mode, id)
    ? items.filter(item => item.mode !== mode || item.id !== id)
    : [{ mode, id }, ...items];
}
