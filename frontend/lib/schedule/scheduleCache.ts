import type { ScheduleResponse } from "../api";
import { addDaysToCalendarIso, diffCalendarDays, diffCalendarWeeks, parseCalendarDateIso } from "../calendarDate";
import { formatKyivDateIso } from "../date";

const memoryCache = new Map<
  string,
  { time: number; today: ScheduleResponse; week: ScheduleResponse[]; rawJson: string }
>();
const CACHE_TTL = 1000 * 60 * 5; // 5 хвилин без зайвих фонових запитів

/**
 * Очищає застарілі тижні з localStorage (зберігає лише останні maxWeeksToKeep тижнів),
 * щоб сховище браузера на мобільних телефонах не роздувалося.
 */
function pruneOldScheduleCache(targetKey: string, maxWeeksToKeep = 6) {
  if (typeof window === "undefined") return;
  try {
    const prefix = `schedule:week:${targetKey}:`;
    const entries: { key: string; date: string }[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        const m = k.match(/:(\d{4}-\d{2}-\d{2})/);
        entries.push({ key: k, date: m ? m[1] : "" });
      }
    }
    if (entries.length > maxWeeksToKeep) {
      entries.sort((a, b) => a.date.localeCompare(b.date));
      const toRemove = entries.slice(0, entries.length - maxWeeksToKeep);
      for (const item of toRemove) {
        window.localStorage.removeItem(item.key);
        window.localStorage.removeItem(`schedule:fetched_at:${item.key}`);
      }
    }
  } catch {}
}

type CachedWeekSnapshot =
  | {
      kind: "memory";
      today: ScheduleResponse | null;
      week: ScheduleResponse[];
      rawJson: string;
      isFresh: boolean;
    }
  | {
      kind: "storage" | "ssr";
      today: ScheduleResponse | null;
      week: ScheduleResponse[];
      rawJson: string;
    }
  | {
      kind: "fallback";
      today: ScheduleResponse | null;
      week: ScheduleResponse[];
      rawJson: string;
      isSameWeek: boolean;
    };

function getScheduleAuthSignature(
  mode: "student" | "teacher",
  groupId: number | null
): string {
  if (typeof window === "undefined") return "guest";
  try {
    const uid = window.localStorage.getItem("schedule:classroom_google_user_id") || "";
    const email = window.localStorage.getItem("schedule:classroom_linked_email") || "";
    const linkedGid = window.localStorage.getItem("schedule:classroom_linked_group_id") || "";
    const pin = window.localStorage.getItem("college_schedule_teacher_pin") ? "pin" : "";
    const adminSess = window.localStorage.getItem("schedule:has_admin_session") ? "adm" : "";
    const hasAuth = Boolean(
      adminSess ||
        (mode === "teacher" && pin) ||
        (mode === "student" && (uid || email) && (!linkedGid || Number(linkedGid) === groupId))
    );
    return hasAuth ? `auth:${uid}:${email}:${linkedGid}:${pin}:${adminSess}` : "guest";
  } catch {
    return "guest";
  }
}

export function buildScheduleStorageKeys(params: {
  mode: "student" | "teacher";
  groupId: number | null;
  teacherId: number | null;
  dateKey: string;
  includeCancelled: boolean;
  publicOnly?: boolean;
}) {
  const { mode, groupId, teacherId, dateKey, includeCancelled } = params;
  const authSig = params.publicOnly ? "guest" : getScheduleAuthSignature(mode, groupId);
  const storageTier = authSig.startsWith("auth:") ? ":auth" : ":guest";
  const targetKey = mode === "student" ? `groupId:${groupId}` : `teacherId:${teacherId}`;
  const cancelSuffix = includeCancelled ? ":all" : "";
  const todayKey = `schedule:today:${targetKey}${cancelSuffix}${storageTier}`;
  const weekKey = `schedule:week:${targetKey}:${dateKey}${cancelSuffix}${storageTier}`;
  const memKey = `${todayKey}|${weekKey}|${authSig}`;
  return { authSig, storageTier, targetKey, cancelSuffix, dateKey, todayKey, weekKey, memKey };
}

export function clearWeekMemory() {
  memoryCache.clear();
}

export function isWeekFresh(keys: ReturnType<typeof buildScheduleStorageKeys>) {
  const cached = memoryCache.get(keys.memKey);
  if (cached && Date.now() - cached.time < CACHE_TTL) return true;
  try {
    const fetched = Number(window.localStorage.getItem(`schedule:fetched_at:${keys.weekKey}`));
    return Date.now() - fetched < CACHE_TTL && Boolean(window.localStorage.getItem(keys.weekKey));
  } catch {
    return false;
  }
}

