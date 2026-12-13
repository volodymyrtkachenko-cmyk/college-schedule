import { createHash } from "node:crypto";
import { formatKyivDateIso, getKyivInitialWeekAnchor } from "../../../../lib/date";
import { addDaysToCalendarIso } from "../../../../lib/calendarDate";
import { fetchScheduleWeekForSsr, fetchSsrJson } from "../../../../lib/ssrApi";
import { buildCalendar } from "../../../../lib/schedule/calendarExport";
import { completeWeek, publicWeek } from "../../../../lib/schedule/publicWeek";
import type { ReferenceRecord } from "../../../../lib/api";

export const dynamic = "force-dynamic";

function unavailable() {
  return new Response(null, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "300" } });
}

export async function GET(request: Request, { params }: { params: { kind: string; file: string } }) {
  const { kind, file } = params;
  const match = /^([1-9]\d{0,9})(?:-([12]))?\.ics$/.exec(file);
  if (!match || !["group", "teacher"].includes(kind) || (kind === "teacher" && match[2]) ||
      Number(match[1]) > 2147483647) return new Response(null, { status: 404 });
  const group = kind === "group";
  const id = Number(match[1]);
  const directory = await fetchSsrJson<ReferenceRecord[]>(group ? "/api/groups" : "/api/teachers", 900);
  if (!Array.isArray(directory) || !directory.length) return unavailable();
  const owner = directory.find(row => row.id === id);
  if (!owner?.name || (!group && /[!,]/.test(owner.name))) return new Response(null, { status: 404 });

  const monday = formatKyivDateIso(getKyivInitialWeekAnchor());
  const starts = [-7, 0, 7].map(offset => addDaysToCalendarIso(monday, offset));
  const weeks = await Promise.all(starts.map(targetDateIso => fetchScheduleWeekForSsr({
    targetDateIso, ...(group ? { groupId: id } : { teacherId: id }),
  })));
  if (weeks.some((days, index) => !completeWeek(days, starts[index]))) return unavailable();

  const subgroup = match[2] === "1" ? 1 : match[2] === "2" ? 2 : null;
  const name = "ДФКР · " + owner.name + (subgroup ? " · " + subgroup + " підгр." : "");
  const calendar = buildCalendar(publicWeek(weeks.flat()), {
    mode: group ? "student" : "teacher", currentTeacherId: group ? null : id, subgroup,
  }, 0, new Date(), { name, scope: kind + "-" + id });
  if (calendar.skipped) return unavailable();
  const hash = createHash("sha256").update(calendar.content.replace(/^DTSTAMP:.*$/gm, "")).digest("hex");
  const headers = {
    "Content-Type": "text/calendar; charset=utf-8",
    "Cache-Control": "public, max-age=60, s-maxage=300, stale-if-error=86400",
    "X-Robots-Tag": "noindex",
    ETag: 'W/"' + hash + '"',
  };
  if (request.headers.get("if-none-match") === headers.ETag) return new Response(null, { status: 304, headers });
  return new Response(calendar.content, { headers });
}
