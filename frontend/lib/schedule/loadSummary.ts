import { getMondayCalendarIso, parseCalendarDateIso, addDaysToCalendarIso } from "../calendarDate";

export function loadSummary(data: Record<string, number>, start: string, end: string) {
  const weeks = new Map<string, number>();
  const weekdays = [0,0,0,0,0];
  if (parseCalendarDateIso(start) && parseCalendarDateIso(end)) {
    let date = getMondayCalendarIso(start);
    while (date <= end && weeks.size < 60) {
      weeks.set(date, 0);
      date = addDaysToCalendarIso(date,7);
    }
  }
  let days = 0;
  for (const [iso, hours] of Object.entries(data)) {
    if (!parseCalendarDateIso(iso) || iso < start || iso > end || !Number.isFinite(hours) || hours <= 0) continue;
    const index = (new Date(iso).getUTCDay()+6)%7;
    if (index > 4) continue;
    days++;
    weekdays[index] += hours;
    const monday = getMondayCalendarIso(iso);
    weeks.set(monday,(weeks.get(monday) ?? 0) + hours);
  }
  return {days, weekdays, weeks: Array.from(weeks, ([date,hours]) => ({date,hours}))};
}