// Keep the server-rendered week across navigations even when the API is offline.
// It is a fallback, not a successful API refresh, so it must not bump fetched_at.
export function rememberPublicWeek(keys: ReturnType<typeof buildScheduleStorageKeys>, rawJson: string) {
  if (keys.storageTier !== ":guest" || keys.cancelSuffix) return;
  try {
    const store = window.localStorage;
    const saved = store.getItem(keys.weekKey);
    if (saved && parseWeek(saved, keys.dateKey)) return;
    store.removeItem(`schedule:fetched_at:${keys.weekKey}`);
    store.setItem(keys.weekKey, rawJson);
    pruneOldScheduleCache(keys.targetKey);
  } catch {
    // The in-page schedule remains usable without persistent storage.
  }
}

export function storeScheduleWeek(
  keys: ReturnType<typeof buildScheduleStorageKeys>,
  week: ScheduleResponse[],
  source: "active" | "prefetch"
) {
  const time = Date.now();
  const date = formatKyivDateIso(new Date(time));
  const today = week.find(day => day.date === date) ?? week[0] ??
    { date, week_type: "both", lessons: [] };
  const rawJson = JSON.stringify(week);
  const entry = { time, week, today, rawJson };
  memoryCache.delete(keys.memKey);
  memoryCache.set(keys.memKey, entry);
  if (memoryCache.size > 12) {
    const oldest = memoryCache.keys().next().value;
    if (oldest) memoryCache.delete(oldest);
  }
  try {
    // The grades view still reads this summary. The pager only reads week-specific data.
    if (source === "active") window.localStorage.setItem(keys.todayKey, JSON.stringify(today));
    const previous = window.localStorage.getItem(keys.weekKey);
    if (previous !== rawJson) window.localStorage.setItem(keys.weekKey, rawJson);
    window.localStorage.setItem(`schedule:fetched_at:${keys.weekKey}`, String(time));
    if (!previous) pruneOldScheduleCache(keys.targetKey);
  } catch {
    // Private browsing or an exhausted storage quota still allows in-memory navigation.
  }
  return entry;
}

function parseWeek(raw: string, start: string): ScheduleResponse[] | null {
  try {
    const days: ScheduleResponse[] = JSON.parse(raw);
    if (!Array.isArray(days) || !days.length || days.length > 7) return null;
    const end = addDaysToCalendarIso(start, 6);
    const valid = days.every((day, index) => day && parseCalendarDateIso(day.date) &&
      day.date >= start && day.date <= end && (!index || days[index - 1].date < day.date) &&
      Array.isArray(day.lessons) && day.lessons.every(lesson =>
        Number.isInteger(lesson?.lesson_number) && typeof lesson.time === "string"
      ));
    return valid ? days : null;
  } catch {
    return null;
  }
}

function findFallbackScheduleFromStorage(params: {
  targetKey: string;
  dateKey: string;
  cancelSuffix: string;
  storageTier: string;
  includeCancelled: boolean;
}): Extract<CachedWeekSnapshot, { kind: "fallback" }> | null {
  const { targetKey, dateKey, cancelSuffix, storageTier, includeCancelled } = params;
  try {
    // Only an authenticated view may fall back to the public copy.
    if (storageTier === ":auth") {
      const exactRaw = window.localStorage.getItem(
        `schedule:week:${targetKey}:${dateKey}${cancelSuffix}:guest`
      );
      const week = exactRaw && parseWeek(exactRaw, dateKey);
      if (exactRaw && week) {
        return { kind: "fallback", today: week[0], week, rawJson: exactRaw, isSameWeek: true };
      }
    }

    // Never present a remapped week as editable lessons in the admin view.
    if (includeCancelled) return null;
    const prefix = `schedule:week:${targetKey}:`;
    let bestDate = "";
    let bestRaw: string | null = null;
    let bestSameParity = false;
    let bestWeekDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      if (storageTier === ":guest" && k.endsWith(":auth")) continue;
      const isAllKey = k.includes(":all:");
      if (Boolean(includeCancelled) !== isAllKey) continue;
      const m = k.match(/:(\d{4}-\d{2}-\d{2})(?::|$)/);
      const dStr = m?.[1] ?? "";
      if (!parseCalendarDateIso(dStr) || dStr === dateKey) continue;
      const weekDist = Math.abs(diffCalendarWeeks(dStr, dateKey));
      const sameParity = weekDist % 2 === 0;
      const isBetter =
        !bestRaw ||
        (sameParity !== bestSameParity
          ? sameParity
          : weekDist !== bestWeekDist
            ? weekDist < bestWeekDist
            : dStr > bestDate);
      if (isBetter) {
        bestDate = dStr;
        bestRaw = window.localStorage.getItem(k);
        bestSameParity = sameParity;
        bestWeekDist = weekDist;
      }
    }

    if (bestRaw) {
      const parsedWeek = parseWeek(bestRaw, bestDate);
      if (parsedWeek) {
        const remappedWeek: ScheduleResponse[] = parsedWeek.map(dayItem => {
          // A partial cache can start midweek or omit a holiday. Preserve weekdays.
          const mappedIso = addDaysToCalendarIso(dateKey, diffCalendarDays(dayItem.date, bestDate));
          const safeLessons = dayItem.lessons
            .filter((l) => !l.is_replacement && !l.is_cancelled && !l.event_type && !l.moved_to_date)
            .map((l) => {
              if (!l.note || !l.note.includes("[TASK")) return l;
              const cleanedNote = l.note
                .split("\n")
                .filter((line) => !line.trim().startsWith("[TASK"))
                .join("\n")
                .trim();
              return { ...l, note: cleanedNote || null };
            });
          return {
            ...dayItem,
            estimatedFrom: dayItem.date,
            date: mappedIso,
            lessons: safeLessons,
          };
        });
        return {
          kind: "fallback",
          today: remappedWeek[0] ?? null,
          week: remappedWeek,
          rawJson: JSON.stringify(remappedWeek),
          isSameWeek: false,
        };
      }
    }
  } catch {}
  return null;
}

