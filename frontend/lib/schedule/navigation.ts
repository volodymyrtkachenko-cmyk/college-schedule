import type {
  LearningMode,
  LearningModeOverride,
  ReferenceRecord,
  ScheduleResponse,
  WeekType,
} from "../api";
import { formatLessonDetails } from "../format";
import {
  UKR_DAY_MONTH_SHORT_FMT,
  UKR_MONTH_SHORT_FMT,
  UKR_WEEKDAY_LONG_FMT,
  KYIV_TIME_FMT,
  formatKyivDateIso,
  getKyivTomorrowDateIso,
  getSyncedNow,
} from "../date";
import {
  addDaysToCalendarIso,
  calendarDateIsoToUtcDate,
  diffCalendarWeeks,
  getCalendarWeekdayMon0,
  parseCalendarDateIso,
} from "../calendarDate";

const EN_KYIV_DOW_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Kyiv",
  weekday: "short",
});

const KYIV_DOW_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const SHORT_DAY_NAMES = ["Пн", "Вт", "Ср", "Чт", "Пт"] as const;

export interface WeekDayMini {
  index: number;
  name: string;
  dateStr: string;
  iso: string;
}

export interface HeaderLearningModeData {
  mode: LearningMode;
  override: LearningModeOverride | null;
  baseLabel: string;
  fullLabel: string;
  title: string;
}

/**
 * Returns the day of week (0 = Sun .. 6 = Sat) in the Europe/Kyiv timezone.
 */
export function getKyivWeekday(d: Date): number {
  const short = EN_KYIV_DOW_FMT.format(d);
  return KYIV_DOW_MAP[short] ?? d.getDay();
}

/**
 * Returns the active weekday tab index (0..4 for Mon..Fri, falling back to 0 on weekends).
 */
export function getActualTodayIndex(now: Date = getSyncedNow()): number {
  const dow = getKyivWeekday(now);
  if (dow >= 1 && dow <= 5) return dow - 1;
  return 0;
}

/**
 * Returns tomorrow's weekday index after 15:20 on Mon-Thu so evening views look ahead cleanly.
 */
export function getEveningSelectedDayIndex(now: Date = new Date()): number | null {
  const dow = getKyivWeekday(now);
  if (dow >= 1 && dow <= 4) {
    const [kyivHour, kyivMin] = KYIV_TIME_FMT.format(now).split(":").map(Number);
    const totalMins = (kyivHour || 0) * 60 + (kyivMin || 0);
    if (totalMins >= 15 * 60 + 20) {
      return dow;
    }
  }
  return null;
}

/**
 * Checks whether Kyiv local time is on Mon-Thu at or past 15:20.
 */
export function isEveningAfterLessonsTime(now: Date = getSyncedNow()): boolean {
  const dow = getKyivWeekday(now);
  if (dow < 1 || dow > 4) return false;
  const [kyivHour, kyivMin] = KYIV_TIME_FMT.format(now).split(":").map(Number);
  const totalMins = (kyivHour || 0) * 60 + (kyivMin || 0);
  return totalMins >= 15 * 60 + 20;
}

/**
 * Calculates the 1-based academic week index from semester start to the selected week anchor.
 */
export function computeCurrentWeekNumber(
  semesterStart: string | null | undefined,
  weekAnchorDate: Date
): number | null {
  if (!semesterStart) return null;
  const anchorIso = formatKyivDateIso(weekAnchorDate);
  let startIso = semesterStart.trim();
  if (!parseCalendarDateIso(startIso)) {
    // Older cache entries may contain a timestamp instead of a calendar date.
    const timestamp = new Date(startIso);
    if (!startIso.includes("T") || !Number.isFinite(timestamp.getTime())) return null;
    startIso = formatKyivDateIso(timestamp);
  }
  const diffWeeks = diffCalendarWeeks(anchorIso, startIso) + 1;
  return diffWeeks > 0 ? diffWeeks : null;
}

/**
 * Resolves whether the viewed week is numerator, denominator, or both.
 */
export function resolveWeekType(
  week: ScheduleResponse[] | null | undefined,
  currentWeekNumber: number | null,
  isCurrentWeek: boolean,
  todayWeekType?: WeekType | null
): WeekType {
  if (week && week.length > 0 && week[0]?.week_type && week[0].week_type !== "both") {
    return week[0].week_type;
  }
  if (currentWeekNumber) {
    return currentWeekNumber % 2 === 1 ? "numerator" : "denominator";
  }
  if (isCurrentWeek && todayWeekType && todayWeekType !== "both") {
    return todayWeekType;
  }
  return todayWeekType ?? "both";
}

