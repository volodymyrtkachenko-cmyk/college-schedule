"use client";

import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReferenceRecord, ScheduleResponse } from "../../lib/api";
import {
  KYIV_DATE_FMT,
  formatKyivDateIso,
  getKyivInitialWeekAnchor,
  getKyivMaxPublicDateIso,
  getKyivTomorrowDateIso,
  getSyncedNow,
} from "../../lib/date";
import {
  addDaysToCalendarIso,
  calendarDateIsoToUtcDate,
  diffCalendarDays,
  getCalendarWeekdayMon0,
  getMondayCalendarIso,
} from "../../lib/calendarDate";
import { formatFullWeekRange } from "../../lib/format";
import { QuickJumpTarget, findGroupIdByName, findTeacherIdByName } from "../../lib/quickJump";
import { resolveNetDirection } from "../../lib/motion";
import {
  buildWeekDaysMini,
  canNavigateNextDayDate,
  canNavigateNextWeekDate,
  canNavigatePrevDayDate,
  canNavigatePrevWeekDate,
  clampWeekDayIndex,
  computeCurrentWeekNumber,
  computeHeaderLearningMode,
  formatCompactWeekRange,
  getActualTodayIndex,
  getEveningSelectedDayIndex,
  getKyivWeekday,
  isDateWithinBounds,
  isEveningAfterLessonsTime,
  resolveDisplayDaySchedule,
  resolveWeekType,
} from "../../lib/schedule";
import { readStoredItem } from "../../lib/browserStorage";
import { parseSharedPeriod, type SharedPeriod } from "../../lib/schedule/shareLink";
import { toTeacherSlug } from "../../lib/slug";
import { useMobileNav } from "../../lib/useMobileNav";
import { useRecentSelections } from "../../lib/useRecentSelections";
import { getPeriodMeta } from "../SchedulePeriodCard";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function resolveClockDate(ssrNowIso?: string): Date {
  if (ssrNowIso) {
    const parsed = new Date(ssrNowIso);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return getSyncedNow();
}

export interface ReturnTarget {
  mode: "student" | "teacher";
  id: number;
  label: string;
}

export function useWeekAnchor(ssrNowIso?: string, publicRoute = false) {
  // Static routes render PublicWeek until hydration. Choose the linked week before
  // the first client request so a slow response for today cannot replace it.
  const [sharedPeriod] = useState(() => publicRoute && typeof window !== "undefined"
    ? parseSharedPeriod(window.location.search, readStoredItem("schedule:semesterStart"), getKyivMaxPublicDateIso())
    : undefined);
  const [nowRefDate, setNowRefDate] = useState<Date>(() => resolveClockDate(ssrNowIso));
  const [weekAnchorDate, setWeekAnchorDate] = useState<Date>(() =>
    sharedPeriod ? calendarDateIsoToUtcDate(sharedPeriod.weekStart) : getKyivInitialWeekAnchor(resolveClockDate(ssrNowIso))
  );
  const lastActiveDateRef = useRef<string>(KYIV_DATE_FMT.format(resolveClockDate(ssrNowIso)));

  useIsomorphicLayoutEffect(() => {
    const liveNow = getSyncedNow();
    const liveIso = KYIV_DATE_FMT.format(liveNow);
    const liveAnchor = getKyivInitialWeekAnchor(liveNow);
    setNowRefDate(liveNow);
    if (liveIso !== lastActiveDateRef.current) {
      lastActiveDateRef.current = liveIso;
      if (sharedPeriod) return;
      const ssrAnchor = getKyivInitialWeekAnchor(resolveClockDate(ssrNowIso));
      setWeekAnchorDate((prev) =>
        Math.abs(prev.getTime() - ssrAnchor.getTime()) < 1000 * 60 * 60 * 24 ? liveAnchor : prev
      );
    }
  }, [ssrNowIso, sharedPeriod]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        const liveNow = getSyncedNow();
        const todayStr = KYIV_DATE_FMT.format(liveNow);
        if (todayStr !== lastActiveDateRef.current) {
          const prevAnchorIso = formatKyivDateIso(
            getKyivInitialWeekAnchor(calendarDateIsoToUtcDate(lastActiveDateRef.current))
          );
          lastActiveDateRef.current = todayStr;
          setNowRefDate(liveNow);
          setWeekAnchorDate((prev) => {
            if (sharedPeriod && formatKyivDateIso(prev) === sharedPeriod.weekStart) return prev;
            const currentAnchor = getKyivInitialWeekAnchor(liveNow);
            const wasPreviousCurrentWeek =
              formatKyivDateIso(prev) === prevAnchorIso ||
              Math.abs(prev.getTime() - currentAnchor.getTime()) <= 1000 * 60 * 60 * 24 * 7;
            return wasPreviousCurrentWeek ? currentAnchor : prev;
          });
        }
      }
    };
    window.addEventListener("visibilitychange", handleVisibility);
    return () => window.removeEventListener("visibilitychange", handleVisibility);
  }, [sharedPeriod]);

  const isCurrentWeek = useMemo(() => {
    const currentAnchor = getKyivInitialWeekAnchor(nowRefDate);
    return formatKyivDateIso(weekAnchorDate) === formatKyivDateIso(currentAnchor);
  }, [weekAnchorDate, nowRefDate]);

  const weekStartStr = useMemo(
    () => formatKyivDateIso(weekAnchorDate),
    [weekAnchorDate]
  );

  return { weekAnchorDate, setWeekAnchorDate, isCurrentWeek, weekStartStr, sharedPeriod };
}

