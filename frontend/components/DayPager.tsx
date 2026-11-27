"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ScheduleResponse, Lesson } from "../lib/api";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
import { buildTelegramShareText } from "../lib/format";
import { useToast } from "./ToastProvider";
import {
  LessonCard,
  QuickJumpTarget,
  ensureSharedKyivNowSnapshot,
  getSharedKyivNowSnapshot,
  subscribeKyivNow,
} from "./LessonCard";
import type { SubjectHubTarget } from "../lib/schedule";
import { SchedulePeriodCard } from "./SchedulePeriodCard";
import { CoffeeIcon } from "./ui/Icons";
import { useTheme } from "../lib/useTheme";
import { useUserSettings } from "../lib/useUserSettings";
import { KYIV_DATE_FMT, KYIV_TIME_FMT, UKR_WEEKDAY_LONG_FMT, UKR_DAY_MONTH_LONG_FMT } from "../lib/date";
import { calendarDateIsoToUtcDate } from "../lib/calendarDate";
import { computeMobileSwipeEntryOffset } from "../lib/motion";

function parseMin(t?: string): number | null {
  if (!t) return null;
  const [h, m] = t.trim().split(":").map(Number);
  return Number.isNaN(h) || Number.isNaN(m) ? null : h * 60 + m;
}

function formatDayParts(dateStr?: string): { weekday: string; dayMonth: string } {
  if (!dateStr) return { weekday: "", dayMonth: "" };
  const d = calendarDateIsoToUtcDate(dateStr);
  if (isNaN(d.getTime())) return { weekday: "", dayMonth: "" };
  return {
    weekday: UKR_WEEKDAY_LONG_FMT.format(d),
    dayMonth: UKR_DAY_MONTH_LONG_FMT.format(d),
  };
}

