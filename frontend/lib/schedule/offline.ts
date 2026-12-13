import { BACKEND_API_URL } from "../site";
import { addDaysToCalendarIso } from "../calendarDate";
import { formatKyivDateIso, getKyivInitialWeekAnchor } from "../date";
import { readStoredItem } from "../browserStorage";
import { favoritesKey, parseFavorites, type Favorite } from "./favorites";
import { completeWeek, publicWeek } from "./publicWeek";
import { buildScheduleStorageKeys, storeScheduleWeek } from "./scheduleCache";

export function offlineTargets(includeFavorites: boolean): Favorite[] {
  const mode = readStoredItem("schedule:mode") === "teacher" ? "teacher" : "student";
  const id = Number(readStoredItem(mode === "teacher" ? "schedule:teacherId" : "schedule:groupId"));
  const favorites = includeFavorites ? parseFavorites(readStoredItem(favoritesKey)) : [];
  if (!Number.isSafeInteger(id) || id <= 0) return favorites;
  return [{ mode, id }, ...favorites.filter(item => item.mode !== mode || item.id !== id)];
}

export function offlineWeeks() {
  const monday = formatKyivDateIso(getKyivInitialWeekAnchor());
  return [monday, addDaysToCalendarIso(monday, 7)];
}

function keysFor(owner: Favorite, dateKey: string) {
  return buildScheduleStorageKeys({
    mode: owner.mode, dateKey, includeCancelled: false,
    groupId: owner.mode === "student" ? owner.id : null,
    teacherId: owner.mode === "teacher" ? owner.id : null,
    publicOnly: true,
  });
}

export function savedTime(owner: Favorite, start: string) {
  const key = keysFor(owner, start).weekKey;
  const time = Number(readStoredItem("schedule:fetched_at:" + key));
  if (!time || !Number.isFinite(time)) return null;
  try {
    return completeWeek(JSON.parse(readStoredItem(key) || "[]"), start) ? time : null;
  } catch { return null; }
}

export async function savePublicWeek(owner: Favorite, start: string, signal: AbortSignal) {
  if (!navigator.onLine) throw new Error("offline");
  const params = new URLSearchParams({ target_date: start });
  params.set(owner.mode === "student" ? "group_id" : "teacher_id", String(owner.id));
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, 12000);
  signal.addEventListener("abort", cancel);
  try {
    if (signal.aborted) throw new Error("cancelled");
    const response = await fetch(BACKEND_API_URL + "/api/schedule/week?" + params, {
      credentials: "omit", cache: "no-store", signal: controller.signal,
    });
    if (!response.ok) throw new Error("unavailable");
    const days = await response.json();
    if (signal.aborted || !completeWeek(days, start)) throw new Error("incomplete");
    const keys = keysFor(owner, start);
    const entry = storeScheduleWeek(keys, publicWeek(days), "prefetch");
    if (readStoredItem(keys.weekKey) !== entry.rawJson || savedTime(owner, start) !== entry.time) {
      throw new Error("storage");
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}


export async function refreshOffline(signal: AbortSignal) {
  const run = async () => {
    const setting = readStoredItem("schedule:offline-auto:v1");
    if (setting !== "all" && setting !== "main") return;
    const starts = offlineWeeks();
    for (const owner of offlineTargets(setting === "all")) {
      for (const monday of starts) {
        if (signal.aborted || !navigator.onLine || document.hidden ||
            setting !== readStoredItem("schedule:offline-auto:v1")) return;
        const age = Date.now() - (savedTime(owner, monday) ?? 0);
        if (age >= 0 && age < 3600000) continue;
        try { await savePublicWeek(owner, monday, signal); }
        catch { return; } // Keep the previous good copy on a partial response or a storage error.
      }
    }
  };
  if (navigator.locks) await navigator.locks.request("schedule:refresh-offline", { ifAvailable: true }, lock => lock && run());
  else await run();
}