interface UseScheduleSelectionParams {
  weekAnchorDate: Date;
  setWeekAnchorDate: React.Dispatch<React.SetStateAction<Date>>;
  isCurrentWeek: boolean;
  mode: "student" | "teacher";
  toggleMode: (target: "student" | "teacher", persist?: boolean) => void;
  groups: ReferenceRecord[];
  groupId: number | null;
  setGroupId: (id: number, persist?: boolean) => void;
  teachers: ReferenceRecord[];
  teacherId: number | null;
  setTeacherId: (id: number, persist?: boolean) => void;
  today: ScheduleResponse | null;
  week: ScheduleResponse[];
  semesterStart: string | null;
  completeSetup: (selectedMode: "student" | "teacher", id: number) => boolean;
  isSetupComplete?: boolean;
  isPrivilegedUser: boolean;
  setToast: (msg: string, type?: "success" | "error" | "info") => void;
  ssrNowIso?: string;
  sharedPeriod?: SharedPeriod | null;
  initialGroupId?: number;
  initialTeacherId?: number;
  initialMode?: "student" | "teacher";
}

export function useScheduleSelection({
  weekAnchorDate,
  setWeekAnchorDate,
  isCurrentWeek,
  mode,
  toggleMode,
  groups,
  groupId,
  setGroupId,
  teachers,
  teacherId,
  setTeacherId,
  today,
  week,
  semesterStart,
  completeSetup,
  isSetupComplete = false,
  isPrivilegedUser,
  setToast,
  ssrNowIso,
  sharedPeriod,
  initialGroupId,
  initialTeacherId,
  initialMode,
}: UseScheduleSelectionParams) {
  const [daySlideDir, setDaySlideDir] = useState<number>(0);
  const [dayMotionSeq, setDayMotionSeq] = useState<number>(0);
  const [weekSlideDir, setWeekSlideDir] = useState<number>(0);
  const [hasMotionInteracted, setHasMotionInteracted] = useState<boolean>(false);
  const [clockNow, setClockNow] = useState<Date>(() => resolveClockDate(ssrNowIso));
  const selectedTeacher = useMemo(
    () => teachers.find((t) => t.id === teacherId) || null,
    [teachers, teacherId]
  );

  const minDateIso = isPrivilegedUser ? null : (semesterStart ?? null);
  const maxDateIso = useMemo(
    () => (isPrivilegedUser ? null : getKyivMaxPublicDateIso(clockNow)),
    [isPrivilegedUser, clockNow]
  );

  const canNavigatePrevWeek = useMemo(
    () => canNavigatePrevWeekDate(weekAnchorDate, minDateIso),
    [weekAnchorDate, minDateIso]
  );
  const canNavigateNextWeek = useMemo(
    () => canNavigateNextWeekDate(weekAnchorDate, maxDateIso),
    [weekAnchorDate, maxDateIso]
  );

  const shiftWeek = useCallback(
    (offset: number) => {
      if (offset < 0 && !canNavigatePrevWeek) return;
      if (offset > 0 && !canNavigateNextWeek) return;
      const nextAnchorIso = addDaysToCalendarIso(formatKyivDateIso(weekAnchorDate), offset * 7);
      const dir = offset > 0 ? 1 : -1;
      setHasMotionInteracted(true);
      setWeekSlideDir(dir);
      setDaySlideDir(dir);
      setDayMotionSeq((seq) => seq + 1);
      setWeekAnchorDate(calendarDateIsoToUtcDate(nextAnchorIso));
      setSelectedDayIndex((prev) => clampWeekDayIndex(nextAnchorIso, prev, minDateIso, maxDateIso));
    },
    [canNavigatePrevWeek, canNavigateNextWeek, weekAnchorDate, minDateIso, maxDateIso, setWeekAnchorDate]
  );

  const [view, setView] = useState<"today" | "week">(sharedPeriod?.view ?? "today");
  const [isFocusMode, setIsFocusMode] = useState<boolean>(false);

  useIsomorphicLayoutEffect(() => {
    try {
      const saved = localStorage.getItem("desktop_focus_mode");
      if (saved !== null) {
        setIsFocusMode(saved === "true");
      }
      if (!sharedPeriod && window.innerWidth >= 1024 && localStorage.getItem("schedule:default_view_desktop") === "week") {
        setView("week");
      }
    } catch {}

    const handleSettingsChange = (e: Event) => {
      try {
        const customEvt = e as CustomEvent<{ key?: string; value?: unknown }>;
        if (!customEvt?.detail || customEvt.detail.key !== "defaultViewDesktop") return;
        if (window.innerWidth >= 1024) {
          const defaultDesktop = (customEvt.detail.value as "week" | "today") || "today";
          setView(defaultDesktop);
        }
      } catch {}
    };

    window.addEventListener("schedule-settings-change", handleSettingsChange);
    return () => window.removeEventListener("schedule-settings-change", handleSettingsChange);
  }, [sharedPeriod]);

  const toggleFocusMode = useCallback(() => {
    setIsFocusMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("desktop_focus_mode", String(next));
      } catch {}
      return next;
    });
  }, []);

  const exitFocusMode = useCallback(() => {
    setIsFocusMode(false);
    try {
      localStorage.setItem("desktop_focus_mode", "false");
    } catch {}
  }, []);

  const {
    homeTab,
    setHomeTab: setMobileTab,
    setOverdueCount,
    setHideTasksTab,
    setScheduleMode,
    urlSearch,
  } = useMobileNav();
  const mobileTab = isSetupComplete ? homeTab : "schedule";
  const isFocusEffective = isFocusMode || mode === "teacher";

  const [tasksTabMounted, setTasksTabMounted] = useState(() => mobileTab === "tasks");
  if (mobileTab === "tasks" && !tasksTabMounted) {
    setTasksTabMounted(true);
  }
  const [settingsTabMounted, setSettingsTabMounted] = useState(() => mobileTab === "settings");
  if (mobileTab === "settings" && !settingsTabMounted) {
    setSettingsTabMounted(true);
  }

  useEffect(() => {
    setHideTasksTab(mode === "teacher");
  }, [mode, setHideTasksTab]);

  useEffect(() => {
    setScheduleMode(mode);
  }, [mode, setScheduleMode]);

  useEffect(() => {
    const pendingStudentOverride =
      new URLSearchParams(urlSearch).get("mode") === "student";
    if (mode === "teacher" && mobileTab === "tasks" && !pendingStudentOverride) {
      setMobileTab("schedule");
    }
  }, [mode, mobileTab, setMobileTab, urlSearch]);

  const lastSyncedSearchRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isSetupComplete || typeof window === "undefined") return;
    const rawSearch = urlSearch || window.location.search.replace(/^\?/, "");
    if (lastSyncedSearchRef.current === rawSearch) return;
    lastSyncedSearchRef.current = rawSearch;
    if (!rawSearch) return;
    try {
      const params = new URLSearchParams(rawSearch);
      const urlMode = params.get("mode");
      const urlTab = params.get("tab");
      if (urlMode === "teacher" || urlMode === "student") {
        toggleMode(urlMode);
      }
      if (urlTab === "tasks" || urlTab === "schedule") {
        setMobileTab(urlTab);
      }
    } catch {}
  }, [urlSearch, toggleMode, setMobileTab, isSetupComplete]);

  const { recentGroupIds, recentTeacherIds, recordRecentGroup, recordRecentTeacher } = useRecentSelections();

  useEffect(() => {
    if (groupId) recordRecentGroup(groupId);
  }, [groupId, recordRecentGroup]);

  useEffect(() => {
    if (teacherId) recordRecentTeacher(teacherId);
  }, [teacherId, recordRecentTeacher]);

  const syncBrowserUrl = useCallback(
    (targetMode: "student" | "teacher", id: number) => {
      if (typeof window === "undefined") return;
      const historyState = { scheduleMode: targetMode, scheduleEntityId: id };
      if (targetMode === "student") {
        const g = groups.find((item) => item.id === id);
        if (g) {
          window.history.pushState(historyState, "", `/group/${encodeURIComponent(g.name)}`);
          document.title = `Розклад групи ${g.name} ДФКР | Розклад ДФКР`;
        }
      } else {
        const t = teachers.find((item) => item.id === id);
        if (t) {
          window.history.pushState(historyState, "", `/teacher/${toTeacherSlug(t.name)}`);
          document.title = `Розклад викладача ${t.name} — ДФКР | Розклад ДФКР`;
        }
      }
    },
    [groups, teachers]
  );

  // Sync slug URL & document.title for returning users on "/" and on /group/... or /teacher/... routes;
  // leave "/" and its SSR title untouched before onboarding so Googlebot indexes the canonical homepage.
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;

    const currentPath = window.location.pathname;
    if (currentPath === "/") {
      let setupStored = false;
      try {
        setupStored = window.localStorage.getItem("schedule:setupComplete") === "1";
      } catch {}
      if (!isSetupComplete || !setupStored) return;
    }

    let targetPath: string | null = null;
    let targetTitle: string | null = null;

    if (mode === "student") {
      const g = groups.find((item) => item.id === groupId);
      if (g) {
        targetPath = `/group/${encodeURIComponent(g.name)}`;
        targetTitle = `Розклад групи ${g.name} ДФКР | Розклад ДФКР`;
      }
    } else {
      const t = teachers.find((item) => item.id === teacherId);
      if (t) {
        targetPath = `/teacher/${toTeacherSlug(t.name)}`;
        targetTitle = `Розклад викладача ${t.name} — ДФКР | Розклад ДФКР`;
      }
    }

    if (!targetPath || !targetTitle) return;

    const nextUrl = `${targetPath}${window.location.search}${window.location.hash}`;

    if (currentPath === "/") {
      window.history.replaceState(null, "", nextUrl);
      document.title = targetTitle;
      return;
    }

    // Keep the more descriptive server title for an unchanged direct link.
    if (currentPath === targetPath) return;

    const onGroupRoute = currentPath.startsWith("/group/");
    const onTeacherRoute = currentPath.startsWith("/teacher/");
    const modeMatchesRoute =
      (mode === "student" && onGroupRoute) || (mode === "teacher" && onTeacherRoute);

    if (!modeMatchesRoute) {
      const searchMode = new URLSearchParams(window.location.search).get("mode");
      if (searchMode === mode) {
        window.history.replaceState(null, "", nextUrl);
        document.title = targetTitle;
      }
      return;
    }

    if (onGroupRoute) {
      const seg = currentPath.slice("/group/".length).split("/")[0] || "";
      let decoded = seg;
      try {
        decoded = decodeURIComponent(seg);
      } catch {}
      if (groups.some((g) => g.name.toLowerCase() === decoded.toLowerCase())) {
        window.history.replaceState(null, "", nextUrl);
      }
    } else if (onTeacherRoute) {
      const seg = currentPath.slice("/teacher/".length).split("/")[0] || "";
      let decoded = seg;
      try {
        decoded = decodeURIComponent(seg);
      } catch {}
      if (teachers.some((t) => toTeacherSlug(t.name) === decoded.toLowerCase())) {
        window.history.replaceState(null, "", nextUrl);
      }
    }

    document.title = targetTitle;
  }, [isSetupComplete, mode, groupId, teacherId, groups, teachers]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePopState = (event: PopStateEvent) => {
      const histState = event.state as { scheduleMode?: string; scheduleEntityId?: unknown } | null;
      if (
        histState &&
        (histState.scheduleMode === "student" || histState.scheduleMode === "teacher") &&
        typeof histState.scheduleEntityId === "number" &&
        histState.scheduleEntityId > 0
      ) {
        if (histState.scheduleMode === "student") {
          toggleMode("student", false);
          if (histState.scheduleEntityId !== groupId) setGroupId(histState.scheduleEntityId, false);
        } else {
          toggleMode("teacher", false);
          if (histState.scheduleEntityId !== teacherId) setTeacherId(histState.scheduleEntityId, false);
        }
        return;
      }

      const path = window.location.pathname;
      if (path === "/") {
        document.title = "Розклад ДФКР";
        try {
          if (window.localStorage.getItem("schedule:setupComplete") === "1") {
            const savedMode = window.localStorage.getItem("schedule:mode") === "teacher" ? "teacher" : "student";
            const savedGid = Number(window.localStorage.getItem("schedule:groupId")) || null;
            const savedTid = Number(window.localStorage.getItem("schedule:teacherId")) || null;
            toggleMode(savedMode, false);
            if (savedMode === "student" && savedGid && savedGid !== groupId) {
              setGroupId(savedGid, false);
            } else if (savedMode === "teacher" && savedTid && savedTid !== teacherId) {
              setTeacherId(savedTid, false);
            }
          }
        } catch {}
        return;
      }
      const groupMatch = path.match(/^\/group\/([^/]+)/);
      if (groupMatch) {
        const raw = decodeURIComponent(groupMatch[1]);
        const matched = groups.find((g) => g.name.toLowerCase() === raw.toLowerCase());
        if (matched && matched.id !== groupId) {
          toggleMode("student", false);
          setGroupId(matched.id, false);
        }
        return;
      }
      const teacherMatch = path.match(/^\/teacher\/([^/]+)/);
      if (teacherMatch) {
        const rawSlug = decodeURIComponent(teacherMatch[1]);
        const matched = teachers.find((t) => toTeacherSlug(t.name) === rawSlug);
        if (matched && matched.id !== teacherId) {
          toggleMode("teacher", false);
          setTeacherId(matched.id, false);
        }
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [groups, teachers, groupId, teacherId, toggleMode, setGroupId, setTeacherId]);

  const [returnTarget, setReturnTarget] = useState<ReturnTarget | null>(null);
  useEffect(() => {
    if (returnTarget?.mode === mode && returnTarget.id === (mode === "student" ? groupId : teacherId)) {
      setReturnTarget(null);
    }
  }, [returnTarget, mode, groupId, teacherId]);

  const handleSelectContextOption = useCallback(
    (tab: "student" | "teacher", id: number, persist = true) => {
      if (persist) setReturnTarget(null);
      toggleMode(tab, persist);
      if (tab === "student") {
        setGroupId(id, persist);
        recordRecentGroup(id);
      } else {
        setTeacherId(id, persist);
        recordRecentTeacher(id);
      }
      syncBrowserUrl(tab, id);
    },
    [toggleMode, setGroupId, setTeacherId, recordRecentGroup, recordRecentTeacher, syncBrowserUrl]
  );

  const handleCompleteWelcome = useCallback(
    (selectedMode: "student" | "teacher", id: number) => {
      handleSelectContextOption(selectedMode, id);
      if (!completeSetup(selectedMode, id)) {
        setToast("Не вдалося зберегти вибір у браузері. Розклад доступний у цій вкладці.", "info");
      }
    },
    [handleSelectContextOption, completeSetup, setToast]
  );

  const initialReturnCheckedRef = useRef(false);

  // When deep-linking to another group/teacher route (e.g. from Atlas), show a one-tap return banner
  // back to the user's saved home schedule without overwriting localStorage.
  useEffect(() => {
    if (initialReturnCheckedRef.current) return;
    if (!initialGroupId && !initialTeacherId) {
      initialReturnCheckedRef.current = true;
      return;
    }
    if (typeof window === "undefined") return;
    if (groups.length === 0 && teachers.length === 0) return;

    try {
      const setupComplete = window.localStorage.getItem("schedule:setupComplete") === "1";
      const storedModeRaw = window.localStorage.getItem("schedule:mode");
      const savedGroupId = Number(window.localStorage.getItem("schedule:groupId")) || null;
      const savedTeacherId = Number(window.localStorage.getItem("schedule:teacherId")) || null;
      if (!setupComplete) {
        initialReturnCheckedRef.current = true;
        return;
      }

      const savedMode: "student" | "teacher" = storedModeRaw === "teacher" ? "teacher" : "student";
      const savedId = savedMode === "teacher" ? savedTeacherId : savedGroupId;
      if (!savedId) return;

      const list = savedMode === "teacher" ? teachers : groups;
      if (list.length === 0) return;

      const savedEntity = list.find((item) => item.id === savedId);
      initialReturnCheckedRef.current = true;
      if (!savedEntity) return;

      const activeMode = initialMode ?? mode;
      const activeId =
        activeMode === "teacher" ? (initialTeacherId ?? teacherId) : (initialGroupId ?? groupId);
      if (savedMode !== activeMode || savedId !== activeId) {
        setReturnTarget({
          mode: savedMode,
          id: savedId,
          label: savedEntity.name,
        });
      }
    } catch {
      initialReturnCheckedRef.current = true;
    }
  }, [initialGroupId, initialTeacherId, initialMode, mode, groupId, teacherId, groups, teachers]);

  const handleQuickJump = useCallback(
    (target: QuickJumpTarget) => {
      let targetId = target.id;
      if (!targetId && target.name) {
        targetId =
          target.mode === "student"
            ? findGroupIdByName(target.name, groups)
            : findTeacherIdByName(target.name, teachers);
      }

      if (!targetId) {
        const typeLabel = target.mode === "student" ? "групу" : "викладача";
        setToast(`Не вдалося знайти ${typeLabel} "${target.label || target.name}"`, "error");
        return;
      }

      const currentId = mode === "student" ? groupId : teacherId;
      if (currentId === targetId && mode === target.mode) return;
      const currentLabel =
        mode === "student"
          ? groups.find((g) => g.id === groupId)?.name || "Моєї групи"
          : teachers.find((t) => t.id === teacherId)?.name || "Мого розкладу";
      if (currentId) {
        setReturnTarget(previous =>
          previous?.mode === target.mode && previous.id === targetId ? null :
            previous ?? { mode, id: currentId, label: currentLabel }
        );
      }
      handleSelectContextOption(target.mode, targetId, false);
    },
    [groups, teachers, mode, groupId, teacherId, setToast, handleSelectContextOption]
  );

  const handleReturnBack = useCallback(() => {
    if (!returnTarget) return;
    handleSelectContextOption(returnTarget.mode, returnTarget.id, false);
    setReturnTarget(null);
  }, [returnTarget, handleSelectContextOption]);

  const currentName =
    mode === "student"
      ? groups.find((g) => g.id === groupId)?.name
      : teachers.find((t) => t.id === teacherId)?.name;

  const currentWeekNumber = useMemo(
    () => computeCurrentWeekNumber(semesterStart, weekAnchorDate),
    [semesterStart, weekAnchorDate]
  );

  const weekType = useMemo(
    () => resolveWeekType(week, currentWeekNumber, isCurrentWeek, today?.week_type),
    [week, currentWeekNumber, isCurrentWeek, today?.week_type]
  );

  const { displayDaySchedule } = useMemo(
    () => resolveDisplayDaySchedule(today, week),
    [today, week]
  );

  // SSR uses injected Kyiv reference clock; live clock and post-15:20 evening advance sync on client
  const [selectedDayIndex, setSelectedDayIndex] = useState<number>(() =>
    sharedPeriod?.dayIndex ?? getActualTodayIndex(resolveClockDate(ssrNowIso))
  );

  useIsomorphicLayoutEffect(() => {
    const syncLiveClock = () => {
      const liveNow = getSyncedNow();
      setClockNow(liveNow);
      if (sharedPeriod) return;
      const eveningIdx = getEveningSelectedDayIndex(liveNow);
      if (eveningIdx !== null) {
        setSelectedDayIndex(eveningIdx);
      } else if (ssrNowIso) {
        const ssrDate = resolveClockDate(ssrNowIso);
        if (KYIV_DATE_FMT.format(ssrDate) !== KYIV_DATE_FMT.format(liveNow)) {
          const ssrIdx = getActualTodayIndex(ssrDate);
          const liveIdx = getActualTodayIndex(liveNow);
          setSelectedDayIndex((prev) => (prev === ssrIdx ? liveIdx : prev));
        }
      }
    };
    syncLiveClock();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        setClockNow(getSyncedNow());
      }
    };
    window.addEventListener("visibilitychange", onVisible);
    return () => window.removeEventListener("visibilitychange", onVisible);
  }, [ssrNowIso, sharedPeriod]);

  // Check the semester boundary again when the authoritative setting arrives.
  const notifiedInvalidPeriod = useRef(false);
  useEffect(() => {
    if (sharedPeriod === undefined || notifiedInvalidPeriod.current) return;
    if (sharedPeriod) {
      if (!minDateIso || formatKyivDateIso(weekAnchorDate) !== sharedPeriod.weekStart) return;
      const lastDay = addDaysToCalendarIso(sharedPeriod.weekStart, sharedPeriod.view === "week" ? 4 : sharedPeriod.dayIndex);
      if (lastDay >= minDateIso) return;
      const now = getSyncedNow();
      setWeekAnchorDate(getKyivInitialWeekAnchor(now));
      setSelectedDayIndex(getActualTodayIndex(now));
    }
    notifiedInvalidPeriod.current = true;
    setToast("Дата за посиланням недоступна. Відкрито поточний навчальний тиждень.", "info");
  }, [sharedPeriod, minDateIso, weekAnchorDate, setWeekAnchorDate, setToast]);

  const activeDayDate = useMemo(
    () => addDaysToCalendarIso(formatKyivDateIso(weekAnchorDate), selectedDayIndex),
    [weekAnchorDate, selectedDayIndex]
  );

  const todayActualIso = useMemo(() => KYIV_DATE_FMT.format(clockNow), [clockNow]);
  const tomorrowActualIso = useMemo(() => getKyivTomorrowDateIso(clockNow), [clockNow]);
  const isEveningAfterLessons = useMemo(() => isEveningAfterLessonsTime(clockNow), [clockNow]);

  const resetScroll = useCallback(() => {
    if (typeof window !== "undefined" && window.scrollY > 0) {
      window.requestAnimationFrame(() => {
        if (window.scrollY > 0) {
          window.scrollTo({ top: 0, behavior: "instant" });
        }
      });
    }
  }, []);

  const handleSelectDayIndex = useCallback(
    (idx: number) => {
      if (idx === selectedDayIndex) return;
      const targetIso = addDaysToCalendarIso(formatKyivDateIso(weekAnchorDate), idx);
      if ((minDateIso && targetIso < minDateIso) || (maxDateIso && targetIso > maxDateIso)) return;
      setHasMotionInteracted(true);
      setDaySlideDir(resolveNetDirection(selectedDayIndex, idx));
      setDayMotionSeq((seq) => seq + 1);
      setSelectedDayIndex(idx);
      resetScroll();
    },
    [selectedDayIndex, weekAnchorDate, minDateIso, maxDateIso, resetScroll]
  );

  const canNavigatePrevDay = useMemo(
    () => canNavigatePrevDayDate(weekAnchorDate, selectedDayIndex, minDateIso),
    [weekAnchorDate, selectedDayIndex, minDateIso]
  );
  const canNavigateNextDay = useMemo(
    () => canNavigateNextDayDate(weekAnchorDate, selectedDayIndex, maxDateIso),
    [weekAnchorDate, selectedDayIndex, maxDateIso]
  );

  const goToPrevDay = useCallback(() => {
    if (!canNavigatePrevDay) return;
    setHasMotionInteracted(true);
    setDaySlideDir(-1);
    setDayMotionSeq((seq) => seq + 1);
    if (selectedDayIndex > 0) {
      setSelectedDayIndex((prev) => prev - 1);
    } else {
      setWeekSlideDir(-1);
      setWeekAnchorDate((prev) =>
        calendarDateIsoToUtcDate(addDaysToCalendarIso(formatKyivDateIso(prev), -7))
      );
      setSelectedDayIndex(4);
    }
    resetScroll();
  }, [canNavigatePrevDay, selectedDayIndex, setWeekAnchorDate, resetScroll]);

  const goToNextDay = useCallback(() => {
    if (!canNavigateNextDay) return;
    setHasMotionInteracted(true);
    setDaySlideDir(1);
    setDayMotionSeq((seq) => seq + 1);
    if (selectedDayIndex < 4) {
      setSelectedDayIndex((prev) => prev + 1);
    } else {
      setWeekSlideDir(1);
      setWeekAnchorDate((prev) =>
        calendarDateIsoToUtcDate(addDaysToCalendarIso(formatKyivDateIso(prev), 7))
      );
      setSelectedDayIndex(0);
    }
    resetScroll();
  }, [canNavigateNextDay, selectedDayIndex, setWeekAnchorDate, resetScroll]);

  const shiftWeekPreservingDay = useCallback(
    (offset: number) => {
      if (offset < 0 && !canNavigatePrevWeek) return;
      if (offset > 0 && !canNavigateNextWeek) return;
      const nextAnchorIso = addDaysToCalendarIso(formatKyivDateIso(weekAnchorDate), offset * 7);
      const nextIdx = clampWeekDayIndex(nextAnchorIso, selectedDayIndex, minDateIso, maxDateIso);
      setHasMotionInteracted(true);
      setWeekSlideDir(offset > 0 ? 1 : -1);
      setDaySlideDir(offset > 0 ? 1 : -1);
      setDayMotionSeq((seq) => seq + 1);
      setWeekAnchorDate(calendarDateIsoToUtcDate(nextAnchorIso));
      setSelectedDayIndex(nextIdx);
      resetScroll();
    },
    [canNavigatePrevWeek, canNavigateNextWeek, weekAnchorDate, selectedDayIndex, minDateIso, maxDateIso, setWeekAnchorDate, resetScroll]
  );

  const resetWeekPreservingDay = useCallback(() => {
    const currentAnchor = getKyivInitialWeekAnchor(getSyncedNow());
    const diffDays = diffCalendarDays(formatKyivDateIso(currentAnchor), formatKyivDateIso(weekAnchorDate));
    setHasMotionInteracted(true);
    setWeekSlideDir(diffDays === 0 ? 0 : diffDays > 0 ? 1 : -1);
    setDaySlideDir(diffDays === 0 ? 0 : diffDays > 0 ? 1 : -1);
    setDayMotionSeq((seq) => seq + 1);
    setWeekAnchorDate(currentAnchor);
    resetScroll();
  }, [weekAnchorDate, setWeekAnchorDate, resetScroll]);

  const handleJumpToToday = useCallback(() => {
    const liveNow = getSyncedNow();
    const currentAnchor = getKyivInitialWeekAnchor(liveNow);
    const nextIdx = getActualTodayIndex(liveNow);
    const targetIso = addDaysToCalendarIso(formatKyivDateIso(currentAnchor), nextIdx);
    const diffDays = diffCalendarDays(formatKyivDateIso(currentAnchor), formatKyivDateIso(weekAnchorDate));
    setHasMotionInteracted(true);
    setWeekSlideDir(diffDays === 0 ? 0 : diffDays > 0 ? 1 : -1);
    setDaySlideDir(resolveNetDirection(activeDayDate, targetIso));
    setDayMotionSeq((seq) => seq + 1);
    setWeekAnchorDate(currentAnchor);
    setSelectedDayIndex(nextIdx);
    resetScroll();
  }, [activeDayDate, weekAnchorDate, setWeekAnchorDate, resetScroll]);

  const handleJumpToTomorrow = useCallback(() => {
    const liveNow = getSyncedNow();
    const currentAnchor = getKyivInitialWeekAnchor(liveNow);
    const dow = getKyivWeekday(liveNow);
    const nextIdx = dow >= 1 && dow <= 4 ? dow : selectedDayIndex;
    const targetIso = addDaysToCalendarIso(formatKyivDateIso(currentAnchor), nextIdx);
    const diffDays = diffCalendarDays(formatKyivDateIso(currentAnchor), formatKyivDateIso(weekAnchorDate));
    setHasMotionInteracted(true);
    setWeekSlideDir(diffDays === 0 ? 0 : diffDays > 0 ? 1 : -1);
    setDaySlideDir(resolveNetDirection(activeDayDate, targetIso));
    setDayMotionSeq((seq) => seq + 1);
    setWeekAnchorDate(currentAnchor);
    if (dow >= 1 && dow <= 4) {
      setSelectedDayIndex(dow);
    }
    resetScroll();
  }, [activeDayDate, selectedDayIndex, weekAnchorDate, setWeekAnchorDate, resetScroll]);

  const handleDatePickerSelect = useCallback(
    (target: string | Date) => {
      const targetIso = typeof target === "string" ? target : formatKyivDateIso(target);
      if ((minDateIso && targetIso < minDateIso) || (maxDateIso && targetIso > maxDateIso)) return;
      const newAnchorIso = getMondayCalendarIso(targetIso);
      const newAnchor = calendarDateIsoToUtcDate(newAnchorIso);
      const kyivDowMon0 = getCalendarWeekdayMon0(targetIso);
      const nextIdx = kyivDowMon0 < 5 ? kyivDowMon0 : 0;
      const effectiveTargetIso = addDaysToCalendarIso(newAnchorIso, nextIdx);
      const diffDays = diffCalendarDays(newAnchorIso, formatKyivDateIso(weekAnchorDate));
      setHasMotionInteracted(true);
      setWeekSlideDir(diffDays === 0 ? 0 : diffDays > 0 ? 1 : -1);
      setDaySlideDir(resolveNetDirection(activeDayDate, effectiveTargetIso));
      setDayMotionSeq((seq) => seq + 1);
      setWeekAnchorDate(newAnchor);
      setSelectedDayIndex(nextIdx);
      resetScroll();
    },
    [activeDayDate, minDateIso, maxDateIso, weekAnchorDate, setWeekAnchorDate, resetScroll]
  );

  const handleViewChange = useCallback(
    (nextView: "today" | "week") => {
      try {
        sessionStorage.setItem("schedule:view", nextView);
        localStorage.setItem("schedule:view", nextView);
      } catch {}
      if (nextView === view) return;
      setHasMotionInteracted(true);
      if (nextView === "today") {
        setDaySlideDir(0);
        setSelectedDayIndex((prev) => clampWeekDayIndex(weekAnchorDate, prev, minDateIso, maxDateIso));
      } else {
        setWeekSlideDir(0);
      }
      setView(nextView);
      resetScroll();
    },
    [view, weekAnchorDate, minDateIso, maxDateIso, resetScroll]
  );

  const handleSelectDayFromWeek = useCallback(
    (targetDate: string, dayIdx: number) => {
      if (!isDateWithinBounds(targetDate, minDateIso, maxDateIso)) return;
      try {
        sessionStorage.setItem("schedule:view", "today");
        localStorage.setItem("schedule:view", "today");
      } catch {}
      setHasMotionInteracted(true);
      setDaySlideDir(dayIdx < 2 ? -1 : dayIdx > 2 ? 1 : 0);
      setDayMotionSeq((seq) => seq + 1);
      setSelectedDayIndex(dayIdx);
      setView("today");
      resetScroll();
    },
    [minDateIso, maxDateIso, resetScroll]
  );

  useEffect(() => {
    if (view !== "today") return;
    if (isDateWithinBounds(activeDayDate, minDateIso, maxDateIso)) return;
    const clampedIdx = clampWeekDayIndex(weekAnchorDate, selectedDayIndex, minDateIso, maxDateIso);
    const clampedIso = addDaysToCalendarIso(formatKyivDateIso(weekAnchorDate), clampedIdx);
    if (clampedIdx !== selectedDayIndex && isDateWithinBounds(clampedIso, minDateIso, maxDateIso)) {
      setSelectedDayIndex(clampedIdx);
    }
  }, [view, activeDayDate, weekAnchorDate, selectedDayIndex, minDateIso, maxDateIso]);

  const resetWeek = useCallback(() => {
    const currentAnchor = getKyivInitialWeekAnchor(getSyncedNow());
    const diffDays = diffCalendarDays(formatKyivDateIso(currentAnchor), formatKyivDateIso(weekAnchorDate));
    setHasMotionInteracted(true);
    setWeekSlideDir(diffDays === 0 ? 0 : diffDays > 0 ? 1 : -1);
    setWeekAnchorDate(currentAnchor);
  }, [weekAnchorDate, setWeekAnchorDate]);

  const activeWeekPeriodMeta = useMemo(() => {
    const p = week?.find((d) => d.period_info)?.period_info;
    return p ? getPeriodMeta(p) : null;
  }, [week]);

  const isWeekend = [0, 6].includes(getKyivWeekday(clockNow));
  const isAutoSelectedWeekendDay = isWeekend && isCurrentWeek && selectedDayIndex === 0;

  const selectedDaySchedule: ScheduleResponse = useMemo(() => {
    if (week && week.length > 0) {
      const found = week.find((d) => d.date === activeDayDate);
      if (found) return found;
    }
    if (displayDaySchedule && displayDaySchedule.date === activeDayDate) {
      return displayDaySchedule;
    }
    if (today && today.date === activeDayDate) {
      return today;
    }
    return {
      date: activeDayDate,
      week_type: weekType,
      lessons: [],
    };
  }, [week, activeDayDate, weekType, displayDaySchedule, today]);

  const weekRange = useMemo(() => formatFullWeekRange(weekAnchorDate), [weekAnchorDate]);
  const compactWeekRange = useMemo(() => formatCompactWeekRange(weekAnchorDate), [weekAnchorDate]);
  const weekDaysMini = useMemo(() => buildWeekDaysMini(weekAnchorDate), [weekAnchorDate]);
  const headerLearningModeData = useMemo(
    () =>
      computeHeaderLearningMode({
        view,
        week,
        selectedDaySchedule,
        todayActualIso,
      }),
    [view, week, selectedDaySchedule, todayActualIso]
  );

  return {
    daySlideDir,
    dayMotionSeq,
    weekSlideDir,
    hasMotionInteracted,
    selectedTeacher,
    minDateIso,
    maxDateIso,
    canNavigatePrevWeek,
    canNavigateNextWeek,
    canNavigatePrevDay,
    canNavigateNextDay,
    shiftWeek,
    view,
    handleViewChange,
    isFocusMode,
    toggleFocusMode,
    exitFocusMode,
    isFocusEffective,
    mobileTab,
    setOverdueCount,
    tasksTabMounted,
    settingsTabMounted,
    recentGroupIds,
    recentTeacherIds,
    returnTarget,
    handleSelectContextOption,
    handleCompleteWelcome,
    handleQuickJump,
    handleReturnBack,
    currentName,
    currentWeekNumber,
    weekType,
    selectedDayIndex,
    handleSelectDayIndex,
    activeDayDate,
    todayActualIso,
    tomorrowActualIso,
    isEveningAfterLessons,
    isWeekend,
    isAutoSelectedWeekendDay,
    selectedDaySchedule,
    activeWeekPeriodMeta,
    headerLearningModeData,
    weekRange,
    compactWeekRange,
    weekDaysMini,
    goToPrevDay,
    goToNextDay,
    shiftWeekPreservingDay,
    resetWeekPreservingDay,
    handleJumpToToday,
    handleJumpToTomorrow,
    handleDatePickerSelect,
    handleSelectDayFromWeek,
    resetWeek,
  };
}