export function resolveCachedScheduleSnapshot(params: {
  mode: "student" | "teacher";
  groupId: number | null;
  teacherId: number | null;
  dateKey: string;
  includeCancelled: boolean;
  matchesInitialSsrSeed: boolean;
  initialWeek: ScheduleResponse[];
  initialWeekJson: string;
  initialSeedToday: ScheduleResponse | null;
}): {
  keys: ReturnType<typeof buildScheduleStorageKeys>;
  snapshot: CachedWeekSnapshot | null;
} {
  const {
    mode,
    groupId,
    teacherId,
    dateKey,
    includeCancelled,
    matchesInitialSsrSeed,
    initialWeek,
    initialWeekJson,
    initialSeedToday,
  } = params;
  const keys = buildScheduleStorageKeys({
    mode,
    groupId,
    teacherId,
    dateKey,
    includeCancelled,
  });

  // A freshly downloaded public week may be newer than an old signed-in copy.
  // Never prefer a public snapshot in the editor or while refreshing private data online.
  if (!includeCancelled && keys.storageTier === ":auth" && typeof navigator !== "undefined" && !navigator.onLine) {
    try {
      const guest = keys.weekKey.replace(/:auth$/, ":guest");
      const store = window.localStorage;
      if (Number(store.getItem("schedule:fetched_at:" + guest)) > Number(store.getItem("schedule:fetched_at:" + keys.weekKey))) {
        const rawJson = store.getItem(guest);
        const week = rawJson && parseWeek(rawJson, dateKey);
        if (rawJson && week) {
          const todayIso = formatKyivDateIso();
          const today = week.find(day => day.date === todayIso) ?? week[0];
          return { keys, snapshot: { kind: "storage", today, week, rawJson } };
        }
      }
    } catch { /* Storage is optional. */ }
  }
  const memCached = memoryCache.get(keys.memKey);
  if (memCached) {
    return {
      keys,
      snapshot: {
        kind: "memory",
        today: memCached.today,
        week: memCached.week,
        rawJson: memCached.rawJson,
        isFresh: Date.now() - memCached.time < CACHE_TTL,
      },
    };
  }

  try {
    const rawJson = window.localStorage.getItem(keys.weekKey);
    const week = rawJson && parseWeek(rawJson, dateKey);
    if (rawJson && week) {
      const todayIso = formatKyivDateIso(new Date());
      const today = week.find(day => day.date === todayIso) ?? week[0];
      return { keys, snapshot: { kind: "storage", today, week, rawJson } };
    }
  } catch {
    // Continue with server data when local storage is unavailable.
  }

  if (matchesInitialSsrSeed && keys.storageTier === ":guest") {
    return {
      keys,
      snapshot: {
        kind: "ssr",
        today: initialSeedToday,
        week: initialWeek,
        rawJson: initialWeekJson,
      },
    };
  }

  const fallback = findFallbackScheduleFromStorage({
    targetKey: keys.targetKey,
    dateKey,
    cancelSuffix: keys.cancelSuffix,
    storageTier: keys.storageTier,
    includeCancelled,
  });
  if (fallback) {
    return { keys, snapshot: fallback };
  }

  return { keys, snapshot: null };
}
