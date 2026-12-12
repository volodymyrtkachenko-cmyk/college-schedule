"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api,
  ScheduleResponse,
  invalidateEtagCache,
  invalidateGroupStatusCache,
} from "./api";
import { purgePrivateClientCaches } from "./api/authStorage";
import { useAuth } from "./auth";
import {
  addDaysToCalendarIso,
  calendarDateIsoToUtcDate,
  diffCalendarWeeks,
  getCalendarWeekdayMon0,
  parseCalendarDateIso,
} from "./calendarDate";
import { formatKyivDateIso } from "./date";
import { checkScheduleHasSubgroups, extractSubgroupTeacherHints } from "./format";
import {
  ONBOARDING_CHANGE_EVENT,
  readStoredSetupComplete,
  writeStoredSetupComplete,
} from "./onboarding";
import { findTeacherBySlug } from "./slug";

function safeDecodePathnameSegment(raw: string): string {
  let decoded = raw;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  return decoded;
}

function matchEntityFromPathname(
  pathname: string,
  groupsList: import("./api").ReferenceRecord[],
  teachersList: import("./api").ReferenceRecord[]
): { mode: "student"; id: number } | { mode: "teacher"; id: number } | null {
  const groupMatch = pathname.match(/^\/group\/([^/]+)/);
  if (groupMatch && groupsList.length > 0) {
    const rawCode = safeDecodePathnameSegment(groupMatch[1]).trim().toLowerCase();
    const found = groupsList.find((g) => g.name.toLowerCase() === rawCode);
    if (found) return { mode: "student", id: found.id };
  }
  const teacherMatch = pathname.match(/^\/teacher\/([^/]+)/);
  if (teacherMatch && teachersList.length > 0) {
    const rawSlug = safeDecodePathnameSegment(teacherMatch[1]).trim();
    const found = findTeacherBySlug(teachersList, rawSlug);
    if (found) return { mode: "teacher", id: found.id };
  }
  return null;
}

const memoryCache = new Map<
  string,
  { time: number; today: ScheduleResponse; week: ScheduleResponse[]; rawJson: string }
>();
const CACHE_TTL = 1000 * 60 * 5; // 5 хвилин без зайвих фонових запитів

export function clearScheduleLocalStorageCache() {
  memoryCache.clear();
  purgePrivateClientCaches();
}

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

/**
 * Обмежує розростання допоміжних групових кешів (завдання груп, підказки підгруп, часи синхронізації)
 * у межах останніх переглянутих груп, щоб не вичерпати 5 MB ліміт localStorage на Safari iOS.
 */
export function pruneGroupAuxiliaryCaches(
  activeGroupIds: ReadonlyArray<number | null | undefined> = [],
  maxExtraGroups = 8
) {
  if (typeof window === "undefined") return;
  try {
    const keepIds = new Set<string>();
    const savedGid = window.localStorage.getItem("schedule:groupId");
    const linkedGid = window.localStorage.getItem("schedule:classroom_linked_group_id");
    if (savedGid) keepIds.add(savedGid);
    if (linkedGid) keepIds.add(linkedGid);
    for (const id of activeGroupIds) {
      if (id != null && Number.isFinite(Number(id)) && Number(id) > 0) {
        keepIds.add(String(id));
      }
    }

    try {
      const recentRaw = window.localStorage.getItem("schedule:recent_groups");
      const recent = recentRaw ? JSON.parse(recentRaw) : [];
      if (Array.isArray(recent)) {
        for (const rid of recent.slice(0, maxExtraGroups)) {
          if (rid != null) keepIds.add(String(rid));
        }
      }
    } catch {}

    const auxPrefixes = [
      "schedule:classroom_group_tasks:",
      "schedule:has_subgroups:",
      "schedule:subgroup_hints:",
      "schedule:last_synced_at:",
    ];
    const discoveredIds: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      for (const prefix of auxPrefixes) {
        if (key.startsWith(prefix)) {
          const gidStr = key.slice(prefix.length).trim();
          if (gidStr && !keepIds.has(gidStr) && !discoveredIds.includes(gidStr)) {
            discoveredIds.push(gidStr);
          }
          break;
        }
      }
    }

    const overflow = Math.max(0, discoveredIds.length - maxExtraGroups);
    if (overflow > 0) {
      for (const dropId of discoveredIds.slice(0, overflow)) {
        for (const prefix of auxPrefixes) {
          window.localStorage.removeItem(`${prefix}${dropId}`);
        }
      }
    }
  } catch {}
}

/**
 * За замовчуванням НЕ стираємо localStorage, щоб розклад ніколи не зникав у скелетони
 * і не блимав перед очима користувача під час фонової синхронізації.
 */
export function invalidateScheduleCache(forceClearStorage = false) {
  memoryCache.clear();
  invalidateEtagCache();
  invalidateGroupStatusCache();
  if (forceClearStorage) {
    clearScheduleLocalStorageCache();
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("schedule:refresh"));
  }
}

export function useOnlineStatus() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

const EMPTY_DIRECTORY: import("./api").ReferenceRecord[] = [];
const EMPTY_SCHEDULE_WEEK: ScheduleResponse[] = [];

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
  groupId: number | null,
  teacherId: number | null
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

