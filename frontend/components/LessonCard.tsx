"use client";

import { memo, useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { Lesson } from "../lib/api";
import { formatRoom, formatRoomsList, extractOnlineMeetings, MeetingInfo, copyTextToClipboard } from "../lib/format";
import { useOptionalToast } from "./ToastProvider";
import { extractClassroomTaskKey, isOwnTask, useClassroomSubmissions } from "../lib/useClassroomSubmissions";
import { useTeacherAccess } from "../lib/useTeacherAccess";
import { useUserSettings } from "../lib/useUserSettings";
import { QuickJumpTarget, parseLessonTeachers, parseLessonGroups } from "../lib/quickJump";
import type { SubjectHubTarget } from "../lib/schedule";
import { shortSubject } from "../lib/schedule/cardDisplay";
import { inferSubgroup, isScheduled, lessonKey, parseLessonMinutes } from "../lib/schedule/dayHelpers";
import { DEFAULT_LESSON_TIMES } from "../lib/constants/lessons";
import { useViewportTier } from "../lib/useViewportTier";
import {
  type ClassroomTaskItem,
  type KyivNowSnapshot,
  type TaskDeadline,
  UKR_MONTHS_SHORT,
  ensureSharedKyivNowSnapshot,
  extractClassroomTasks,
  extractOnlineMeetingInfo,
  formatTaskCount,
  getKyivNow,
  getSharedKyivNowSnapshot,
  getTaskDeadlineDotColor,
  getTaskDeadlineTextColor,
  getTaskStatusText,
  getVisibleUserNote,
  groupDualTeacherTasks,
  hasAllTasksCompleted,
  parseTaskDeadline,
  pluralDays,
  resolveSubgroupRooms,
  splitRoomTokens,
  resolveTeacherMeetings,
  sortTasksByDeadline,
  subscribeKyivNow,
  vibrateTap,
} from "../lib/lesson-card";
import { LockedMeetingBadge, MeetingActionBadge } from "./lesson-card/LessonCardMeetingControls";
import { useWeekChanges } from "./schedule/WeekChanges";
import { changeForLesson } from "../lib/schedule/weekChanges";
import { LessonStatusBadge, TemplateWeekBadge, getEventBadge } from "./lesson-card/LessonCardStatusBadges";
import { LessonCardActions } from "./lesson-card/LessonCardActions";
import { SubgroupTeacherBlock } from "./lesson-card/SubgroupTeacherBlock";
const DayTasksSection = dynamic(() => import("./lesson-card/LessonTasksPanel").then(m => m.DayTasksSection), { ssr: false });
const WeekTasksPopover = dynamic(() => import("./lesson-card/LessonTasksPanel").then(m => m.WeekTasksPopover), { ssr: false });
const WeekTasksTrigger = dynamic(() => import("./lesson-card/LessonTasksPanel").then(m => m.WeekTasksTrigger), { ssr: false });

function warmSubjectDetails() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (navigator.onLine && !connection?.saveData) void import("./schedule/SubjectHubModal").catch(() => {});
}

const LessonNoteModal = dynamic(() => import("./LessonNote").then((m) => m.LessonNoteModal), { ssr: false });

export type { QuickJumpTarget, MeetingInfo, TaskDeadline, ClassroomTaskItem, KyivNowSnapshot };
export {
  extractOnlineMeetings,
  extractOnlineMeetingInfo,
  ensureSharedKyivNowSnapshot,
  getKyivNow,
  getSharedKyivNowSnapshot,
  subscribeKyivNow,
  UKR_MONTHS_SHORT,
  pluralDays,
  getTaskStatusText,
  parseTaskDeadline,
  formatTaskCount,
  getTaskDeadlineTextColor,
  getTaskDeadlineDotColor,
  sortTasksByDeadline,
  hasAllTasksCompleted,
  extractClassroomTasks,
  getVisibleUserNote,
};

export interface LessonCardProps {
  lesson: Lesson;
  learningMode?: "offline" | "online" | null;
  targetDate: string;
  mode: "today" | "week" | "day";
  scheduleMode: "student" | "teacher" | "admin";
  canEdit: boolean;
  hideTimeColumn?: boolean;
  onEdit?: (lesson: Lesson) => void;
  movingLesson?: Lesson | null;
  onMoveSelect?: (lesson: Lesson | null) => void;
  onCopySelect?: (lesson: Lesson) => void;
  onCancelDated?: (lesson: Lesson, date: string) => void;
  onRestoreDated?: (lesson: Lesson, date: string) => void;
  onRemoveReplacement?: (lesson: Lesson, date: string) => void;
  onQuickJump?: (target: QuickJumpTarget) => void;
  isSelectMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (lesson: Lesson) => void;
  onSwapSelect?: (lesson: Lesson) => void;
  onSelectMultiple?: (lesson: Lesson) => void;
  isSwapSource?: boolean;
  onOpenPermanentSchedule?: (lesson: Lesson) => void;
  isTemplateMode?: boolean;
  onDeleteTemplate?: (lesson: Lesson) => void;
  currentTeacherId?: number | null;
  currentTeacherName?: string | null;
  onOpenSubjectHub?: (target: SubjectHubTarget) => void;
}