/**
 * Formats the Mon-Sun week range into a compact Ukrainian label such as "19–25 жовт.".
 */
export function formatCompactWeekRange(weekAnchorDate: Date): string {
  const startIso = formatKyivDateIso(weekAnchorDate);
  const endIso = addDaysToCalendarIso(startIso, 6);
  const startParts = parseCalendarDateIso(startIso);
  const endParts = parseCalendarDateIso(endIso);
  const startDay = startParts ? startParts.day : weekAnchorDate.getUTCDate();
  const endDay = endParts ? endParts.day : calendarDateIsoToUtcDate(endIso).getUTCDate();
  const startMonth = UKR_MONTH_SHORT_FMT.format(calendarDateIsoToUtcDate(startIso)).replace(".", "");
  const endMonth = UKR_MONTH_SHORT_FMT.format(calendarDateIsoToUtcDate(endIso)).replace(".", "");

  if (startMonth === endMonth) {
    return `${startDay}–${endDay} ${startMonth}.`;
  }
  return `${startDay} ${startMonth}. – ${endDay} ${endMonth}.`;
}

/**
 * Builds the 5 Mon-Fri quick-switch buttons for the current week anchor.
 */
export function buildWeekDaysMini(weekAnchorDate: Date): WeekDayMini[] {
  const anchorIso = formatKyivDateIso(weekAnchorDate);
  const days: WeekDayMini[] = [];
  for (let i = 0; i < 5; i++) {
    const iso = addDaysToCalendarIso(anchorIso, i);
    days.push({
      index: i,
      name: SHORT_DAY_NAMES[i],
      dateStr: `${Number(iso.slice(8, 10))}`,
      iso,
    });
  }
  return days;
}

/** Checks whether a YYYY-MM-DD calendar date lies within inclusive [minDateIso, maxDateIso] bounds. */
export function isDateWithinBounds(
  dateIso: string,
  minDateIso: string | null | undefined,
  maxDateIso: string | null | undefined
): boolean {
  if (minDateIso && dateIso < minDateIso) return false;
  if (maxDateIso && dateIso > maxDateIso) return false;
  return true;
}

/**
 * Clamps a weekday index (0..4) within a Mon-Fri week to stay inside [minDateIso, maxDateIso]
 * whenever the target week contains at least one in-bounds weekday.
 */
export function clampWeekDayIndex(
  weekAnchorDate: Date | string,
  selectedDayIndex: number,
  minDateIso: string | null | undefined,
  maxDateIso: string | null | undefined
): number {
  const anchorIso =
    typeof weekAnchorDate === "string"
      ? weekAnchorDate
      : formatKyivDateIso(weekAnchorDate);
  const safeIdx = Math.max(0, Math.min(4, selectedDayIndex));
  const currentIso = addDaysToCalendarIso(anchorIso, safeIdx);
  if (minDateIso && currentIso < minDateIso) {
    for (let i = 0; i <= 4; i++) {
      const candidate = addDaysToCalendarIso(anchorIso, i);
      if (isDateWithinBounds(candidate, minDateIso, maxDateIso)) return i;
    }
  }
  if (maxDateIso && currentIso > maxDateIso) {
    for (let i = 4; i >= 0; i--) {
      const candidate = addDaysToCalendarIso(anchorIso, i);
      if (isDateWithinBounds(candidate, minDateIso, maxDateIso)) return i;
    }
  }
  return safeIdx;
}

/**
 * Checks whether week navigation backward stays within minDateIso.
 */
export function canNavigatePrevWeekDate(weekAnchorDate: Date, minDateIso: string | null): boolean {
  if (!minDateIso) return true;
  const anchorIso = formatKyivDateIso(weekAnchorDate);
  return addDaysToCalendarIso(anchorIso, -3) >= minDateIso;
}

/**
 * Checks whether week navigation forward stays within maxDateIso.
 */
export function canNavigateNextWeekDate(weekAnchorDate: Date, maxDateIso: string | null): boolean {
  if (!maxDateIso) return true;
  const anchorIso = formatKyivDateIso(weekAnchorDate);
  return addDaysToCalendarIso(anchorIso, 7) <= maxDateIso;
}

/**
 * Checks whether stepping one school day backward stays within minDateIso.
 */