function buildScheduleStorageKeys(params: {
  mode: "student" | "teacher";
  groupId: number | null;
  teacherId: number | null;
  dateKey: string;
  includeCancelled: boolean;
}) {
  const { mode, groupId, teacherId, dateKey, includeCancelled } = params;
  const authSig = getScheduleAuthSignature(mode, groupId, teacherId);
  const storageTier = authSig.startsWith("auth:") ? ":auth" : ":guest";
  const targetKey = mode === "student" ? `groupId:${groupId}` : `teacherId:${teacherId}`;
  const cancelSuffix = includeCancelled ? ":all" : "";
  const todayKey = `schedule:today:${targetKey}${cancelSuffix}${storageTier}`;
  const weekKey = `schedule:week:${targetKey}:${dateKey}${cancelSuffix}${storageTier}`;
  const memKey = `${todayKey}|${weekKey}|${authSig}`;
  return { authSig, storageTier, targetKey, cancelSuffix, todayKey, weekKey, memKey };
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
    const tiers = storageTier === ":auth" ? [":auth", ":guest"] : [":guest"];
    for (const tier of tiers) {
      const exactRaw = window.localStorage.getItem(
        `schedule:week:${targetKey}:${dateKey}${cancelSuffix}${tier}`
      );
      if (exactRaw) {
        const parsedWeek = JSON.parse(exactRaw) as ScheduleResponse[];
        if (Array.isArray(parsedWeek) && parsedWeek.length > 0) {
          return {
            kind: "fallback",
            today: parsedWeek[0],
            week: parsedWeek,
            rawJson: exactRaw,
            isSameWeek: true,
          };
        }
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
      if (!dStr) continue;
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
      const parsedWeek = JSON.parse(bestRaw) as ScheduleResponse[];
      if (Array.isArray(parsedWeek) && parsedWeek.length > 0) {
        const isSameWeek = bestDate === dateKey;
        const remappedWeek: ScheduleResponse[] = parsedWeek.map((dayItem, idx) => {
          const mappedIso = addDaysToCalendarIso(dateKey, idx);
          const safeLessons = isSameWeek
            ? dayItem.lessons
            : (dayItem.lessons || [])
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
            estimatedFrom: isSameWeek ? undefined : dayItem.date,
            date: mappedIso,
            lessons: safeLessons,
          };
        });
        return {
          kind: "fallback",
          today: remappedWeek[0] ?? null,
          week: remappedWeek,
          rawJson: JSON.stringify(remappedWeek),
          isSameWeek,
        };
      }
    }
  } catch {}
  return null;
}

