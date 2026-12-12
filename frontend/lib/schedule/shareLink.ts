import {
  addDaysToCalendarIso,
  getCalendarWeekdayMon0,
  getMondayCalendarIso,
  parseCalendarDateIso,
} from "../calendarDate";
import { SITE_URL } from "../site";
import { toTeacherSlug } from "../slug";

export interface SharedPeriod {
  view: "today" | "week";
  weekStart: string;
  dayIndex: number;
}

// Only share the public owner and calendar period. Never forward the current query or fragment.
export function scheduleShareUrl(
  mode: "student" | "teacher",
  name: string | undefined,
  date: string,
  wholeWeek: boolean
): string | null {
  const owner = name?.trim();
  if (!owner || !parseCalendarDateIso(date)) return null;
  let path: string;
  if (mode === "teacher") {
    const slug = toTeacherSlug(owner);
    if (owner.includes("!") || owner.includes(",") || slug === "teacher") return null;
    path = "/teacher/" + slug;
  } else {
    if (owner === "." || owner === "..") return null;
    path = "/group/" + encodeURIComponent(owner);
  }
  if (!wholeWeek && getCalendarWeekdayMon0(date) >= 5) return null;
  return SITE_URL + path + (wholeWeek ? "?week=" + getMondayCalendarIso(date) : "?date=" + date);
}

// undefined means a normal visit, null means a malformed or unavailable shared period.
export function parseSharedPeriod(
  search: string, semesterStart: string | null, maxDate: string
): SharedPeriod | null | undefined {
  const params = new URLSearchParams(search);
  const days = params.getAll("date");
  const weeks = params.getAll("week");
  if (!days.length && !weeks.length) return undefined;
  if (days.length + weeks.length !== 1) return null;
  const date = days[0] ?? weeks[0];
  if (!parseCalendarDateIso(date) || date !== date.trim() || date > maxDate) return null;
  const dayIndex = getCalendarWeekdayMon0(date);
  if (dayIndex >= 5 || (weeks.length && dayIndex !== 0)) return null;
  const lastDay = weeks.length ? addDaysToCalendarIso(date, 4) : date;
  if (semesterStart && parseCalendarDateIso(semesterStart) && lastDay < semesterStart) return null;
  return { view: weeks.length ? "week" : "today", weekStart: getMondayCalendarIso(date), dayIndex };
}