export function canNavigatePrevDayDate(
  weekAnchorDate: Date,
  selectedDayIndex: number,
  minDateIso: string | null
): boolean {
  if (!minDateIso) return true;
  const anchorIso = formatKyivDateIso(weekAnchorDate);
  const delta = selectedDayIndex > 0 ? selectedDayIndex - 1 : -3;
  return addDaysToCalendarIso(anchorIso, delta) >= minDateIso;
}

/**
 * Checks whether stepping one school day forward stays within maxDateIso.
 */
export function canNavigateNextDayDate(
  weekAnchorDate: Date,
  selectedDayIndex: number,
  maxDateIso: string | null
): boolean {
  if (!maxDateIso) return true;
  const anchorIso = formatKyivDateIso(weekAnchorDate);
  const delta = selectedDayIndex < 4 ? selectedDayIndex + 1 : 7;
  return addDaysToCalendarIso(anchorIso, delta) <= maxDateIso;
}

/**
 * Picks today's schedule or tomorrow's schedule after 15:25 on Mon-Thu when week data contains tomorrow.
 */
export function resolveDisplayDaySchedule(
  today: ScheduleResponse | null,
  week: ScheduleResponse[],
  now: Date = getSyncedNow()
): { displayDaySchedule: ScheduleResponse | null; isShowingTomorrow: boolean } {
  if (!today) return { displayDaySchedule: null, isShowingTomorrow: false };
  const [hh, mm] = KYIV_TIME_FMT.format(now).split(":");
  const kyivHour = Number(hh);
  const kyivMin = Number(mm);
  const totalMins = kyivHour * 60 + kyivMin;
  const dow = getCalendarWeekdayMon0(formatKyivDateIso(now));

  if (dow >= 0 && dow <= 3 && totalMins >= 15 * 60 + 25 && week.length > 0) {
    const tomorrowIso = getKyivTomorrowDateIso(now);
    const foundTomorrow = week.find((d) => d.date === tomorrowIso);
    if (foundTomorrow) {
      return { displayDaySchedule: foundTomorrow, isShowingTomorrow: true };
    }
  }
  return { displayDaySchedule: today, isShowingTomorrow: false };
}

/**
 * Computes the adaptive header badge summarizing offline vs online learning mode and any active override.
 */
export function computeHeaderLearningMode(params: {
  view: "today" | "week";
  week: ScheduleResponse[];
  selectedDaySchedule: ScheduleResponse | null;
  todayActualIso: string;
}): HeaderLearningModeData | null {
  const { view, week, selectedDaySchedule, todayActualIso } = params;
  let learningMode: LearningMode | null = null;
  let override: LearningModeOverride | null = null;

  if (view !== "week") {
    learningMode = selectedDaySchedule?.learning_mode ?? null;
    override = selectedDaySchedule?.learning_mode_override ?? null;
    if (override?.mode) {
      learningMode = override.mode;
    }
  } else if (week && week.length > 0) {
    const todayInWeek = week.find((d) => d.date === todayActualIso);
    override =
      todayInWeek?.learning_mode_override ??
      selectedDaySchedule?.learning_mode_override ??
      week.find((d) => Boolean(d.learning_mode_override))?.learning_mode_override ??
      null;

    if (override?.mode) {
      learningMode = override.mode;
    } else {
      learningMode =
        todayInWeek?.learning_mode ??
        selectedDaySchedule?.learning_mode ??
        week.find((d) => Boolean(d.learning_mode))?.learning_mode ??
        null;
    }
  }

  if (!learningMode) return null;

  const baseLabel = learningMode === "offline" ? "Очно" : "Дистанційно";

  let dateRangeStr: string | null = null;
  if (override?.start && override?.end) {
    const fmtShort = (iso: string) => {
      const [y, m, d] = iso.split("-").map(Number);
      return new Date(y, m - 1, d).toLocaleDateString("uk-UA", { day: "numeric", month: "short" });
    };
    dateRangeStr =
      override.start === override.end
        ? fmtShort(override.start)
        : `${fmtShort(override.start)} – ${fmtShort(override.end)}`;
  }

  const fullLabel = dateRangeStr ? `${baseLabel} · ${dateRangeStr}` : baseLabel;
  const title = override
    ? `${learningMode === "offline" ? "Очне" : "Дистанційне"} навчання${dateRangeStr ? ` (${dateRangeStr})` : ""}${
        override.reason ? `: ${override.reason}` : ""
      }`
    : `${learningMode === "offline" ? "Очне" : "Дистанційне"} навчання`;

  return {
    mode: learningMode,
    override,
    baseLabel,
    fullLabel,
    title,
  };
}