function resolveCachedScheduleSnapshot(params: {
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
    const cachedToday = window.localStorage.getItem(keys.todayKey);
    const cachedWeek = window.localStorage.getItem(keys.weekKey);
    if (cachedWeek) {
      const parsedWeek = JSON.parse(cachedWeek) as ScheduleResponse[];
      if (Array.isArray(parsedWeek) && parsedWeek.length > 0) {
        const todayIso = formatKyivDateIso(new Date());
        const parsedToday = cachedToday
          ? (JSON.parse(cachedToday) as ScheduleResponse)
          : (parsedWeek.find((d) => d.date === todayIso) ?? parsedWeek[0]);
        return {
          keys,
          snapshot: {
            kind: "storage",
            today: parsedToday,
            week: parsedWeek,
            rawJson: cachedWeek,
          },
        };
      }
    }
  } catch {
    try {
      window.localStorage.removeItem(keys.todayKey);
      window.localStorage.removeItem(keys.weekKey);
    } catch {}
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

export function useSchedule(
  weekAnchorDate: Date,
  includeCancelled = false,
  initialGroups: import("./api").ReferenceRecord[] = EMPTY_DIRECTORY,
  initialTeachers: import("./api").ReferenceRecord[] = EMPTY_DIRECTORY,
  initialGroupId?: number | null,
  initialTeacherId?: number | null,
  initialMode?: "student" | "teacher",
  initialWeek: ScheduleResponse[] = EMPTY_SCHEDULE_WEEK,
  initialWeekStartIso?: string
) {
  const { user } = useAuth();

  const initialSeedToday = useMemo(
    () =>
      initialWeek.length > 0
        ? initialWeek.find((d) => d.lessons && d.lessons.length > 0) ?? initialWeek[0]
        : null,
    [initialWeek]
  );
  const initialWeekJson = useMemo(
    () => (initialWeek.length > 0 ? JSON.stringify(initialWeek) : ""),
    [initialWeek]
  );
  const hasInitialGuestAuth =
    typeof window === "undefined" ||
    getScheduleAuthSignature(
      initialMode ?? "student",
      initialGroupId ?? null,
      initialTeacherId ?? null
    ) === "guest";
  const hasInitialSeedOnMount = Boolean(
    !includeCancelled &&
      hasInitialGuestAuth &&
      initialWeek.length > 0 &&
      initialWeekStartIso &&
      formatKyivDateIso(weekAnchorDate) === initialWeekStartIso &&
      ((initialMode ?? "student") === "student" ? Boolean(initialGroupId) : Boolean(initialTeacherId))
  );

  const [isSetupComplete, setIsSetupComplete] = useState<boolean>(Boolean(includeCancelled) || Boolean(user));
  const [mode, setMode] = useState<"student" | "teacher">(initialMode ?? "student");
  const [groups, setGroups] = useState<import("./api").ReferenceRecord[]>(initialGroups);
  const [teachers, setTeachers] = useState<import("./api").ReferenceRecord[]>(
    initialTeachers.filter((t) => t.name && !t.name.includes("!"))
  );
  const [groupId, setGroupId] = useState<number | null>(initialGroupId ?? null);
  const [teacherId, setTeacherId] = useState<number | null>(initialTeacherId ?? null);
  const [today, setToday] = useState<ScheduleResponse | null>(() =>
    hasInitialSeedOnMount ? initialSeedToday : null
  );
  const [week, setWeek] = useState<ScheduleResponse[]>(() =>
    hasInitialSeedOnMount ? initialWeek : []
  );
  const [semesterStart, setSemesterStart] = useState<string | null>(null);
  const [loading, setLoading] = useState(() =>
    Boolean(includeCancelled || initialGroupId || initialTeacherId) ? !hasInitialSeedOnMount : false
  );
  const [isSlowNetwork, setIsSlowNetwork] = useState(false);
  const [isUsingFallbackCache, setIsUsingFallbackCache] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isCacheFresh, setIsCacheFresh] = useState(false);
  const [initialFetchSettled, setInitialFetchSettled] = useState(false);
  const lastNetworkFetchAtRef = useRef<number>(0);

  // Зберігаємо точний зліпок поточних даних на екрані, щоб не викликати setWeek/setToday, якщо дані з мережі не змінилися
  const lastRenderedWeekJsonRef = useRef<string>(hasInitialSeedOnMount ? initialWeekJson : "");
  const initialPathnameRef = useRef<string>(
    typeof window !== "undefined" ? window.location.pathname : ""
  );

  // Миттєве підняття кешу ДО першого кадру (0 мс старт без скелетонів і без сплэш-екрана)
  useIsomorphicLayoutEffect(() => {
    try {
      const mountPath = initialPathnameRef.current || window.location.pathname;
      const urlMatchedInitial =
        !initialGroupId && !initialTeacherId
          ? matchEntityFromPathname(mountPath, initialGroups, initialTeachers)
          : null;

      const effectiveInitialGroupId =
        initialGroupId ?? (urlMatchedInitial?.mode === "student" ? urlMatchedInitial.id : undefined);
      const effectiveInitialTeacherId =
        initialTeacherId ?? (urlMatchedInitial?.mode === "teacher" ? urlMatchedInitial.id : undefined);
      const effectiveInitialMode = initialMode ?? urlMatchedInitial?.mode;

      const setupDone = Boolean(includeCancelled) || Boolean(user) || readStoredSetupComplete();
      setIsSetupComplete(setupDone);

      if (!setupDone) {
        // Незнайомий користувач не повинен чекати мережеві таймери чи бачити групу 75:
        // одразу знімаємо loading і залишаємо дефолтну групу порожньою до вибору в онбордингу.
        setLoading(false);
        if (effectiveInitialGroupId) setGroupId(effectiveInitialGroupId);
        if (effectiveInitialTeacherId) setTeacherId(effectiveInitialTeacherId);
        if (effectiveInitialMode) setMode(effectiveInitialMode);
        return;
      }

      if (effectiveInitialGroupId) {
        if (!window.localStorage.getItem("schedule:groupId")) {
          window.localStorage.setItem("schedule:groupId", String(effectiveInitialGroupId));
        }
        if (!window.localStorage.getItem("schedule:mode")) {
          window.localStorage.setItem("schedule:mode", "student");
        }
      }
      if (effectiveInitialTeacherId) {
        if (!window.localStorage.getItem("schedule:teacherId")) {
          window.localStorage.setItem("schedule:teacherId", String(effectiveInitialTeacherId));
        }
        if (!window.localStorage.getItem("schedule:mode")) {
          window.localStorage.setItem("schedule:mode", "teacher");
        }
      }

      let resolvedMode: "student" | "teacher" = effectiveInitialMode ?? mode;
      if (effectiveInitialMode) {
        setMode(effectiveInitialMode);
      } else {
        const savedMode = window.localStorage.getItem("schedule:mode");
        if (savedMode === "student" || savedMode === "teacher") {
          resolvedMode = savedMode;
          setMode(savedMode);
        }
      }

      let resolvedGid = effectiveInitialGroupId ?? groupId;
      if (effectiveInitialGroupId) {
        setGroupId(effectiveInitialGroupId);
      } else {
        const savedGid = Number(window.localStorage.getItem("schedule:groupId"));
        if (savedGid > 0) {
          resolvedGid = savedGid;
          setGroupId(savedGid);
        }
      }

      let resolvedTid = effectiveInitialTeacherId ?? teacherId;
      if (effectiveInitialTeacherId) {
        setTeacherId(effectiveInitialTeacherId);
      } else {
        const savedTid = Number(window.localStorage.getItem("schedule:teacherId"));
        if (savedTid > 0) {
          resolvedTid = savedTid;
          setTeacherId(savedTid);
        }
      }

      const savedSem = window.localStorage.getItem("schedule:semesterStart");
      if (parseCalendarDateIso(savedSem)) setSemesterStart(savedSem);

      const uid = window.localStorage.getItem("schedule:classroom_google_user_id") || "";
      const email = window.localStorage.getItem("schedule:classroom_linked_email") || "";
      const linkedGid = window.localStorage.getItem("schedule:classroom_linked_group_id") || "";
      const pin = window.localStorage.getItem("college_schedule_teacher_pin") ? "pin" : "";
      const adminSess = window.localStorage.getItem("schedule:has_admin_session") ? "adm" : "";
      const hasAuth = Boolean(
        adminSess ||
          (resolvedMode === "teacher" && pin) ||
          (resolvedMode === "student" && (uid || email) && (!linkedGid || Number(linkedGid) === resolvedGid))
      );
      const storageTier = hasAuth ? ":auth" : ":guest";
      const targetKey = resolvedMode === "student" ? `groupId:${resolvedGid}` : `teacherId:${resolvedTid}`;
      const cancelSuffix = includeCancelled ? ":all" : "";
      const dateKey = formatKyivDateIso(weekAnchorDate);

      const todayKey = `schedule:today:${targetKey}${cancelSuffix}${storageTier}`;
      const weekKey = `schedule:week:${targetKey}:${dateKey}${cancelSuffix}${storageTier}`;

      const cachedToday = window.localStorage.getItem(todayKey);
      const cachedWeek = window.localStorage.getItem(weekKey);
      if (cachedWeek) {
        const parsedWeek = JSON.parse(cachedWeek) as ScheduleResponse[];
        if (Array.isArray(parsedWeek) && parsedWeek.length > 0) {
          const todayIso = formatKyivDateIso(new Date());
          const parsedToday = cachedToday
            ? (JSON.parse(cachedToday) as ScheduleResponse)
            : (parsedWeek.find((d) => d.date === todayIso) ?? parsedWeek[0]);
          lastRenderedWeekJsonRef.current = cachedWeek;
          setToday(parsedToday);
          setWeek(parsedWeek);
          setLoading(false);
          const fetchedAt = Number(window.localStorage.getItem(`schedule:fetched_at:${weekKey}`) || "0");
          if (fetchedAt > 0 && Date.now() - fetchedAt < 3 * 60 * 1000) {
            setIsCacheFresh(true);
          }
        }
      }
    } catch {}
  }, [initialGroupId, initialTeacherId, initialMode, includeCancelled, user]);

  useEffect(() => {
    const syncSetup = () => {
      const setupDone = Boolean(includeCancelled) || Boolean(user) || readStoredSetupComplete();
      setIsSetupComplete(setupDone);
      if (!setupDone) setLoading(false);
    };
    window.addEventListener(ONBOARDING_CHANGE_EVENT, syncSetup);
    return () => window.removeEventListener(ONBOARDING_CHANGE_EVENT, syncSetup);
  }, [includeCancelled, user]);

  useEffect(() => {
    const cachedGroupId = window.localStorage.getItem("schedule:groupId");
    const cachedTeacherId = window.localStorage.getItem("schedule:teacherId");
    const cachedGroups = window.localStorage.getItem("schedule:groups");
    const cachedTeachers = window.localStorage.getItem("schedule:teachers");

    const mountPath = initialPathnameRef.current || window.location.pathname;
    const needsUrlResolution =
      !initialGroupId &&
      !initialTeacherId &&
      (/^\/group\/[^/]+/.test(mountPath) || /^\/teacher\/[^/]+/.test(mountPath));

    let hasLocalDirectory = initialGroups.length > 0 && initialTeachers.length > 0;
    let parsedCachedGroups: import("./api").ReferenceRecord[] = [];
    let parsedCachedTeachers: import("./api").ReferenceRecord[] = [];

    const setupDoneNow = Boolean(includeCancelled) || Boolean(user) || readStoredSetupComplete();
    if (!setupDoneNow) {
      setLoading(false);
    }

    if (cachedGroups) {
      try {
        const items = JSON.parse(cachedGroups) as import("./api").ReferenceRecord[];
        if (items.length > 0) {
          parsedCachedGroups = items;
          setGroups(items);
          hasLocalDirectory = true;
          if (!setupDoneNow || lastRenderedWeekJsonRef.current !== "") {
            setLoading(false);
          }
        }
      } catch {
        window.localStorage.removeItem("schedule:groups");
      }
    }

    if (cachedTeachers) {
      try {
        const rawItems = JSON.parse(cachedTeachers) as import("./api").ReferenceRecord[];
        const items = rawItems.filter((t) => t.name && !t.name.includes("!"));
        if (items.length > 0) {
          parsedCachedTeachers = items;
          setTeachers(items);
        }
      } catch {
        window.localStorage.removeItem("schedule:teachers");
      }
    }

    const applyUrlOrStorageResolution = (
      gList: import("./api").ReferenceRecord[],
      tList: import("./api").ReferenceRecord[],
      allowFallbackToStorage: boolean
    ) => {
      const currentSetupDone = Boolean(includeCancelled) || Boolean(user) || readStoredSetupComplete();
      if (needsUrlResolution) {
        const matched = matchEntityFromPathname(mountPath, gList, tList);
        if (matched) {
          if (currentSetupDone) {
            setIsSetupComplete(true);
            try {
              if (!window.localStorage.getItem("schedule:mode")) {
                window.localStorage.setItem("schedule:mode", matched.mode);
              }
              if (matched.mode === "student" && !window.localStorage.getItem("schedule:groupId")) {
                window.localStorage.setItem("schedule:groupId", String(matched.id));
              }
              if (matched.mode === "teacher" && !window.localStorage.getItem("schedule:teacherId")) {
                window.localStorage.setItem("schedule:teacherId", String(matched.id));
              }
            } catch {}
          }
          setMode(matched.mode);
          if (matched.mode === "student") setGroupId(matched.id);
          else setTeacherId(matched.id);
          return true;
        }
      }
      if (allowFallbackToStorage && currentSetupDone) {
        let resolvedStorageMode: "student" | "teacher" = initialMode ?? "student";
        if (!initialMode) {
          try {
            const savedMode = window.localStorage.getItem("schedule:mode");
            if (savedMode === "teacher" || savedMode === "student") resolvedStorageMode = savedMode;
          } catch {}
        }
        if ((resolvedStorageMode === "student" || Boolean(includeCancelled)) && !initialGroupId && parsedCachedGroups.length > 0) {
          const parsedGid = Number(cachedGroupId);
          setGroupId(parsedGid > 0 ? parsedGid : (parsedCachedGroups[0]?.id ?? null));
        }
        if ((resolvedStorageMode === "teacher" || Boolean(includeCancelled)) && !initialTeacherId && parsedCachedTeachers.length > 0) {
          const parsedTid = Number(cachedTeacherId);
          setTeacherId(parsedTid > 0 ? parsedTid : (parsedCachedTeachers[0]?.id ?? null));
        }
      }
      return false;
    };

    const resolvedFromCache = applyUrlOrStorageResolution(
      parsedCachedGroups.length > 0 ? parsedCachedGroups : initialGroups,
      parsedCachedTeachers.length > 0 ? parsedCachedTeachers : initialTeachers,
      true
    );

    let cancelled = false;
    const loadDirectory = () => {
      Promise.all([api.directory.groups(), api.directory.teachers()])
        .then(([items, rawTs]) => {
          if (cancelled) return;
          const ts = (rawTs || []).filter((t: any) => t.name && !t.name.includes("!"));
          if (user && user.role === "editor") {
            setTeachers([]);
            const allowed = items.filter((g: any) => (user.allowed_groups || []).includes(g.id));
            setGroups(allowed);
          } else {
            const newGroupsJson = JSON.stringify(items);
            const newTeachersJson = JSON.stringify(ts);
            if (window.localStorage.getItem("schedule:groups") !== newGroupsJson) {
              setGroups(items);
              window.localStorage.setItem("schedule:groups", newGroupsJson);
            }
            if (window.localStorage.getItem("schedule:teachers") !== newTeachersJson) {
              setTeachers(ts);
              window.localStorage.setItem("schedule:teachers", newTeachersJson);
            }
            if (needsUrlResolution) {
              applyUrlOrStorageResolution(items, ts, false);
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) {
            const setupDone =
              Boolean(includeCancelled) || Boolean(user) || readStoredSetupComplete();
            if (!setupDone || lastRenderedWeekJsonRef.current !== "") {
              setLoading(false);
            }
          }
        });
    };

    let deferTimer: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;

    if (hasLocalDirectory && (!needsUrlResolution || resolvedFromCache)) {
      if (typeof window !== "undefined" && "requestIdleCallback" in window) {
        idleId = (window as any).requestIdleCallback(loadDirectory, { timeout: 2000 });
      } else {
        deferTimer = setTimeout(loadDirectory, 1000);
      }
    } else {
      loadDirectory();
    }

    return () => {
      cancelled = true;
      if (deferTimer) clearTimeout(deferTimer);
      if (idleId !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        (window as any).cancelIdleCallback(idleId);
      }
    };
  }, [initialGroupId, initialTeacherId, initialMode, initialGroups, initialTeachers, includeCancelled, user]);

  const toggleMode = (newMode: "student" | "teacher") => {
    setMode(newMode);
    if (newMode === "teacher" && !teacherId) {
      let fallbackTid: number | null = null;
      try {
        const savedTid = Number(window.localStorage.getItem("schedule:teacherId"));
        if (savedTid > 0) fallbackTid = savedTid;
      } catch {}
      setTeacherId(fallbackTid ?? teachers[0]?.id ?? null);
    } else if (newMode === "student" && !groupId) {
      let fallbackGid: number | null = null;
      try {
        const savedGid = Number(window.localStorage.getItem("schedule:groupId"));
        if (savedGid > 0) fallbackGid = savedGid;
      } catch {}
      setGroupId(fallbackGid ?? groups[0]?.id ?? null);
    }
    try {
      window.localStorage.setItem("schedule:mode", newMode);
    } catch {}
  };

  const activeTargetId = mode === "student" ? groupId : teacherId;
  const currentDateKey = formatKyivDateIso(weekAnchorDate);
  const initialSyncKey =
    hasInitialSeedOnMount && typeof window !== "undefined"
      ? `${initialMode ?? "student"}:${
          (initialMode ?? "student") === "student" ? initialGroupId : initialTeacherId
        }:${formatKyivDateIso(weekAnchorDate)}:${includeCancelled ? 1 : 0}`
      : "";
  const [syncState, setSyncState] = useState<{ key: string; json: string }>(() => ({
    key: initialSyncKey,
    json: hasInitialSeedOnMount ? initialWeekJson : "",
  }));

  const scheduleSyncKey =
    typeof window !== "undefined" &&
    (Boolean(includeCancelled) || isSetupComplete || Boolean(user)) &&
    activeTargetId
      ? `${mode}:${activeTargetId}:${currentDateKey}:${includeCancelled ? 1 : 0}`
      : "";

  if (scheduleSyncKey && scheduleSyncKey !== syncState.key) {
    const matchesSeedNow =
      !includeCancelled &&
      initialWeek.length > 0 &&
      Boolean(initialWeekStartIso) &&
      currentDateKey === initialWeekStartIso &&
      mode === (initialMode ?? "student") &&
      (mode === "student" ? groupId === initialGroupId : teacherId === initialTeacherId);
    const { snapshot } = resolveCachedScheduleSnapshot({
      mode,
      groupId,
      teacherId,
      dateKey: currentDateKey,
      includeCancelled,
      matchesInitialSsrSeed: matchesSeedNow,
      initialWeek,
      initialWeekJson,
      initialSeedToday,
    });
    if (snapshot) {
      const nextJson = snapshot.rawJson;
      setSyncState({ key: scheduleSyncKey, json: nextJson });
      if (nextJson !== lastRenderedWeekJsonRef.current) {
        lastRenderedWeekJsonRef.current = nextJson;
        if (snapshot.today) setToday(snapshot.today);
        setWeek(snapshot.week);
      }
      setIsUsingFallbackCache(false);
      setLoading(false);
      setError(null);
    } else {
      setSyncState({ key: scheduleSyncKey, json: syncState.json });
      setLoading(true);
    }
  }

  useEffect(() => {
    if (!includeCancelled && !isSetupComplete && !user) {
      return;
    }
    if (mode === "student" && !groupId) {
      lastRenderedWeekJsonRef.current = "";
      setWeek([]);
      setToday(null);
      if (groups.length > 0) setLoading(false);
      return;
    }
    if (mode === "teacher" && !teacherId) {
      lastRenderedWeekJsonRef.current = "";
      setWeek([]);
      setToday(null);
      if (teachers.length > 0) setLoading(false);
      return;
    }

    const dateKey = formatKyivDateIso(weekAnchorDate);
    const targetGroupId = mode === "student" ? (groupId as number) : undefined;
    const targetTeacherId = mode === "teacher" ? (teacherId as number) : undefined;

    let isSubscribed = true;
    let activeAbortController: AbortController | null = null;
    let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
    const prefetchControllers: AbortController[] = [];

    const scheduleAdjacentPrefetch = () => {
      if (includeCancelled) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (typeof navigator !== "undefined") {
        const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
        if (connection?.saveData || connection?.effectiveType?.includes("2g")) return;
      }
      if (prefetchTimer !== null) clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(() => {
        prefetchTimer = null;
        if (!isSubscribed) return;
        const todayIsoNow = formatKyivDateIso(new Date());
        const isWeekdayNow = getCalendarWeekdayMon0(todayIsoNow) < 5;
        for (const offsetDays of [-7, 7]) {
          const adjDateKey = addDaysToCalendarIso(dateKey, offsetDays);
          const adjKeys = buildScheduleStorageKeys({
            mode,
            groupId,
            teacherId,
            dateKey: adjDateKey,
            includeCancelled,
          });
          try {
            const fetched = Number(window.localStorage.getItem(`schedule:fetched_at:${adjKeys.weekKey}`));
            if (fetched && Date.now() - fetched < CACHE_TTL && window.localStorage.getItem(adjKeys.weekKey)) continue;
          } catch {}
          const cachedMem = memoryCache.get(adjKeys.memKey);
          if (cachedMem && Date.now() - cachedMem.time < CACHE_TTL) {
            continue;
          }
          const controller =
            typeof AbortController !== "undefined" ? new AbortController() : null;
          if (controller) prefetchControllers.push(controller);
          api
            .week(
              targetGroupId,
              targetTeacherId,
              calendarDateIsoToUtcDate(adjDateKey),
              includeCancelled,
              controller?.signal
            )
            .then((adjWeekResponse) => {
              if (!isSubscribed || controller?.signal.aborted) return;
              if (!Array.isArray(adjWeekResponse) || adjWeekResponse.length === 0) return;
              const adjJson = JSON.stringify(adjWeekResponse);
              const adjMatchingDay = isWeekdayNow
                ? adjWeekResponse.find((d) => d.date === todayIsoNow)
                : undefined;
              const adjTodayResponse: ScheduleResponse = adjMatchingDay ??
                adjWeekResponse[0] ?? {
                  date: adjDateKey,
                  week_type: "both",
                  lessons: [],
                };
              try {
                window.localStorage.setItem(adjKeys.weekKey, adjJson);
                window.localStorage.setItem(`schedule:fetched_at:${adjKeys.weekKey}`, String(Date.now()));
                pruneOldScheduleCache(adjKeys.targetKey, 6);
              } catch {}
              const liveSig = getScheduleAuthSignature(mode, groupId, teacherId);
              const liveTier = liveSig.startsWith("auth:") ? ":auth" : ":guest";
              const liveTodayKey = `schedule:today:${adjKeys.targetKey}${adjKeys.cancelSuffix}${liveTier}`;
              const liveWeekKey = `schedule:week:${adjKeys.targetKey}:${adjDateKey}${adjKeys.cancelSuffix}${liveTier}`;
              memoryCache.set(`${liveTodayKey}|${liveWeekKey}|${liveSig}`, {
                time: Date.now(),
                today: adjTodayResponse,
                week: adjWeekResponse,
                rawJson: adjJson,
              });
            })
            .catch(() => {});
        }
      }, 180);
    };

    const fetchSchedule = (forceNetwork = false, silentRevalidate = false) => {
      const matchesInitialSsrSeed =
        !includeCancelled &&
        initialWeek.length > 0 &&
        Boolean(initialWeekStartIso) &&
        dateKey === initialWeekStartIso &&
        mode === (initialMode ?? "student") &&
        (mode === "student" ? groupId === initialGroupId : teacherId === initialTeacherId);

      const { keys, snapshot } = resolveCachedScheduleSnapshot({
        mode,
        groupId,
        teacherId,
        dateKey,
        includeCancelled,
        matchesInitialSsrSeed,
        initialWeek,
        initialWeekJson,
        initialSeedToday,
      });
      const { targetKey, todayKey, weekKey } = keys;

      const hasCachedSchedule = Boolean(snapshot);
      const usedCrossWeekFallback = Boolean(snapshot?.kind === "fallback" && !snapshot.isSameWeek);

      if (snapshot) {
        if (lastRenderedWeekJsonRef.current !== snapshot.rawJson) {
          lastRenderedWeekJsonRef.current = snapshot.rawJson;
          if (snapshot.today) setToday(snapshot.today);
          setWeek(snapshot.week);
        }
        setIsUsingFallbackCache(false);
        setLoading(false);
        if (snapshot.kind === "memory" && !forceNetwork && snapshot.isFresh) {
          setIsSlowNetwork(false);
          setIsCacheFresh(true);
          setInitialFetchSettled(true);
          scheduleAdjacentPrefetch();
          return;
        }
      } else if (!silentRevalidate) {
        setLoading(true);
      }

      setError(null);

      const nowKyiv = new Date();
      const todayIso = formatKyivDateIso(nowKyiv);
      const isWeekday = getCalendarWeekdayMon0(todayIso) < 5;

      activeAbortController?.abort();
      const requestController =
        typeof AbortController !== "undefined" ? new AbortController() : null;
      activeAbortController = requestController;

      api
        .week(targetGroupId, targetTeacherId, weekAnchorDate, includeCancelled, requestController?.signal)
        .then((weekResponse) => {
          if (!isSubscribed || requestController?.signal.aborted) return;
          const matchingDay = isWeekday ? weekResponse.find((d) => d.date === todayIso) : undefined;
          const todayResponse: ScheduleResponse = matchingDay ??
            weekResponse[0] ?? {
              date: todayIso,
              week_type: "both",
              lessons: [],
            };

          const incomingWeekJson = JSON.stringify(weekResponse);
          const incomingTodayJson = JSON.stringify(todayResponse);

          try {
            window.localStorage.setItem(todayKey, incomingTodayJson);
            window.localStorage.setItem(weekKey, incomingWeekJson);
            window.localStorage.setItem(`schedule:fetched_at:${weekKey}`, String(Date.now()));
            pruneOldScheduleCache(targetKey, 6);
            if (mode === "student" && targetGroupId) {
              const allLessons = weekResponse.flatMap((d) => d.lessons || []);
              window.localStorage.setItem(
                `schedule:has_subgroups:${targetGroupId}`,
                checkScheduleHasSubgroups(allLessons) ? "1" : "0"
              );
              window.localStorage.setItem(
                `schedule:subgroup_hints:${targetGroupId}`,
                JSON.stringify(extractSubgroupTeacherHints(allLessons))
              );
              pruneGroupAuxiliaryCaches([targetGroupId]);
            }
          } catch {}

          const liveAuthSig = getScheduleAuthSignature(mode, groupId, teacherId);
          const liveStorageTier = liveAuthSig.startsWith("auth:") ? ":auth" : ":guest";
          const liveTodayKey = `schedule:today:${targetKey}${keys.cancelSuffix}${liveStorageTier}`;
          const liveWeekKey = `schedule:week:${targetKey}:${dateKey}${keys.cancelSuffix}${liveStorageTier}`;
          memoryCache.set(`${liveTodayKey}|${liveWeekKey}|${liveAuthSig}`, {
            time: Date.now(),
            today: todayResponse,
            week: weekResponse,
            rawJson: incomingWeekJson,
          });

          // КЛЮЧОВЕ ВИПРАВЛЕННЯ БЛІКУ:
          // Оновлюємо React-стейт ТІЛЬКИ якщо розклад реально змінився порівняно з тим, що вже на екрані!
          if (lastRenderedWeekJsonRef.current !== incomingWeekJson) {
            lastRenderedWeekJsonRef.current = incomingWeekJson;
            setToday(todayResponse);
            setWeek(weekResponse);
          }

          lastNetworkFetchAtRef.current = Date.now();
          setIsCacheFresh(true);
          setInitialFetchSettled(true);
          setIsUsingFallbackCache(false);
          setIsSlowNetwork(false);
          setError(null);
          scheduleAdjacentPrefetch();
        })
        .catch(() => {
          if (!isSubscribed || requestController?.signal.aborted) return;
          setInitialFetchSettled(true);
          setIsSlowNetwork(false);
          if (!hasCachedSchedule) {
            setError("Слабке з'єднання з інтернетом. Не вдалося завантажити розклад із сервера.");
          } else if (usedCrossWeekFallback) {
            setIsUsingFallbackCache(true);
          }
        })
        .finally(() => {
          if (isSubscribed && !requestController?.signal.aborted) setLoading(false);
        });
    };

    fetchSchedule();

    const handleScheduleRefresh = () => fetchSchedule(true, true);
    const handleClassroomAccessChange = () => {
      memoryCache.clear();
      invalidateEtagCache();
      invalidateGroupStatusCache();
      fetchSchedule(true, true);
    };
    const handleVisibilityOrOnline = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (Date.now() - lastNetworkFetchAtRef.current < 25_000) return;
      fetchSchedule(true, true);
    };

    window.addEventListener("schedule:refresh", handleScheduleRefresh);
    window.addEventListener("teacher-access-changed", handleClassroomAccessChange);
    window.addEventListener("classroom-access-changed", handleClassroomAccessChange);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityOrOnline);
    }
    window.addEventListener("focus", handleVisibilityOrOnline);
    window.addEventListener("online", handleVisibilityOrOnline);

    const liveInterval =
      typeof globalThis.setInterval === "function"
        ? globalThis.setInterval(() => {
            if (typeof document !== "undefined" && document.visibilityState === "visible") {
              fetchSchedule(true, true);
            }
          }, 120_000)
        : null;

    return () => {
      isSubscribed = false;
      activeAbortController?.abort();
      if (prefetchTimer !== null) clearTimeout(prefetchTimer);
      for (const c of prefetchControllers) c.abort();
      if (liveInterval !== null && typeof globalThis.clearInterval === "function") {
        globalThis.clearInterval(liveInterval);
      }
      window.removeEventListener("schedule:refresh", handleScheduleRefresh);
      window.removeEventListener("teacher-access-changed", handleClassroomAccessChange);
      window.removeEventListener("classroom-access-changed", handleClassroomAccessChange);
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", handleVisibilityOrOnline);
      }
      window.removeEventListener("focus", handleVisibilityOrOnline);
      window.removeEventListener("online", handleVisibilityOrOnline);
    };
  }, [
    isSetupComplete, mode, groupId, teacherId, weekAnchorDate, includeCancelled, user,
    groups.length, teachers.length, initialMode, initialGroupId, initialTeacherId,
    initialSeedToday, initialWeek, initialWeekJson, initialWeekStartIso,
  ]);

  useEffect(() => {
    let active = true;
    const storedStart = window.localStorage.getItem("schedule:semesterStart");
    const cachedSemesterStart = parseCalendarDateIso(storedStart) ? storedStart : null;
    if (cachedSemesterStart) setSemesterStart(cachedSemesterStart);

    const fetchSemesterStart = () => {
      api.settings
        .semesterStart()
        .then((setting) => {
          if (typeof setting?.value !== "string" || !parseCalendarDateIso(setting.value)) return;
          if (active && setting.value !== cachedSemesterStart) {
            setSemesterStart(setting.value);
          }
          try {
            window.localStorage.setItem("schedule:semesterStart", setting.value);
          } catch {}
        })
        .catch(() => {});
    };

    if (!cachedSemesterStart) {
      fetchSemesterStart();
      return () => {
        active = false;
      };
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = (window as any).requestIdleCallback(fetchSemesterStart, { timeout: 2500 });
    } else {
      timer = setTimeout(fetchSemesterStart, 1000);
    }

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      if (idleId !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        (window as any).cancelIdleCallback(idleId);
      }
    };
  }, []);

  function updateLesson(lesson: import("./api").Lesson) {
    setToday(
      (value) =>
        value && {
          ...value,
          lessons: value.lessons.map((item) => (item.id === lesson.id ? lesson : item)),
        }
    );
    setWeek((days) =>
      days.map((day) => ({
        ...day,
        lessons: day.lessons.map((item) => (item.id === lesson.id ? lesson : item)),
      }))
    );
  }
  function removeLesson(id: number) {
    setToday(
      (value) => value && { ...value, lessons: value.lessons.filter((item) => item.id !== id) }
    );
    setWeek((days) =>
      days.map((day) => ({ ...day, lessons: day.lessons.filter((item) => item.id !== id) }))
    );
  }
  function addLesson(date: string, lesson: import("./api").Lesson) {
    setToday((value) =>
      value && value.date === date
        ? {
            ...value,
            lessons: [...value.lessons, lesson].sort((a, b) => a.lesson_number - b.lesson_number),
          }
        : value
    );
    setWeek((days) =>
      days.map((day) =>
        day.date === date
          ? {
              ...day,
              lessons: [...day.lessons, lesson].sort((a, b) => a.lesson_number - b.lesson_number),
            }
          : day
      )
    );
  }
  const updateGroupId = (id: number | null) => {
    setGroupId(id);
    if (id !== null) window.localStorage.setItem("schedule:groupId", id.toString());
  };

  const updateTeacherId = (id: number | null) => {
    setTeacherId(id);
    if (id !== null) window.localStorage.setItem("schedule:teacherId", id.toString());
  };

  const completeSetup = () => {
    writeStoredSetupComplete();
    setIsSetupComplete(true);
  };
  const resetSetup = () => {
    try {
      window.localStorage.removeItem("schedule:setupComplete");
    } catch {}
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(ONBOARDING_CHANGE_EVENT));
    }
    setIsSetupComplete(false);
  };

  return {
    isSetupComplete,
    completeSetup,
    resetSetup,
    mode,
    toggleMode,
    teachers,
    teacherId,
    setTeacherId: updateTeacherId,
    groups,
    groupId,
    setGroupId: updateGroupId,
    today,
    week,
    semesterStart,
    loading,
    isSlowNetwork,
    isUsingFallbackCache,
    isCacheFresh,
    initialFetchSettled,
    error,
    setToday,
    setWeek,
    updateLesson,
    removeLesson,
    addLesson,
  };
}
