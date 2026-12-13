import { SITE_URL } from "../site";
import type { ScheduleResponse } from "../api";
import { parseCalendarDateIso } from "../calendarDate";
import { KYIV_TIME_FMT, formatKyivDateIso } from "../date";
import { isScheduled, lessonKey, parseLessonMinutes } from "./dayHelpers";
import { weekEntries, type Audience } from "./planner";

function utcStamp(date: Date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

// Resolve the offset on the lesson date, even when the device is outside Ukraine.
function kyivStamp(date: string, minutes: number) {
  const noon = new Date(date + "T12:00:00Z");
  const [hour, minute] = KYIV_TIME_FMT.format(noon).split(":").map(Number);
  const instant = new Date(noon.getTime() + (minutes - hour * 60 - minute) * 60000);
  const [actualHour, actualMinute] = KYIV_TIME_FMT.format(instant).split(":").map(Number);
  if (formatKyivDateIso(instant) !== date || actualHour * 60 + actualMinute !== minutes) return null;
  return utcStamp(instant);
}

function escapeText(text: string) {
  return text.replace(/([\\;,])/g, "\\$1").replace(/\r\n?|\n/g, "\\n");
}

// iCalendar folds lines at 75 octets, including the continuation space.
function foldLine(line: string) {
  let result = "";
  let bytes = 0;
  for (const char of Array.from(line)) {
    const code = char.codePointAt(0)!;
    const width = code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    if (bytes + width > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += char;
    bytes += width;
  }
  return result;
}

export function calendarSubscription(mode: Audience["mode"], id?: number | null, subgroup?: 1 | 2 | null) {
  if (!id || !Number.isSafeInteger(id) || id < 1) return "";
  const kind = mode === "teacher" ? "teacher" : "group";
  const suffix = kind === "group" && subgroup ? "-" + subgroup : "";
  return SITE_URL + "/calendar/" + kind + "/" + id + suffix + ".ics";
}

export function buildCalendar(
  days: ScheduleResponse[], audience: Audience, reminder: number, now = new Date(),
  feed?: { name: string; scope: string }
) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//DFKR//Schedule//UK", "CALSCALE:GREGORIAN"];
  if (feed) lines.push("X-WR-CALNAME:" + escapeText(feed.name), "X-WR-TIMEZONE:Europe/Kyiv");
  const stamp = utcStamp(now);
  const slotCounts = new Map<string, number>();
  const seen = new Set<string>();
  let skipped = 0;
  for (const { date, lesson, title, secondary, place } of weekEntries(days, audience)) {
    if (!isScheduled(lesson)) continue;
    const range = parseLessonMinutes(lesson.time);
    if (!range || !parseCalendarDateIso(date)) {
      skipped++;
      continue;
    }
    const start = kyivStamp(date, range[0]);
    const end = kyivStamp(date, range[1]);
    if (!start || !end) {
      skipped++;
      continue;
    }
    let uid = lessonKey(date, lesson);
    if (feed) {
      // A substitution can change the database row ID. Keep the event in its original slot.
      const slot = [feed.scope, date, lesson.lesson_number, lesson.group_id ?? 0].join("-");
      const position = slotCounts.get(slot) ?? 0;
      slotCounts.set(slot, position + 1);
      uid = slot + "-" + position;
    }
    if (seen.has(uid)) continue;
    seen.add(uid);
    const summary = escapeText(title || "Заняття");
    lines.push(
      "BEGIN:VEVENT",
      "UID:" + uid + "@rozklad-dfkr.pp.ua",
      "DTSTAMP:" + stamp,
      "DTSTART:" + start,
      "DTEND:" + end,
      "SUMMARY:" + summary,
    );
    if (place) lines.push("LOCATION:" + escapeText(place));
    const group = audience.mode === "student" && lesson.group_name ? "Група " + lesson.group_name : "";
    const description = [group, secondary, lesson.is_replacement ? "Заміна" : ""].filter(Boolean).join(" · ");
    if (description) lines.push("DESCRIPTION:" + escapeText(description));
    if (reminder > 0) {
      lines.push("BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT" + reminder + "M", "DESCRIPTION:" + summary, "END:VALARM");
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return { count: seen.size, skipped, content: lines.map(foldLine).join("\r\n") + "\r\n" };
}

export function downloadCalendar(content: string, name: string) {
  const file = new Blob([content], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name + ".ics";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