/**
 * Formats the whole week schedule into a shareable plain-text summary for clipboard sharing.
 */
export function formatWeekShareText(params: {
  week: ScheduleResponse[];
  mode: "student" | "teacher";
  groupId: number | null;
  teacherId: number | null;
  groups: ReferenceRecord[];
  teachers: ReferenceRecord[];
  weekRange: string;
  currentWeekNumber: number | null;
  weekType: string;
  subgroup?: 1 | 2 | null;
}): string {
  const { week, mode, groupId, teacherId, groups, teachers, weekRange, currentWeekNumber, weekType, subgroup } = params;
  const groupOrTeacher =
    mode === "student"
      ? groups.find((g) => g.id === groupId)?.name
        ? `Група ${groups.find((g) => g.id === groupId)?.name}`
        : "Розклад"
      : teachers.find((t) => t.id === teacherId)?.name
        ? `Викладач ${teachers.find((t) => t.id === teacherId)?.name}`
        : "Розклад";

  const weekMetaParts: string[] = [];
  if (currentWeekNumber) weekMetaParts.push(`${currentWeekNumber} тиждень`);
  if (weekType === "numerator") weekMetaParts.push("чисельник");
  else if (weekType === "denominator") weekMetaParts.push("знаменник");

  const header = `📅 ${groupOrTeacher}\n🗓 ${weekRange}${weekMetaParts.length > 0 ? ` · ${weekMetaParts.join(" · ")}` : ""}\n`;

  const dayBlocks = week
    .map((d) => {
      const dObj = calendarDateIsoToUtcDate(d.date);
      const dayRaw = UKR_WEEKDAY_LONG_FMT.format(dObj);
      const dayName = dayRaw.charAt(0).toUpperCase() + dayRaw.slice(1);
      const dayDate = UKR_DAY_MONTH_SHORT_FMT.format(dObj);
      const dayTags: string[] = [];
      if (d.is_shortened_day) dayTags.push("⏱ 50 хв");
      if (d.learning_mode_override) {
        dayTags.push(d.learning_mode_override.mode === "online" ? "Дистанційно" : "Очно");
      }
      const daySuffix = dayTags.length > 0 ? ` · ${dayTags.join(" · ")}` : "";

      const activeLessons = (d.lessons || []).filter((l) => !l.is_cancelled);
      if (d.period_info && activeLessons.length === 0) {
        return `▫️ ${dayName}, ${dayDate}${daySuffix}\n   📌 ${d.period_info.name || "Особливий період"}`;
      }
      if (activeLessons.length === 0) {
        return `▫️ ${dayName}, ${dayDate}${daySuffix}: пар немає`;
      }

      const lessons = [...activeLessons]
        .sort((a, b) => a.lesson_number - b.lesson_number || a.id - b.id)
        .map((l) => {
          const item = formatLessonDetails(l, mode, {
            subgroup: subgroup ?? null,
            currentTeacherId: teacherId,
          });
          const meta: string[] = [];
          if (item.roomText) meta.push(item.roomText);
          if (mode === "teacher" && l.group_name) meta.push(`гр. ${l.group_name}`);
          else if (mode === "student" && item.secondary) meta.push(item.secondary);
          if (item.meetings.length > 0) {
            const m = item.meetings[0];
            if (m.isProtected || !m.url) {
              meta.push("🔒 Онлайн");
            } else {
              const name =
                m.platform === "zoom"
                  ? "Zoom"
                  : m.platform === "meet"
                    ? "Meet"
                    : m.platform === "teams"
                      ? "Teams"
                      : "Онлайн";
              meta.push(`💻 ${name}`);
            }
          }

          const badge = l.event_type
            ? ` [${l.event_type === "exam" ? "Екзамен" : l.event_type === "credit" ? "Залік" : l.event_type === "consultation" ? "Консультація" : l.event_type === "defense" ? "Захист" : "Подія"}]`
            : l.is_replacement
              ? " ⚡ Заміна"
              : "";
          const metaStr = meta.length > 0 ? ` · ${meta.join(" · ")}` : "";
          return `  ${l.lesson_number}. ${l.time} — ${l.subject_name}${badge}${metaStr}`;
        })
        .join("\n");
      return `▫️ ${dayName}, ${dayDate}${daySuffix}:\n${lessons}`;
    })
    .join("\n\n");

  return `${header}\n${dayBlocks}`;
}
