"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api,
  ScheduleResponse,
  invalidateEtagCache,
  invalidateGroupStatusCache,
} from "./api";
import { cacheDirectoryList, readCachedDirectoryList, readStoredItem } from "./browserStorage";
import { purgePrivateClientCaches } from "./api/authStorage";
import {
  buildScheduleStorageKeys,
  clearWeekMemory,
  isWeekFresh,
  rememberPublicWeek,
  resolveCachedScheduleSnapshot,
  storeScheduleWeek,
} from "./schedule/scheduleCache";
import { useAuth } from "./auth";
import {
  addDaysToCalendarIso,
  calendarDateIsoToUtcDate,
  parseCalendarDateIso,
} from "./calendarDate";
import { formatKyivDateIso } from "./date";
import { checkScheduleHasSubgroups, extractSubgroupTeacherHints } from "./format";
import {
  ONBOARDING_CHANGE_EVENT,
  readStoredSetupComplete,
  saveHomeSchedule,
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

export function clearScheduleLocalStorageCache() {
  clearWeekMemory();
  purgePrivateClientCaches();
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
  clearWeekMemory();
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
  // Direct links can read a public week without changing the visitor’s home schedule.
  const isDirectLink = Boolean(initialGroupId || initialTeacherId || initialMode);
  const [isSetupComplete, setIsSetupComplete] = useState<boolean>(Boolean(includeCancelled) || Boolean(user));
  const [mode, setMode] = useState<"student" | "teacher">(initialMode ?? "student");
  const [groups, setGroups] = useState<import("./api").ReferenceRecord[]>(initialGroups);
  const [teachers, setTeachers] = useState<import("./api").ReferenceRecord[]>(
    () => initialTeachers.filter((t) => t.name && !t.name.includes("!"))
  );
  const [groupId, setGroupId] = useState<number | null>(initialGroupId ?? null);
  const [teacherId, setTeacherId] = useState<number | null>(initialTeacherId ?? null);
  const [today, setToday] = useState<ScheduleResponse | null>(null);
  const [week, setWeek] = useState<ScheduleResponse[]>([]);
  const [semesterStart, setSemesterStart] = useState<string | null>(null);
  const [loading, setLoading] = useState(() =>
    Boolean(includeCancelled || initialGroupId || initialTeacherId)
  );
  const [isUsingFallbackCache, setIsUsingFallbackCache] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastNetworkFetchAtRef = useRef<number>(0);

  // Зберігаємо точний зліпок поточних даних на екрані, щоб не викликати setWeek/setToday, якщо дані з мережі не змінилися
  const lastRenderedWeekJsonRef = useRef<string>("");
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
        if (!isDirectLink) setLoading(false);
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

      if (effectiveInitialMode) {
        setMode(effectiveInitialMode);
      } else {
        const savedMode = window.localStorage.getItem("schedule:mode");
        if (savedMode === "student" || savedMode === "teacher") {
          setMode(savedMode);
        }
      }

      if (effectiveInitialGroupId) {
        setGroupId(effectiveInitialGroupId);
      } else {
        const savedGid = Number(window.localStorage.getItem("schedule:groupId"));
        if (savedGid > 0) {
          setGroupId(savedGid);
        }
      }

      if (effectiveInitialTeacherId) {
        setTeacherId(effectiveInitialTeacherId);
      } else {
        const savedTid = Number(window.localStorage.getItem("schedule:teacherId"));
        if (savedTid > 0) {
          setTeacherId(savedTid);
        }
      }

      const savedSem = window.localStorage.getItem("schedule:semesterStart");
      if (parseCalendarDateIso(savedSem)) setSemesterStart(savedSem);
    } catch {}
  }, [initialGroupId, initialTeacherId, initialMode, includeCancelled, user, isDirectLink]);

  useEffect(() => {
    const syncSetup = () => {
      const setupDone = Boolean(includeCancelled) || Boolean(user) || readStoredSetupComplete();
      setIsSetupComplete(setupDone);
      if (!setupDone && !isDirectLink) setLoading(false);
    };
    window.addEventListener(ONBOARDING_CHANGE_EVENT, syncSetup);
    return () => window.removeEventListener(ONBOARDING_CHANGE_EVENT, syncSetup);
  }, [includeCancelled, user, isDirectLink]);

  useEffect(() => {
    const cachedGroupId = readStoredItem("schedule:groupId");
    const cachedTeacherId = readStoredItem("schedule:teacherId");
    const parsedCachedGroups = readCachedDirectoryList("schedule:groups");
    const parsedCachedTeachers = readCachedDirectoryList("schedule:teachers");

    const mountPath = initialPathnameRef.current || window.location.pathname;
    const needsUrlResolution =
      !initialGroupId &&
      !initialTeacherId &&
      (/^\/group\/[^/]+/.test(mountPath) || /^\/teacher\/[^/]+/.test(mountPath));

    const hasLocalDirectory = (initialGroups.length > 0 || parsedCachedGroups.length > 0) &&
      (initialTeachers.length > 0 || parsedCachedTeachers.length > 0);
    const setupDoneNow = Boolean(includeCancelled) || Boolean(user) || readStoredSetupComplete();
    if ((!setupDoneNow && !isDirectLink) || lastRenderedWeekJsonRef.current !== "") {
      setLoading(false);
    }

    // A stale directory may not know a new group or teacher in a shared URL.
    if (parsedCachedGroups.length && (!initialGroupId || parsedCachedGroups.some(g => g.id === initialGroupId))) {
      setGroups(parsedCachedGroups);
    }
    if (parsedCachedTeachers.length && (!initialTeacherId || parsedCachedTeachers.some(t => t.id === initialTeacherId))) {
      setTeachers(parsedCachedTeachers);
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
            setGroups(items);
            setTeachers(ts);
            cacheDirectoryList("schedule:groups", items);
            cacheDirectoryList("schedule:teachers", ts);
            if (items.length && ts.length) {
              try { window.localStorage.setItem("schedule:directoryCheckedAt", String(Date.now())); } catch {}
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
            if ((!setupDone && !isDirectLink) || lastRenderedWeekJsonRef.current !== "") {
              setLoading(false);
            }
          }
        });
    };

    let deferTimer: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;

    const age = Date.now() - Number(readStoredItem("schedule:directoryCheckedAt"));
    const knownGroup = !initialGroupId || parsedCachedGroups.some(group => group.id === initialGroupId);
    const knownTeacher = !initialTeacherId || parsedCachedTeachers.some(teacher => teacher.id === initialTeacherId);
    if (!user && !includeCancelled && age >= 0 && age < 300_000 && knownGroup && knownTeacher &&
        parsedCachedGroups.length && parsedCachedTeachers.length && (!needsUrlResolution || resolvedFromCache)) return;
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
  }, [initialGroupId, initialTeacherId, initialMode, initialGroups, initialTeachers, includeCancelled, user, isDirectLink]);

  const toggleMode = (newMode: "student" | "teacher", persist = true) => {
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
    if (!isSetupComplete || !persist) return;
    try {
      window.localStorage.setItem("schedule:mode", newMode);
    } catch {}
  };

  const canReadWeek = isDirectLink || isSetupComplete || includeCancelled || Boolean(user);
  const activeTargetId = mode === "student" ? groupId : teacherId;
  const currentDateKey = formatKyivDateIso(weekAnchorDate);
  const directoryReady = !activeTargetId && (mode === "student" ? groups.length > 0 : teachers.length > 0);
  const cacheRequest = useMemo(() => ({
    mode,
    groupId,
    teacherId,
    dateKey: currentDateKey,
    includeCancelled,
    matchesInitialSsrSeed: !includeCancelled && initialWeek.length > 0 &&
      currentDateKey === initialWeekStartIso && mode === (initialMode ?? "student") &&
      (mode === "student" ? groupId === initialGroupId : teacherId === initialTeacherId),
    initialWeek,
    initialWeekJson,
    initialSeedToday,
  }), [
    mode, groupId, teacherId, currentDateKey, includeCancelled, initialWeek,
    initialWeekStartIso, initialMode, initialGroupId, initialTeacherId, initialWeekJson, initialSeedToday,
  ]);

  // Key verified data by request so a previous owner's week cannot seed the next owner's history.
  const [verified, setVerified] = useState<{ request: typeof cacheRequest; days: ScheduleResponse[] } | null>(null);
  const verifiedWeek = verified?.request === cacheRequest ? verified.days : null;

  // Read the week once after commit and before paint. An interrupted render must
  // never mark its data as visible or suppress an identical network response.
  useIsomorphicLayoutEffect(() => {
    setVerified(null);
    if (!canReadWeek) return;
    if (mode === "student" ? !groupId : !teacherId) {
      lastRenderedWeekJsonRef.current = "";
      setWeek([]);
      setToday(null);
      if (directoryReady) setLoading(false);
      return;
    }

    const dateKey = formatKyivDateIso(weekAnchorDate);
    const targetGroupId = mode === "student" ? (groupId as number) : undefined;
    const targetTeacherId = mode === "teacher" ? (teacherId as number) : undefined;

    let isSubscribed = true;
    let activeAbortController: AbortController | null = null;
    let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
    let prefetchController: AbortController | null = null;
    // Only warm the adjacent week that a visitor actually points at or focuses.
    const warmWeek = (event: Event) => {
      if (includeCancelled || document.hidden || !navigator.onLine || !(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>("button[data-week-offset]");
      if (!button || button.disabled) return;
      const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
      if (connection?.saveData || connection?.effectiveType?.includes("2g")) return;
      if (prefetchTimer !== null) clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(() => {
        prefetchTimer = null;
        if (!isSubscribed || document.hidden || button.disabled || !button.matches(":hover, :focus-visible")) return;
        const adjDateKey = addDaysToCalendarIso(dateKey, button.dataset.weekOffset === "1" ? 7 : -7);
        const keys = buildScheduleStorageKeys({ mode, groupId, teacherId, dateKey: adjDateKey, includeCancelled });
        if (isWeekFresh(keys) || prefetchController) return;
        const controller = new AbortController();
        prefetchController = controller;
        api.week(targetGroupId, targetTeacherId, calendarDateIsoToUtcDate(adjDateKey), includeCancelled, controller.signal)
          .then(days => {
            if (isSubscribed && !controller.signal.aborted && days?.length) storeScheduleWeek(keys, days, "prefetch");
          })
          .catch(() => {})
          .finally(() => { prefetchController = null; });
      }, 140);
    };
    if (!includeCancelled) {
      document.addEventListener("pointerover", warmWeek);
      document.addEventListener("focusin", warmWeek);
    }

    let visible: { key: string; estimated: boolean } | null = null;
    const fetchSchedule = (forceNetwork = false, silentRevalidate = false) => {
      const { keys, snapshot } = resolveCachedScheduleSnapshot(cacheRequest);
      const keepVisible = silentRevalidate && visible?.key === keys.memKey;
      const usedCrossWeekFallback = Boolean(snapshot?.kind === "fallback" && !snapshot.isSameWeek);

      setIsUsingFallbackCache(false);
      if (snapshot && !usedCrossWeekFallback) {
        visible = { key: keys.memKey, estimated: false };
        setError(null);
        if (snapshot.kind === "ssr") rememberPublicWeek(keys, snapshot.rawJson);
        if (lastRenderedWeekJsonRef.current !== snapshot.rawJson) {
          lastRenderedWeekJsonRef.current = snapshot.rawJson;
          if (snapshot.today) setToday(snapshot.today);
          setWeek(snapshot.week);
        }
        setLoading(false);
        if (snapshot.kind === "memory" && !forceNetwork && snapshot.isFresh) {
          if (!includeCancelled) setVerified({ request: cacheRequest, days: snapshot.week });
          return;
        }
      } else if (!keepVisible) {
        // Never display a different week's estimated lessons while the actual week is loading.
        visible = null;
        setError(null);
        lastRenderedWeekJsonRef.current = "";
        setWeek([]);
        setToday(null);
        setLoading(true);
      }

      activeAbortController?.abort();
      const requestController =
        typeof AbortController !== "undefined" ? new AbortController() : null;
      activeAbortController = requestController;

      api
        .week(targetGroupId, targetTeacherId, weekAnchorDate, includeCancelled, requestController?.signal)
        .then((weekResponse) => {
          if (!isSubscribed || requestController?.signal.aborted) return;
          const { today: todayResponse, rawJson: incomingWeekJson } =
            storeScheduleWeek(keys, weekResponse, "active");
          try {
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

          if (lastRenderedWeekJsonRef.current !== incomingWeekJson) {
            lastRenderedWeekJsonRef.current = incomingWeekJson;
            setToday(todayResponse);
            setWeek(weekResponse);
          }

          visible = { key: keys.memKey, estimated: false };
          if (!includeCancelled) setVerified({ request: cacheRequest, days: weekResponse });
          lastNetworkFetchAtRef.current = Date.now();
          setIsUsingFallbackCache(false);
          setError(null);

        })
        .catch(() => {
          if (!isSubscribed || requestController?.signal.aborted) return;
          if (keepVisible) {
            setIsUsingFallbackCache(Boolean(visible?.estimated));
            return;
          }
          if (!snapshot) {
            setError("Не вдалося завантажити розклад.");
          } else if (usedCrossWeekFallback) {
            visible = { key: keys.memKey, estimated: true };
            lastRenderedWeekJsonRef.current = snapshot.rawJson;
            setToday(snapshot.today);
            setWeek(snapshot.week);
            setIsUsingFallbackCache(true);
          }
        })
        .finally(() => {
          if (activeAbortController === requestController) activeAbortController = null;
          if (isSubscribed && !requestController?.signal.aborted) setLoading(false);
        });
    };

    fetchSchedule();

    const handleScheduleRefresh = () => fetchSchedule(true, true);
    const handleClassroomAccessChange = () => {
      clearWeekMemory();
      invalidateEtagCache();
      invalidateGroupStatusCache();
      fetchSchedule(true, true);
    };
    const handleVisibilityOrOnline = (event: Event) => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (event.type !== "online" && (activeAbortController || navigator.onLine === false)) return;
      if (event.type !== "online" && Date.now() - lastNetworkFetchAtRef.current < 25_000) return;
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
            if (!activeAbortController && navigator.onLine !== false && document.visibilityState === "visible" &&
                Date.now() - lastNetworkFetchAtRef.current >= 25_000) {
              fetchSchedule(true, true);
            }
          }, 120_000)
        : null;

    return () => {
      isSubscribed = false;
      activeAbortController?.abort();
      if (prefetchTimer !== null) clearTimeout(prefetchTimer);
      prefetchController?.abort();
      document.removeEventListener("pointerover", warmWeek);
      document.removeEventListener("focusin", warmWeek);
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
    canReadWeek, mode, groupId, teacherId, weekAnchorDate, includeCancelled, user,
    directoryReady, cacheRequest,
  ]);

  useEffect(() => {
    let active = true;
    const storedStart = readStoredItem("schedule:semesterStart");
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
  const updateGroupId = (id: number | null, persist = true) => {
    setGroupId(id);
    if (persist && isSetupComplete && id !== null) {
      try { window.localStorage.setItem("schedule:groupId", String(id)); } catch {}
    }
  };

  const updateTeacherId = (id: number | null, persist = true) => {
    setTeacherId(id);
    if (persist && isSetupComplete && id !== null) {
      try { window.localStorage.setItem("schedule:teacherId", String(id)); } catch {}
    }
  };

  const completeSetup = (selectedMode: "student" | "teacher", id: number) => {
    const saved = saveHomeSchedule(selectedMode, id);
    if (saved || !isDirectLink) setIsSetupComplete(true);
    return saved;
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
    verifiedWeek,
    semesterStart,
    loading,
    isUsingFallbackCache,
    error,
    setToday,
    setWeek,
    updateLesson,
    removeLesson,
    addLesson,
  };
}