export const DayPager = memo(function DayPager({
  schedule,
  todayDate,
  scheduleMode = "student",
  canEdit = false,
  onEdit,
  movingLesson,
  onMoveSelect,
  onCopySelect,
  onCancelDated,
  onRestoreDated,
  onQuickJump,
  onNextDay,
  onPrevDay,
  onJumpToToday,
  daySlideDir = 0,
  shouldReduceMotion = false,
  isWeekend = false,
  isShowingTomorrow = false,
  tomorrowDate,
  onJumpToTomorrow,
  weekNumber,
  currentGroupName,
  currentTeacherId,
  currentTeacherName,
  canPrevDay = true,
  canNextDay = true,
  minDateIso,
  maxDateIso,
  onOpenSubjectHub,
}: {
  schedule: ScheduleResponse;
  todayDate?: string;
  tomorrowDate?: string;
  scheduleMode?: "student" | "teacher" | "admin";
  canEdit?: boolean;
  onEdit?: (lesson: Lesson) => void;
  movingLesson?: Lesson | null;
  onMoveSelect?: (lesson: Lesson | null) => void;
  onCopySelect?: (lesson: Lesson) => void;
  onCancelDated?: (lesson: Lesson, date: string) => void;
  onRestoreDated?: (lesson: Lesson, date: string) => void;
  onQuickJump?: (target: QuickJumpTarget) => void;
  onNextDay?: () => void;
  onPrevDay?: () => void;
  onJumpToToday?: () => void;
  onJumpToTomorrow?: () => void;
  daySlideDir?: number;
  shouldReduceMotion?: boolean;
  isWeekend?: boolean;
  isShowingTomorrow?: boolean;
  weekNumber?: number | null;
  currentGroupName?: string | null;
  currentTeacherId?: number | null;
  currentTeacherName?: string | null;
  canPrevDay?: boolean;
  canNextDay?: boolean;
  minDateIso?: string | null;
  maxDateIso?: string | null;
  onOpenSubjectHub?: (target: SubjectHubTarget) => void;
}) {
  const { showToast } = useToast();
  const { resolvedTheme } = useTheme();
  const [kyivNow, setKyivNow] = useState<{ dateIso: string; minutes: number } | null>(() =>
    getSharedKyivNowSnapshot()
  );
  const [sharingImage, setSharingImage] = useState(false);

  useEffect(() => {
    const next = ensureSharedKyivNowSnapshot();
    setKyivNow((prev) =>
      prev && prev.dateIso === next.dateIso && prev.minutes === next.minutes ? prev : next
    );
    return subscribeKyivNow(setKyivNow);
  }, []);

  const firstLesson = schedule.lessons[0];
  const ownerLabel = useMemo(
    () =>
      scheduleMode === "teacher"
        ? currentTeacherName || firstLesson?.teacher_name || "Розклад викладача"
        : currentGroupName
          ? `Група ${currentGroupName}`
          : firstLesson?.group_name
            ? `Група ${firstLesson.group_name}`
            : "Розклад занять",
    [scheduleMode, currentTeacherName, firstLesson?.teacher_name, currentGroupName, firstLesson?.group_name],
  );

  const { settings } = useUserSettings();
  const activeSubgroup =
    settings.defaultSubgroup === 1 || settings.defaultSubgroup === 2
      ? settings.defaultSubgroup
      : null;

  const handleShareDay = async () => {
    const text = buildTelegramShareText(schedule, scheduleMode, weekNumber, ownerLabel, {
      subgroup: activeSubgroup,
      currentTeacherId,
    });
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast("Розклад скопійовано!", "success");
      } else if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({ text });
      }
    } catch {
      if (typeof navigator !== "undefined" && navigator.share) {
        try {
          await navigator.share({ text });
        } catch {}
      }
    }
  };

  const handleShareImage = async () => {
    if (sharingImage) return;
    setSharingImage(true);
    try {
      const { shareScheduleAsImage } = await import("../lib/shareImage");
      const result = await shareScheduleAsImage(schedule, scheduleMode, ownerLabel, weekNumber, resolvedTheme, {
        subgroup: activeSubgroup,
        currentTeacherId,
      });
      if (result === "copied") {
        showToast("Картинку скопійовано!", "success");
      } else if (result === "downloaded") {
        showToast("Картинку розкладу завантажено", "success");
      }
    } catch (err) {
      if (err instanceof Error && err.name !== "AbortError") {
        showToast("Не вдалося створити картинку розкладу", "error");
      }
    } finally {
      setSharingImage(false);
    }
  };

  // Touch swipe handling with live finger tracking, mid-flight interruptibility & WAAPI handoff
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stageAnimRef = useRef<Animation | null>(null);
  const rafRef = useRef<number | null>(null);
  const resetTimerRef = useRef<number | null>(null);
  const awaitingDateResetRef = useRef(false);
  const pendingTranslateRef = useRef<number>(0);
  const dragBaseOffsetRef = useRef<number>(0);
  const committedSwipeRef = useRef<{ dir: -1 | 1; releasedOffset: number } | null>(null);
  const prevRenderedKeyRef = useRef<string>(`${scheduleMode}-${schedule.date}`);
  const transitionCleanupRef = useRef<(() => void) | null>(null);
  const touchStartRef = useRef<{
    x: number;
    y: number;
    time: number;
    lastX: number;
    lastTime: number;
    vx: number;
    lockedAxis: "x" | "y" | null;
    isHoriz: boolean;
  } | null>(null);

  const readLiveTranslateX = (el: HTMLElement | null): number => {
    if (!el || typeof window === "undefined") return 0;
    try {
      const matrixStr = window.getComputedStyle(el).transform;
      if (!matrixStr || matrixStr === "none") return 0;
      if (typeof DOMMatrixReadOnly !== "undefined") {
        const val = new DOMMatrixReadOnly(matrixStr).m41;
        return Number.isFinite(val) ? val : 0;
      }
    } catch {
      return 0;
    }
    return 0;
  };

  const cancelPendingMotion = useCallback(() => {
    awaitingDateResetRef.current = false;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    if (transitionCleanupRef.current) {
      transitionCleanupRef.current();
      transitionCleanupRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingMotion();
      stageAnimRef.current?.cancel();
      stageAnimRef.current = null;
    };
  }, [cancelPendingMotion]);

  useIsomorphicLayoutEffect(() => {
    const currentKey = `${scheduleMode}-${schedule.date}`;
    const isDateChange = prevRenderedKeyRef.current !== currentKey;
    prevRenderedKeyRef.current = currentKey;

    const swipeInfo = committedSwipeRef.current;
    committedSwipeRef.current = null;

    if (awaitingDateResetRef.current) {
      awaitingDateResetRef.current = false;
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    }

    pendingTranslateRef.current = 0;
    dragBaseOffsetRef.current = 0;
    const el = containerRef.current;
    if (el) {
      el.style.transition = "";
      el.style.transform = "";
      el.style.willChange = "";
    }

    if (!isDateChange) return;

    stageAnimRef.current?.cancel();
    stageAnimRef.current = null;

    if (shouldReduceMotion) return;
    const stageEl = stageRef.current;
    if (!stageEl || typeof stageEl.animate !== "function") return;

    const dir: -1 | 0 | 1 = swipeInfo
      ? swipeInfo.dir
      : daySlideDir > 0
      ? 1
      : daySlideDir < 0
      ? -1
      : 0;
    if (dir === 0) return;

    const startX = computeMobileSwipeEntryOffset(dir, swipeInfo?.releasedOffset ?? 0);
    const anim = stageEl.animate(
      [
        { transform: `translate3d(${startX}px, 0, 0)`, opacity: swipeInfo ? 0.72 : 0.62 },
        { transform: "translate3d(0, 0, 0)", opacity: 1 },
      ],
      {
        duration: swipeInfo ? 195 : 180,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "none",
      },
    );
    stageAnimRef.current = anim;
    anim.onfinish = () => {
      if (stageAnimRef.current === anim) stageAnimRef.current = null;
    };
    anim.oncancel = () => {
      if (stageAnimRef.current === anim) stageAnimRef.current = null;
    };
  }, [scheduleMode, schedule.date, daySlideDir, shouldReduceMotion]);

  const snapContainerBack = useCallback(
    (animate: boolean) => {
      cancelPendingMotion();
      dragBaseOffsetRef.current = 0;
      const el = containerRef.current;
      if (!el) return;

      const clearStyles = () => {
        pendingTranslateRef.current = 0;
        el.style.transition = "";
        el.style.transform = "";
        el.style.willChange = "";
      };

      if (!animate) {
        clearStyles();
        return;
      }

      el.style.willChange = "transform";
      el.style.transition = "transform 210ms cubic-bezier(0.22, 1, 0.36, 1)";
      el.style.transform = "translate3d(0, 0, 0)";

      const onEnd = (ev: TransitionEvent) => {
        if (ev.target === el && ev.propertyName === "transform") {
          clearStyles();
          el.removeEventListener("transitionend", onEnd);
          if (transitionCleanupRef.current === cleanup) {
            transitionCleanupRef.current = null;
          }
          if (resetTimerRef.current !== null) {
            window.clearTimeout(resetTimerRef.current);
            resetTimerRef.current = null;
          }
        }
      };

      const cleanup = () => {
        el.removeEventListener("transitionend", onEnd);
      };

      transitionCleanupRef.current = cleanup;
      el.addEventListener("transitionend", onEnd);
      resetTimerRef.current = window.setTimeout(() => {
        cleanup();
        if (transitionCleanupRef.current === cleanup) {
          transitionCleanupRef.current = null;
        }
        resetTimerRef.current = null;
        clearStyles();
      }, 250);
    },
    [cancelPendingMotion],
  );

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;

    let capturedX = 0;
    if (stageAnimRef.current?.playState === "running") {
      capturedX += readLiveTranslateX(stageRef.current);
      stageAnimRef.current.cancel();
      stageAnimRef.current = null;
    }
    if (transitionCleanupRef.current && containerRef.current) {
      capturedX += readLiveTranslateX(containerRef.current);
    }

    cancelPendingMotion();
    const clampedBase = Math.max(-96, Math.min(96, capturedX));
    dragBaseOffsetRef.current = clampedBase;
    pendingTranslateRef.current = clampedBase;

    const containerEl = containerRef.current;
    if (containerEl && clampedBase !== 0) {
      containerEl.style.willChange = "transform";
      containerEl.style.transition = "none";
      containerEl.style.transform = `translate3d(${clampedBase}px, 0, 0)`;
    }

    const target = e.target as HTMLElement | null;
    const scrollable = target?.closest?.(
      ".overflow-x-auto, .overflow-x-scroll, [data-scroll-x]",
    ) as HTMLElement | null;
    const isHoriz = Boolean(scrollable && scrollable.scrollWidth > scrollable.clientWidth);
    const now = performance.now();
    const clientX = e.touches[0].clientX;

    touchStartRef.current = {
      x: clientX,
      y: e.touches[0].clientY,
      time: now,
      lastX: clientX,
      lastTime: now,
      vx: 0,
      lockedAxis: null,
      isHoriz,
    };
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    if (!start || start.isHoriz || e.touches.length === 0) return;

    const clientX = e.touches[0].clientX;
    const clientY = e.touches[0].clientY;
    const diffX = clientX - start.x;
    const diffY = clientY - start.y;

    if (start.lockedAxis === null && (Math.abs(diffX) > 8 || Math.abs(diffY) > 8)) {
      start.lockedAxis = Math.abs(diffX) > Math.abs(diffY) * 1.1 ? "x" : "y";
      if (start.lockedAxis === "y" && dragBaseOffsetRef.current !== 0) {
        dragBaseOffsetRef.current = 0;
        snapContainerBack(true);
      }
    }
    if (start.lockedAxis !== "x") return;

    const now = performance.now();
    const dt = now - start.lastTime;
    if (dt > 4) {
      start.vx = (clientX - start.lastX) / dt;
      start.lastX = clientX;
      start.lastTime = now;
    }

    const canAdvanceNext = Boolean(canNextDay && (!maxDateIso || schedule.date < maxDateIso));
    const canAdvancePrev = Boolean(canPrevDay && (!minDateIso || schedule.date > minDateIso));
    const rawTarget = dragBaseOffsetRef.current + diffX * 0.65;
    const allowedInDirection = rawTarget < 0 ? canAdvanceNext : canAdvancePrev;

    pendingTranslateRef.current = allowedInDirection
      ? rawTarget
      : Math.sign(rawTarget) * Math.min(44, Math.abs(rawTarget) * 0.35);

    if (rafRef.current === null) {
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        const el = containerRef.current;
        if (!el) return;
        el.style.willChange = "transform";
        el.style.transition = "none";
        el.style.transform = `translate3d(${pendingTranslateRef.current}px, 0, 0)`;
      });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    dragBaseOffsetRef.current = 0;
    if (!start || start.isHoriz || start.lockedAxis !== "x" || e.changedTouches.length === 0) {
      if (pendingTranslateRef.current !== 0) {
        snapContainerBack(true);
      }
      return;
    }

    const touch = e.changedTouches[0];
    const diffX = touch.clientX - start.x;
    const diffY = touch.clientY - start.y;
    const elapsed = performance.now() - start.time;

    const isHorizontal = Math.abs(diffX) > Math.abs(diffY) * 1.25;
    const isFlick =
      (elapsed < 280 && Math.abs(diffX) > 22) ||
      (Math.abs(start.vx) > 0.35 && Math.abs(diffX) > 18);
    const isDrag = Math.abs(diffX) > 42;

    const canAdvanceNext = Boolean(canNextDay && (!maxDateIso || schedule.date < maxDateIso));
    const canAdvancePrev = Boolean(canPrevDay && (!minDateIso || schedule.date > minDateIso));
    const wantsNext = diffX < 0;

    if (isHorizontal && (isFlick || isDrag) && (wantsNext ? canAdvanceNext : canAdvancePrev)) {
      const releasedOffset = pendingTranslateRef.current;
      cancelPendingMotion();
      committedSwipeRef.current = {
        dir: wantsNext ? 1 : -1,
        releasedOffset,
      };
      pendingTranslateRef.current = 0;
      awaitingDateResetRef.current = true;
      resetTimerRef.current = window.setTimeout(() => {
        if (awaitingDateResetRef.current) {
          awaitingDateResetRef.current = false;
          committedSwipeRef.current = null;
          snapContainerBack(true);
        }
      }, 260);
      if (wantsNext) {
        onNextDay?.();
      } else {
        onPrevDay?.();
      }
    } else {
      snapContainerBack(true);
    }
  };

  const handleTouchCancel = () => {
    touchStartRef.current = null;
    dragBaseOffsetRef.current = 0;
    snapContainerBack(true);
  };

  const orderedLessons = useMemo(() => {
    return [...schedule.lessons].sort(
      (left, right) => left.lesson_number - right.lesson_number || left.id - right.id,
    );
  }, [schedule.lessons]);

  const isToday = schedule.date === todayDate;
  const isTomorrow = Boolean(tomorrowDate && schedule.date === tomorrowDate);
  const showTodayChip = !isToday && !!onJumpToToday;
  const dayParts = useMemo(() => formatDayParts(schedule.date), [schedule.date]);
  const learningModeBadge = schedule.learning_mode ? (
    <span
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold ${
        schedule.learning_mode === "offline"
          ? "border-sys-accent/30 bg-sys-accent/10 text-sys-accent"
          : "border-sys-status-warnBg/40 bg-sys-status-warnBg/15 text-sys-status-warnText"
      }`}
    >
      {schedule.learning_mode === "offline" ? "Очно" : "Дистанційно"}
    </span>
  ) : null;

  const firstStart = orderedLessons.length > 0 ? parseMin(orderedLessons[0].time.split(/[-–—]/)[0]) : null;
  const isBeforeDayStart = Boolean(
    kyivNow &&
    kyivNow.dateIso === schedule.date &&
    firstStart !== null &&
    kyivNow.minutes < firstStart &&
    kyivNow.minutes >= firstStart - 120
  );
  const timeToStart = isBeforeDayStart && firstStart !== null && kyivNow ? firstStart - kyivNow.minutes : 0;

  return (
    <div
      ref={containerRef}
      id="day-pager-content"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      className="w-full min-w-0 touch-pan-y flex flex-col flex-1 min-h-[calc(100dvh-12rem)] overflow-x-clip [contain:layout_style]"
    >
      {/* Top context banners: weekend or tomorrow */}
      {isWeekend && (
        <div className="mb-2.5">
            <div className="flex min-h-[48px] items-center gap-3 rounded-xl border border-sys-border bg-sys-card px-3.5 py-2 text-xs">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-sys-warning">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
              <div className="flex flex-col min-w-0">
                <span className="font-semibold text-sys-text-primary leading-tight">Сьогодні вихідний</span>
                <span className="text-sys-text-secondary text-xs leading-tight mt-0.5">Показано найближчий навчальний день</span>
              </div>
            </div>
        </div>
      )}


      {/* Unified Animated Day Stage (header + pre-lesson banner + lessons move together) */}
      <div className="relative flex-1 w-full flex flex-col overflow-x-clip [contain:layout_style]">
        <div
          ref={stageRef}
          key={`${scheduleMode}-${schedule.date}`}
          className="flex flex-col flex-1 w-full [backface-visibility:hidden]"
        >
          {/* Day header: як на ПК — «Понеділок, 20 жовтня» + кнопки поділитися (44x44px) */}
          <header className="mb-3.5 flex items-center justify-between gap-2 px-0 pt-2">
            <div className="flex flex-wrap items-baseline gap-2 min-w-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <h2 className="text-xl font-bold capitalize tracking-tight truncate text-sys-text-primary">
                  {dayParts.weekday}<span className="font-normal text-sys-text-secondary">,</span>
                </h2>
              </div>
              <span className="text-sm font-medium text-sys-text-secondary">{dayParts.dayMonth}</span>
              {learningModeBadge}
              {schedule.is_shortened_day && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-500/10 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 shadow-xs">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <polyline points="12 6 12 12 16 14" />
                  </svg>
                  <span>50 хв</span>
                </span>
              )}
            </div>

            {orderedLessons.length > 0 && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleShareImage()}
                  disabled={sharingImage}
                  title="Скопіювати або зберегти розклад як PNG-картинку"
                  aria-label="Поділитися картинкою розкладу"
                  className="flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-sys-border bg-sys-card text-sys-text-secondary transition-colors duration-fast ease-smooth hover:border-sys-accent/40 hover:text-sys-accent active:scale-95 disabled:opacity-50"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
                    <circle cx="9" cy="9" r="2" />
                    <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={handleShareDay}
                  title="Скопіювати розклад дня"
                  aria-label="Скопіювати розклад дня"
                  className="flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-sys-border bg-sys-card text-sys-text-secondary transition-colors duration-fast ease-smooth hover:border-sys-accent/40 hover:text-sys-accent active:scale-95"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                    <polyline points="16 6 12 2 8 6" />
                    <line x1="12" y1="2" x2="12" y2="15" />
                  </svg>
                </button>
              </div>
            )}
          </header>

          {/* Morning pre-lesson indicator (як на ПК) */}
          {isBeforeDayStart && (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-sys-border bg-sys-card px-4 py-2.5 text-xs text-sys-text-secondary shadow-xs mb-3">
              <div className="flex items-center gap-2 shrink-0">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-sys-accent"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                <span>До початку занять</span>
              </div>
              <div className="flex items-center gap-1.5 text-sys-text-primary font-medium min-w-0">
                <span className="leading-snug">
                  <span className="whitespace-nowrap">{orderedLessons[0].lesson_number}-а пара о {orderedLessons[0].time.split(/[-–—]/)[0]}</span>{" "}
                  <span className="whitespace-nowrap">(через {timeToStart >= 60 ? `${Math.floor(timeToStart / 60)} год${timeToStart % 60 > 0 ? ` ${timeToStart % 60} хв` : ""}` : `${timeToStart} хв`})</span>
                </span>
              </div>
            </div>
          )}

          <div className="flex flex-col flex-1 gap-3 w-full">
          {orderedLessons.length > 0 ? (
            orderedLessons.map((lesson, idx) => {
              const lessonKey = `${lesson.id}-${lesson.lesson_number}`;
              const prev = idx > 0 ? orderedLessons[idx - 1] : null;
              const prevEnd = prev ? parseMin(prev.time.split(/[-–—]/)[1]) : null;
              const currStart = parseMin(lesson.time.split(/[-–—]/)[0]);
              const isBreakNow = Boolean(
                kyivNow &&
                kyivNow.dateIso === schedule.date &&
                prevEnd !== null &&
                currStart !== null &&
                kyivNow.minutes >= prevEnd &&
                kyivNow.minutes < currStart
              );
              const breakDuration = prevEnd !== null && currStart !== null ? currStart - prevEnd : 0;
              const breakLeft = isBreakNow && currStart !== null && kyivNow ? currStart - kyivNow.minutes : 0;

              return (
                <div key={lessonKey} className="flex flex-col gap-2.5">
                  {isBreakNow && (
                    <div className="flex flex-wrap items-center justify-center text-center gap-x-2 gap-y-0.5 rounded-xl border border-sys-border bg-sys-card/60 px-3 py-1.5 text-xs font-semibold text-sys-text-secondary">
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <CoffeeIcon className="w-3.5 h-3.5 shrink-0" />
                        <span>Перерва{breakDuration > 0 ? ` ${breakDuration} хв` : ""}</span>
                      </span>
                      <span aria-hidden="true">•</span>
                      <span>до {lesson.lesson_number}-ї пари залишилось <span className="whitespace-nowrap">{breakLeft} хв</span></span>
                    </div>
                  )}
                  <LessonCard
                    lesson={lesson}
                    targetDate={schedule.date}
                    mode="day"
                    learningMode={schedule.learning_mode ?? null}
                    scheduleMode={scheduleMode}
                    canEdit={canEdit}
                    onEdit={onEdit}
                    movingLesson={movingLesson}
                    onMoveSelect={onMoveSelect}
                    onCopySelect={onCopySelect}
                    onCancelDated={onCancelDated}
                    onRestoreDated={onRestoreDated}
                    onQuickJump={onQuickJump}
                    currentTeacherId={currentTeacherId}
                    currentTeacherName={currentTeacherName}
                    onOpenSubjectHub={onOpenSubjectHub}
                  />
                </div>
              );
            })
          ) : schedule.period_info ? (
            <SchedulePeriodCard period={schedule.period_info} isToday={isToday} />
          ) : (
            <div className="flex flex-1 min-h-[300px] flex-col items-center justify-center rounded-2xl border border-dashed border-sys-border bg-sys-card/30 px-6 py-12 text-center text-sys-text-muted my-auto">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-sys-bg border border-sys-border text-sys-accent shadow-xs">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
                  <path d="m9 16 2 2 4-4" />
                </svg>
              </div>
              <p className="text-base font-semibold text-sys-text-primary">Пар немає</p>
              <p className="text-xs text-sys-text-secondary mt-1">Розклад на цей день вільний</p>
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
  );
});