export const LessonCard = memo(function LessonCard({
  lesson,
  targetDate,
  mode,
  scheduleMode,
  canEdit,
  hideTimeColumn = false,
  onEdit,
  movingLesson,
  onMoveSelect,
  onCopySelect,
  onCancelDated,
  onRestoreDated,
  onQuickJump,
  isSelected = false,
  onSwapSelect,
  isSwapSource = false,
  onOpenPermanentSchedule,
  isTemplateMode = false,
  onDeleteTemplate,
  onRemoveReplacement,
  learningMode = null,
  currentTeacherId = null,
  currentTeacherName = null,
  onOpenSubjectHub,
}: LessonCardProps) {
  const { isMobile } = useViewportTier();
  const isSelectedForMove = movingLesson?.id === lesson.id;
  const isDay = mode !== "week";
  const history = useWeekChanges();
  const change = targetDate && changeForLesson(history.changes, targetDate, lesson);
  const changedReplacement = change && lesson.is_replacement && !lesson.is_cancelled && !lesson.event_type;
  const changeAction = change && (
    <button type="button" aria-haspopup="dialog" aria-label={`Що змінилося · ${lesson.subject_name}`}
      className={`inline-flex min-h-7 items-center gap-1.5 rounded-md text-xs font-semibold underline underline-offset-2 ${
        changedReplacement ? "text-amber-800 dark:text-amber-300" : "text-sys-accent"
      }`}
      onClick={event => { event.stopPropagation(); history.open(); }}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {changedReplacement ? "Заміна" : change.kind}
    </button>
  );
  const isEvent = Boolean(lesson.event_type || lesson.event_id);
  const { settings, updateSetting } = useUserSettings();
  const cards = canEdit || scheduleMode === "admin" ? null : settings.cards;
  const canEditAction = canEdit && !lesson.is_cancelled;
  const canMove = canEditAction && !!onMoveSelect;
  const canOpenSubjectHub = Boolean(
    onOpenSubjectHub && !canMove && !isSelected && !onSwapSelect && lesson.subject_name
  );
  const handleSubjectClick = useCallback(
    (e: React.MouseEvent) => {
      if (!onOpenSubjectHub || !lesson.subject_name) return;
      e.stopPropagation();
      vibrateTap(8);
      onOpenSubjectHub({
        subjectId: lesson.subject_id > 0 ? lesson.subject_id : null,
        subjectName: lesson.subject_name,
        groupId: lesson.group_id ?? null,
        groupName: lesson.group_name ?? null,
        teacherId: scheduleMode === "teacher" ? currentTeacherId : null,
        teacherName: scheduleMode === "teacher" ? currentTeacherName : null,
        sourceLesson: lesson,
      });
    },
    [onOpenSubjectHub, lesson, scheduleMode, currentTeacherId, currentTeacherName]
  );
  const subjectLabel = cards?.abbreviate && canOpenSubjectHub ? shortSubject(lesson.subject_name) : lesson.subject_name;
  const fullTitle = subjectLabel !== lesson.subject_name ? lesson.subject_name : undefined;
  const renderSubjectTitle = (sizeClasses: string, titleAttr?: string) => (
    <h3
      title={fullTitle ?? titleAttr}
      className={`${sizeClasses} min-w-0 [overflow-wrap:anywhere] [text-wrap:pretty] ${
        lesson.is_cancelled ? "line-through text-sys-text-muted" : "text-sys-text-subject"
      }`}
    >
      {canOpenSubjectHub ? (
        <button
          type="button"
          onFocus={warmSubjectDetails}
          onPointerDown={warmSubjectDetails}
          aria-label={fullTitle}
          onClick={handleSubjectClick}
          aria-haspopup="dialog"
          className="max-w-full [overflow-wrap:anywhere] text-left cursor-pointer hover:text-sys-accent hover:underline decoration-sys-accent/45 underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sys-accent/70 rounded-sm transition-colors"
        >
          {subjectLabel}
        </button>
      ) : (
        lesson.subject_name
      )}
    </h3>
  );
  const [startT, endT] = lesson.time.split(/\s*[-–—]\s*/);

  const [isHwOpen, setIsHwOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [noteModalMode, setNoteModalMode] = useState<"edit" | "history" | null>(null);
  const [noteModalMounted, setNoteModalMounted] = useState(false);
  const [lastNoteModalMode, setLastNoteModalMode] = useState<"edit" | "history">("edit");
  if (noteModalMode) {
    if (!noteModalMounted) setNoteModalMounted(true);
    if (lastNoteModalMode !== noteModalMode) setLastNoteModalMode(noteModalMode);
  }
  const showHw = settings.showHomeworkBadges;
  const selectedSubgroup = settings.defaultSubgroup;

  const toggleHw = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    vibrateTap(10);
    setIsHwOpen((prev) => !prev);
  };

  const [nowState, setNowState] = useState<KyivNowSnapshot | null>(() => getSharedKyivNowSnapshot());

  useEffect(() => {
    const next = ensureSharedKyivNowSnapshot();
    setNowState((prev) =>
      prev && prev.dateIso === next.dateIso && prev.minutes === next.minutes ? prev : next
    );
    return subscribeKyivNow(setNowState);
  }, []);

  const { isLinked, isLinkedToGroup, submissions, personalTeachers, personalSubgroup } = useClassroomSubmissions();
  const { isTeacherUnlocked } = useTeacherAccess();

  const isTeacherView = scheduleMode === "teacher";
  const hasGroupAccess = useMemo(() => {
    if (canEdit || scheduleMode === "admin" || (isTeacherView && isTeacherUnlocked)) return true;
    if (!lesson.group_id) return true;
    return isLinkedToGroup(lesson.group_id);
  }, [canEdit, scheduleMode, isTeacherView, isTeacherUnlocked, lesson.group_id, isLinkedToGroup]);

  const handleLockedMeetingClick = useCallback((e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    vibrateTap(12);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("prompt-classroom-link", {
          detail: {
            groupId: lesson.group_id,
            groupName: lesson.group_name,
            isTeacherView,
            message: isTeacherView
              ? `Для переходу на пару групи ${lesson.group_name || ""} прив'яжіть Google Classroom цієї групи або введіть PIN-код викладача.`
              : "Для переходу на онлайн-дзвінок необхідно прив'язати студентський Google Classroom цієї групи.",
          },
        })
      );
    }
  }, [lesson.group_id, lesson.group_name, isTeacherView]);

  const toast = useOptionalToast();

  const handleMeetingLinkClick = useCallback((e: React.MouseEvent<HTMLAnchorElement>, meeting: MeetingInfo) => {
    e.stopPropagation();
    vibrateTap(12);
    if (meeting.passcode) {
      copyTextToClipboard(meeting.passcode);
      toast?.showToast(`Код доступу Zoom (${meeting.passcode}) скопійовано!`, "success");
    }
  }, [toast]);

  const hasMultipleTeachers = Boolean(
    lesson.second_teacher_id ||
    (lesson.teacher_name && /[,/]/.test(lesson.teacher_name)) ||
    (lesson.teacher_room && lesson.second_teacher_room)
  );

  const activeTeacherIdx = useMemo(() => {
    if (!isTeacherView || !hasMultipleTeachers) return null;
    if (currentTeacherId != null) {
      if (lesson.second_teacher_id && lesson.second_teacher_id === currentTeacherId) return 1;
      if (lesson.teacher_id && lesson.teacher_id === currentTeacherId) return 0;
    }
    if (currentTeacherName && lesson.teacher_name) {
      const parts = lesson.teacher_name.split(/\s*[,/]\s*/).map((p) => p.trim().toLowerCase());
      const curLastName = currentTeacherName.trim().toLowerCase().split(/[\s.]+/)[0];
      if (parts[1] && (parts[1].includes(curLastName) || curLastName.includes(parts[1].split(/[\s.]+/)[0]))) return 1;
      if (parts[0] && (parts[0].includes(curLastName) || curLastName.includes(parts[0].split(/[\s.]+/)[0]))) return 0;
    }
    return 0;
  }, [isTeacherView, hasMultipleTeachers, currentTeacherId, lesson.second_teacher_id, lesson.teacher_id, currentTeacherName, lesson.teacher_name]);

  const secondaryItems = useMemo(() => {
    if (isTeacherView) {
      const groups = parseLessonGroups(lesson);
      if (hasMultipleTeachers && activeTeacherIdx !== null) {
        return groups.map((g) => ({
          ...g,
          displayName: `${g.displayName} · ${activeTeacherIdx + 1} підгр.`,
        }));
      }
      return groups;
    }
    return parseLessonTeachers(lesson);
  }, [isTeacherView, lesson, hasMultipleTeachers, activeTeacherIdx]);

  const isDualTeachers = !isTeacherView && secondaryItems.length === 2;
  const isDualTeachersOrSplit = isDualTeachers || (isTeacherView && hasMultipleTeachers);

  const effectiveSubgroup = useMemo(() => {
    if (selectedSubgroup === 1 || selectedSubgroup === 2) return selectedSubgroup;
    if (selectedSubgroup === "all") return null;
    if (!isDualTeachers || !isLinked) return null;
    return inferSubgroup(secondaryItems, personalSubgroup, personalTeachers);
  }, [selectedSubgroup, isDualTeachers, isLinked, personalSubgroup, secondaryItems, personalTeachers]);

  const handleSubgroupToggle = (target: 1 | 2 | "all") => {
    vibrateTap(10);
    if (target === "all" || effectiveSubgroup === target) {
      updateSetting("defaultSubgroup", "all");
    } else {
      updateSetting("defaultSubgroup", target);
    }
  };

  const [startMin, endMin] = parseLessonMinutes(lesson.time) ?? [null, null];
  const isTodayTarget = isScheduled(lesson) && nowState?.dateIso === targetDate;

  const isLive = Boolean(
    isTodayTarget && startMin !== null && endMin !== null && nowState && nowState.minutes >= startMin && nowState.minutes < endMin
  );
  const isUpcomingSoon = Boolean(
    isTodayTarget && startMin !== null && nowState && nowState.minutes >= startMin - 15 && nowState.minutes < startMin
  );
  const isMeetingLiveOrSoon = isLive || isUpcomingSoon;

  const progressPercent =
    isLive && startMin !== null && endMin !== null && nowState
      ? Math.min(100, Math.max(0, Math.round(((nowState.minutes - startMin) / (endMin - startMin)) * 100)))
      : 0;
  const remainingMin = isLive && endMin !== null && nowState ? Math.max(1, endMin - nowState.minutes) : 0;

  const rawTasks = useMemo(
    () => (isTeacherView || canEdit || scheduleMode === "admin" || !hasGroupAccess ? [] : extractClassroomTasks(lesson.note)),
    [isTeacherView, canEdit, scheduleMode, hasGroupAccess, lesson.note]
  );

  const { tasks, completedTasks } = useMemo(() => {
    if (rawTasks.length === 0) {
      return { tasks: [] as ClassroomTaskItem[], completedTasks: [] as ClassroomTaskItem[] };
    }
    const sorted = sortTasksByDeadline(rawTasks);
    const active: ClassroomTaskItem[] = [];
    const done: ClassroomTaskItem[] = [];
    for (const t of sorted) {
      if (!isOwnTask(isLinked, submissions, t.url, t.teacher, personalTeachers, t.title, effectiveSubgroup, isDualTeachers ? [secondaryItems[0]?.name || "", secondaryItems[1]?.name || ""] : undefined)) {
        continue;
      }
      if (isLinked) {
        const key = extractClassroomTaskKey(t.url);
        const sub = submissions[t.url] || (key ? submissions[key] : null);
        if (
          sub &&
          (sub.state === "TURNED_IN" ||
            sub.state === "RETURNED" ||
            sub.state === "MANUAL_DONE")
        ) {
          done.push(t);
          continue;
        }
      }
      active.push(t);
    }
    return { tasks: active, completedTasks: done };
  }, [rawTasks, isLinked, submissions, personalTeachers, effectiveSubgroup, isDualTeachers, secondaryItems]);

  const nearestDated = useMemo(
    () => tasks.find((t) => t.deadline.formattedDate || (t.deadline.day && t.deadline.month)) || null,
    [tasks]
  );
  const highlightTask = nearestDated || tasks[0] || null;

  const meetings = useMemo(
    () =>
      extractOnlineMeetings(
        lesson.note,
        lesson.room,
        lesson.teacher_name,
        lesson.subject_name,
        lesson.teacher_room,
        lesson.second_teacher_room
      ),
    [lesson.note, lesson.room, lesson.teacher_name, lesson.subject_name, lesson.teacher_room, lesson.second_teacher_room]
  );
  const visibleNoteText = useMemo(() => getVisibleUserNote(lesson.note), [lesson.note]);

  const rawRooms = useMemo(() => splitRoomTokens(lesson.room_override || lesson.room), [lesson.room_override, lesson.room]);
  const subgroupRooms = useMemo(() => resolveSubgroupRooms(lesson, true), [lesson]);

  const teacherMeetings = useMemo(() => {
    if (!isDualTeachersOrSplit || meetings.length === 0) return [null, null] as [MeetingInfo | null, MeetingInfo | null];
    const teacherNames = isTeacherView
      ? (lesson.teacher_name ? lesson.teacher_name.split(/\s*[,/]\s*/).map((s) => s.trim()) : [])
      : [secondaryItems[0]?.name || "", secondaryItems[1]?.name || ""];
    return resolveTeacherMeetings(meetings, teacherNames);
  }, [isDualTeachersOrSplit, isTeacherView, lesson.teacher_name, secondaryItems, meetings]);

  const singleSubgroupIdx = isDualTeachers && effectiveSubgroup != null ? effectiveSubgroup - 1 : null;
  const isSingleSubgroupShown = singleSubgroupIdx !== null;
  const locationIndex = isTeacherView ? activeTeacherIdx : singleSubgroupIdx;
  const row3Meetings = useMemo(() => {
    if (!isDualTeachers) return meetings;
    return meetings.filter(m => !teacherMeetings.includes(m));
  }, [isDualTeachers, meetings, teacherMeetings]);

  const weekGridMeetings = useMemo(() => {
    if (locationIndex === null) return row3Meetings;
    const own = teacherMeetings[locationIndex];
    if (own) return [own];
    const otherIdx = locationIndex === 0 ? 1 : 0;
    if (meetings.length !== 1 || teacherMeetings[otherIdx]) return [];
    const surname = !isTeacherView && secondaryItems[otherIdx]?.name.split(/[\s.]+/)[0].toLowerCase();
    return surname && meetings[0].label?.toLowerCase().includes(surname) ? [] : meetings;
  }, [locationIndex, row3Meetings, meetings, teacherMeetings, isTeacherView, secondaryItems]);
  const primaryMeeting = weekGridMeetings[0] ?? null;
  const displayRooms = useMemo(() => {
    if (locationIndex === null) return learningMode === "online" && primaryMeeting ? [] : rawRooms;
    const room = subgroupRooms[locationIndex];
    if (!room || primaryMeeting || (!hasGroupAccess && (lesson.has_protected_link || lesson.is_online))) return [];
    return [room];
  }, [locationIndex, learningMode, primaryMeeting, rawRooms, subgroupRooms, hasGroupAccess, lesson.has_protected_link, lesson.is_online]);

  const roomsLabel = useMemo(() => formatRoomsList(displayRooms), [displayRooms]);
  const showLocation = !isDualTeachers || isSingleSubgroupShown;
  const showLockedLink = !hasGroupAccess && (lesson.has_protected_link || (lesson.is_online && !displayRooms.length));

  const groupedTasks = useMemo(() => {
    if (!isDualTeachers || tasks.length === 0) return [{ teacher: null, items: tasks }];
    return groupDualTeacherTasks(tasks, secondaryItems, effectiveSubgroup);
  }, [isDualTeachers, tasks, secondaryItems, effectiveSubgroup]);

  const groupedCompletedTasks = useMemo(() => {
    if (!isDualTeachers || completedTasks.length === 0) return [{ teacher: null, items: completedTasks }];
    return groupDualTeacherTasks(completedTasks, secondaryItems, effectiveSubgroup);
  }, [isDualTeachers, completedTasks, secondaryItems, effectiveSubgroup]);

  const eventBadge = useMemo(
    () => getEventBadge(lesson.event_type, lesson.event_title),
    [lesson.event_type, lesson.event_title]
  );

  const stateClass = isSwapSource
    ? "border-amber-400 ring-2 ring-amber-400/80 bg-amber-400/10 shadow-[0_0_15px_rgba(251,191,36,0.2)]"
    : isSelected
      ? "border-sys-accent ring-2 ring-sys-accent/60 bg-sys-accent/10"
      : lesson.is_cancelled
        ? "border-rose-500/40 border-dashed bg-rose-500/[0.04] opacity-80"
        : isLive
          ? "border-sys-accent/20 shadow-[0_8px_26px_-10px_rgb(var(--sys-accent)/0.28)]"
          : eventBadge
            ? eventBadge.cardClass
            : lesson.is_replacement
              ? "border-sys-warning/40 ring-1 ring-sys-warning/60 bg-sys-warning/[0.03]"
              : isSelectedForMove
                ? "border-emerald-400 ring-1 ring-emerald-400/70"
                : !isDay && isTodayTarget
                  ? "border-sys-accent/40 bg-sys-accent/[0.05] shadow-[0_0_14px_rgb(var(--sys-accent)/0.1)]"
                  : "border-sys-border";

  const sharedActionProps = {
    lesson,
    targetDate,
    isEvent,
    canEditAction,
    canMove,
    isTemplateMode,
    movingLesson,
    visibleNoteText,
    moreOpen,
    onToggleMore: () => setMoreOpen((prev) => !prev),
    onCloseMore: () => setMoreOpen(false),
    onEdit,
    onRestoreDated,
    onRemoveReplacement,
    onCopySelect,
    onMoveSelect,
    onSwapSelect,
    onDeleteTemplate,
    onCancelDated,
    onOpenPermanentSchedule,
    onOpenNoteModal: (modeValue: "edit" | "history") => setNoteModalMode(modeValue),
  };

  const sharedSubgroupProps = {
    lesson,
    isTeacherView,
    isDualTeachers,
    isSingleSubgroupShown,
    singleSubgroupIdx,
    secondaryItems,
    teacherMeetings,
    row3Meetings,
    subgroupRooms,
    hasGroupAccess,
    isMeetingLiveOrSoon,
    onSubgroupToggle: handleSubgroupToggle,
    onQuickJump,
    onLockedClick: handleLockedMeetingClick,
    onMeetingLinkClick: handleMeetingLinkClick,
  };

  return (
    <article
      data-density={cards?.size}
      data-finished={cards?.dimPast && nowState && targetDate && isScheduled(lesson) &&
        (nowState.dateIso > targetDate || (isTodayTarget && endMin !== null && nowState.minutes >= endMin)) || undefined}
      data-lesson-key={isDay && targetDate ? lessonKey(targetDate, lesson) : undefined}
      tabIndex={isDay ? -1 : undefined}
      data-changed={(lesson.is_replacement && !lesson.is_cancelled) || undefined}
      data-live={isLive ? "true" : undefined}
      data-open={isHwOpen || moreOpen ? "true" : undefined}
      draggable={canMove}
      onDragStart={(event) => {
        if (!canMove) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.setData("text/plain", String(lesson.id));
        event.dataTransfer.effectAllowed = event.altKey ? "copy" : "move";
        if (event.altKey && onCopySelect) {
          onCopySelect(lesson);
        } else {
          onMoveSelect?.(lesson);
        }
      }}
      className={`group/card relative flex min-w-0 flex-col rounded-2xl border bg-sys-card shadow-sm transition-colors duration-150 ease-out ${
        isHwOpen || moreOpen ? "z-40 !translate-y-0" : ""
      } ${
        isDay
          ? "lesson-card-day"
          : "lesson-card-week rounded-xl h-full flex flex-col justify-between"
      } ${stateClass} ${!lesson.is_relevant_this_week ? "opacity-60" : ""} ${
        canMove ? "cursor-grab active:cursor-grabbing" : ""
      }`}
    >
      {isLive && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit] overflow-hidden"
        >
          <div
            className={`absolute bottom-0 inset-x-0 bg-sys-accent/15 ${
              isDay ? "h-[2px]" : "h-[2.5px]"
            }`}
          >
            {/* scaleX замість width: прогрес оновлюється щохвилини без перерахунку layout */}
            <div
              className="h-full w-full origin-left bg-sys-accent transition-transform duration-slow ease-smooth transform-gpu motion-reduce:transition-none"
              style={{ transform: `scaleX(${progressPercent / 100})` }}
            />
          </div>
        </div>
      )}

      {isDay && (
        <div className="flex items-start gap-3 sm:gap-5 w-full">
          {!hideTimeColumn && (
            <div className="flex flex-col w-[3.7rem] sm:w-[5.5rem] shrink-0 border-r border-sys-border/70 tabular-nums">
              <span className={`text-base sm:text-xl leading-snug font-bold ${isLive ? "text-sys-accent" : "text-sys-text-primary"}`}>{startT}</span>
              <span className="text-[13px] sm:text-sm text-sys-text-secondary leading-5">
                {endT || DEFAULT_LESSON_TIMES[lesson.lesson_number]?.split(/[-–—]/)[1] || ""}
              </span>
              <span className="mt-1 text-[11px] sm:text-xs text-sys-text-secondary">{lesson.lesson_number} пара</span>
            </div>
          )}

          <div className="flex-1 min-w-0 self-center flex flex-col gap-1">
            {canEdit && (
              <div className="flex justify-end">
                <LessonCardActions variant={isMobile ? "mobile-day" : "desktop-day"} {...sharedActionProps} />
              </div>
            )}
            <div className="flex flex-col gap-x-4 gap-y-1 sm:flex-row sm:items-center">
              <div className="min-w-0 sm:flex-1">
                {renderSubjectTitle("text-base sm:text-[18px] leading-snug font-semibold [overflow-wrap:anywhere]")}
                {lesson.event_title && lesson.event_title !== lesson.subject_name && (
                  <span className="text-xs sm:text-sm text-sys-text-secondary [overflow-wrap:anywhere]">{lesson.event_title}</span>
                )}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm text-sys-text-secondary empty:hidden">
                  <SubgroupTeacherBlock variant={isMobile ? "mobile-day" : "desktop-day"} {...sharedSubgroupProps} />
                  {isMobile && showLocation && displayRooms.length > 0 && (
                    <span className="font-semibold text-sys-text-primary [overflow-wrap:anywhere]">{roomsLabel}</span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 sm:max-w-[42%] sm:justify-end empty:hidden">
                {isLive && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-sys-accent font-semibold tabular-nums"
                    title={`Триває пара · ${progressPercent}%`}>
                    <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                    Зараз · ще {remainingMin} хв
                  </span>
                )}
                {isUpcomingSoon && !canEdit && nowState && startMin !== null && (
                  <span className="text-xs font-semibold text-sys-accent tabular-nums">
                    Початок через {startMin - nowState.minutes} хв
                  </span>
                )}
                {changeAction}
                <TemplateWeekBadge isTemplateMode={isTemplateMode} weekType={lesson.week_type} />
                {!changedReplacement && <LessonStatusBadge lesson={lesson} eventBadge={eventBadge} compact subtle={!canEdit} />}
                {!isMobile && showLocation && displayRooms.length > 0 && (
                  <span className="text-sm text-sys-text-secondary font-semibold [overflow-wrap:anywhere]">{roomsLabel}</span>
                )}
                {primaryMeeting && (showLocation || !isMobile) ? (
                  <MeetingActionBadge
                    meeting={primaryMeeting}
                    variant={isMobile ? "mobile-row" : "desktop-day"}
                    hasGroupAccess={hasGroupAccess}
                    isLiveOrSoon={isMeetingLiveOrSoon}
                    onLockedClick={handleLockedMeetingClick}
                    onLinkClick={handleMeetingLinkClick}
                  />
                ) : showLocation && showLockedLink ? (
                  <LockedMeetingBadge platform={meetings[0]?.platform} size="normal" onClick={handleLockedMeetingClick} />
                ) : null}
              </div>
            </div>
            {showHw && tasks.length > 0 && (
              <DayTasksSection
                variant={isMobile ? "mobile" : "desktop"}
                lesson={lesson}
                tasks={tasks}
                highlightTask={highlightTask}
                groupedTasks={groupedTasks}
                completedTasksCount={completedTasks.length}
                groupedCompletedTasks={groupedCompletedTasks}
                submissions={submissions}
                isDualTeachers={isDualTeachers && !isSingleSubgroupShown}
                isLinked={isLinked}
                isHwOpen={isHwOpen}
                onToggleHw={toggleHw}
              />
            )}
            {!cards?.hideNotes && visibleNoteText && (
              <p className="text-xs text-sys-text-secondary italic [overflow-wrap:anywhere]">{visibleNoteText}</p>
            )}
          </div>
        </div>
      )}

      {!isDay && (
        // На 1024–1279px колонки сітки вузькі (~185px): колонка часу забирала третину ширини,
        // і назви предметів/прізвища рвались посеред слова. Там номер і час ідуть рядком над назвою.
        <div className="flex items-stretch gap-2.5 sm:gap-3 h-full lg:max-xl:flex-col lg:max-xl:gap-1.5">
          {!hideTimeColumn && (
            <div className="ui-mono-slot flex w-11 sm:w-12 shrink-0 flex-col text-left lg:max-xl:w-auto lg:max-xl:flex-row lg:max-xl:items-baseline lg:max-xl:gap-2">
              <div className="flex items-center gap-1.5">
                <span className={`text-lg sm:text-xl font-bold leading-none transition-colors ${isLive ? "text-sys-accent font-black" : "text-sys-text-primary"}`}>
                  {lesson.lesson_number}
                </span>
              </div>
              <span className="text-xs sm:text-xs font-semibold text-sys-text-secondary mt-1 lg:max-xl:mt-0 whitespace-nowrap">
                {startT}
              </span>
              {isLive && (
                <span
                  title={`Триває пара · ${progressPercent}%`}
                  className="mt-1 lg:max-xl:mt-0 lg:max-xl:ml-auto inline-flex items-center rounded-md border border-sys-accent/25 bg-sys-accent/10 px-1.5 py-0.5 text-[10px] font-semibold text-sys-accent whitespace-nowrap self-start"
                >
                  {remainingMin} хв
                </span>
              )}
            </div>
          )}

          <div className="flex min-w-0 flex-1 flex-col gap-1 h-full">
            <div className="min-w-0">
              {renderSubjectTitle("font-semibold leading-snug text-sm sm:text-[15px]", lesson.subject_name)}
              {lesson.event_title && lesson.event_title !== lesson.subject_name && (
                <span className="mt-0.5 block text-xs font-medium text-sys-text-secondary [overflow-wrap:anywhere]">
                  {lesson.event_title}
                </span>
              )}
            </div>

            <SubgroupTeacherBlock variant="week" {...sharedSubgroupProps} />

            <div
              className="mt-auto flex flex-wrap items-end gap-x-2 gap-y-1.5 pt-2 w-full"
              style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: "6px 8px" }}
            >
              <div
                className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1"
                style={{ display: "flex", flexWrap: "wrap", gap: "6px", flex: "1 1 auto", minWidth: 0 }}
              >
                {(!isDualTeachers || isSingleSubgroupShown) &&
                  displayRooms.length > 0 &&
                  displayRooms.map((rm, idx) => (
                    <span
                      key={`${rm}-${idx}`}
                      title={formatRoom(rm)}
                      className="ui-mono-slot inline-flex max-w-full items-center rounded-md border border-sys-border bg-sys-tabActive px-2 py-0.5 text-xs font-medium text-sys-text-primary [overflow-wrap:anywhere]"
                    >
                      <span>{formatRoom(rm)}</span>
                    </span>
                  ))}

                {weekGridMeetings.map((m, idx) => (
                  <MeetingActionBadge
                    key={`${m.url}-${idx}`}
                    meeting={m}
                    variant="week"
                    hasGroupAccess={hasGroupAccess}
                    isLiveOrSoon={isMeetingLiveOrSoon}
                    onLockedClick={handleLockedMeetingClick}
                    onLinkClick={handleMeetingLinkClick}
                  />
                ))}
                {weekGridMeetings.length === 0 &&
                  (!isDualTeachers || isSingleSubgroupShown) &&
                  !hasGroupAccess &&
                  (lesson.has_protected_link || (lesson.is_online && displayRooms.length === 0)) && (
                    <LockedMeetingBadge
                      platform={meetings[0]?.platform}
                      size="tiny"
                      onClick={handleLockedMeetingClick}
                    />
                  )}

                {showHw && tasks.length > 0 && (
                  <WeekTasksTrigger
                    lesson={lesson}
                    tasks={tasks}
                    isLinked={isLinked}
                    isHwOpen={isHwOpen}
                    onToggleHw={toggleHw}
                  />
                )}

                {changeAction}
                <TemplateWeekBadge isTemplateMode={isTemplateMode} weekType={lesson.week_type} />
                {!changedReplacement && <LessonStatusBadge lesson={lesson} eventBadge={eventBadge} compact />}
              </div>

              {canEdit && <LessonCardActions variant="week" {...sharedActionProps} />}
            </div>

            {showHw && tasks.length > 0 && (
              <WeekTasksPopover
                show={isHwOpen}
                lesson={lesson}
                tasks={tasks}
                nearestDated={nearestDated}
                groupedTasks={groupedTasks}
                completedTasksCount={completedTasks.length}
                groupedCompletedTasks={groupedCompletedTasks}
                submissions={submissions}
                isLinked={isLinked}
                onClose={() => setIsHwOpen(false)}
                onToggleHw={toggleHw}
              />
            )}

            {!cards?.hideNotes && visibleNoteText && (
              <p className="mt-1 flex items-center gap-1.5 text-xs text-sys-text-secondary/90 [overflow-wrap:anywhere] italic border-t border-sys-border/20 pt-1">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-sys-text-muted">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                <span>{visibleNoteText}</span>
              </p>
            )}
          </div>
        </div>
      )}

      {noteModalMounted && (
        <LessonNoteModal
          isOpen={Boolean(noteModalMode)}
          lesson={lesson}
          date={targetDate}
          initialMode={lastNoteModalMode}
          onClose={() => setNoteModalMode(null)}
        />
      )}
    </article>
  );
});
