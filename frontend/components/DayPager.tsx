"use client";

import { memo, useMemo } from "react";
import { ScheduleResponse, Lesson } from "../lib/api";

import { LessonCard, QuickJumpTarget } from "./LessonCard";
import type { SubjectHubTarget } from "../lib/schedule";
import { SchedulePeriodCard } from "./SchedulePeriodCard";
import { UKR_WEEKDAY_LONG_FMT, UKR_DAY_MONTH_LONG_FMT } from "../lib/date";
import { calendarDateIsoToUtcDate } from "../lib/calendarDate";
import { useDaySwipe } from "./schedule/useDaySwipe";
import { NowNextStrip } from "./schedule/NowNextStrip";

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
  actions,
  focusRequest,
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
  actions?: React.ReactNode;
  focusRequest?: React.ReactNode;
  currentTeacherId?: number | null;
  currentTeacherName?: string | null;
  canPrevDay?: boolean;
  canNextDay?: boolean;
  minDateIso?: string | null;
  maxDateIso?: string | null;
  onOpenSubjectHub?: (target: SubjectHubTarget) => void;
}) {
  const { stageRef, handlers } = useDaySwipe({
    dayKey: `${scheduleMode}-${schedule.date}`,
    daySlideDir,
    shouldReduceMotion,
    next: canNextDay && (!maxDateIso || schedule.date < maxDateIso) ? onNextDay : undefined,
    previous: canPrevDay && (!minDateIso || schedule.date > minDateIso) ? onPrevDay : undefined,
  });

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
      className={`shrink-0 text-[11px] font-semibold ${
        schedule.learning_mode === "offline"
          ? "text-sys-text-secondary"
          : "text-sys-status-warnText"
      }`}
    >
      · {schedule.learning_mode === "offline" ? "Очно" : "Дистанційно"}
    </span>
  ) : null;

  return (
    <div
      id="day-pager-content"
      {...handlers}
      className="w-full min-w-0 touch-pan-y flex flex-col flex-1 min-h-[calc(100dvh-12rem)] overflow-x-clip [contain:layout_style]"
    >
      {isWeekend && (
        <p className="pt-1 text-xs text-sys-text-secondary">Сьогодні вихідний · найближчий навчальний день</p>
      )}

      <div className="relative flex-1 w-full flex flex-col overflow-x-clip [contain:layout_style]">
        <div
          ref={stageRef}
          key={`${scheduleMode}-${schedule.date}`}
          className="flex flex-col flex-1 w-full [backface-visibility:hidden]"
        >
          {/* Day header: як на ПК — «Понеділок, 20 жовтня» + кнопки поділитися (44x44px) */}
          <header className="mb-1 flex items-center justify-between gap-1">
            <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 min-w-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <h2 className="text-lg font-bold capitalize tracking-tight truncate text-sys-text-primary">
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

            {actions}
          </header>
          {focusRequest}
          {isToday && orderedLessons.length > 0 && <NowNextStrip day={schedule} />}

          <div
            className={`flex flex-col w-full ${orderedLessons.length ? "schedule-day-stack" : "flex-1"} ${
              daySlideDir !== 0 && !shouldReduceMotion ? "day-stagger" : ""
            }`}
          >
          {orderedLessons.length > 0 ? (
            orderedLessons.map((lesson, index) => {
              const lessonKey = `${lesson.id}-${lesson.lesson_number}`;
              return (
                <div
                  key={lessonKey}
                  className="day-stagger-item flex flex-col gap-2.5"
                  style={{ "--stagger-index": index } as React.CSSProperties}
                >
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
            <div className="empty-state-enter flex flex-1 min-h-[300px] flex-col items-center justify-center rounded-2xl border border-dashed border-sys-border bg-sys-card/30 px-6 py-12 text-center text-sys-text-muted my-auto">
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
