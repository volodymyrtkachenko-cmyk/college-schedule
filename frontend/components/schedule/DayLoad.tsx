import type { ScheduleResponse } from "../../lib/api";
import { formatPlural } from "../../lib/format";
import { getDaySlots, isChange } from "../../lib/schedule/dayHelpers";

export function DayLoad({ day }: { day?: ScheduleResponse }) {
  const count = day && getDaySlots(day).length;
  const changed = day?.lessons.some(isChange);
  return (
    <span className="mt-1 inline-flex h-4 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-sys-text-secondary">
      {changed && <span role="img" aria-label="Є зміни" title="Є зміни" className="size-1.5 rounded-full bg-amber-600 dark:bg-amber-400" />}
      {count !== undefined && (count ? formatPlural(count, "пара", "пари", "пар") : day?.period_info ? "Період" : "Вільно")}
    </span>
  );
}
