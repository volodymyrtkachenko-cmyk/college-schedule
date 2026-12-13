"use client";

import { useEffect, useMemo, useState } from "react";
import type { Lesson, ScheduleResponse } from "../../lib/api";
import { calendarDateIsoToUtcDate, UKR_DAY_MONTH_LONG_FMT, UKR_WEEKDAY_LONG_FMT } from "../../lib/date";
import { buildTelegramShareText, formatLessonCount } from "../../lib/format";
import { formatWeekShareText } from "../../lib/schedule";
import { buildCalendar, calendarSubscription, downloadCalendar } from "../../lib/schedule/calendarExport";
import { isChange, lessonKey, resolveScheduleOwnerLabel } from "../../lib/schedule/dayHelpers";
import { filterWeek, weekEntries, type Audience, type WeekFilter } from "../../lib/schedule/planner";
import { scheduleShareUrl } from "../../lib/schedule/shareLink";
import { useTheme } from "../../lib/useTheme";
import { useToast } from "../ToastProvider";
import { AppDialog } from "../ui/AppDialog";
import { CalendarIcon, ChevronRightIcon, ClipboardListIcon, CloseIcon, LinkIcon, SearchIcon } from "../ui/Icons";
import type { ScheduleTool } from "./ScheduleActions";

type WeekContext = Parameters<typeof formatWeekShareText>[0];

interface Props {
  tool: ScheduleTool;
  audience: Audience;
  context: WeekContext;
  day?: ScheduleResponse;
  onSelect: (date: string, lesson: Lesson) => void;
  onClose: () => void;
}

function dayLabel(date: string) {
  const d = calendarDateIsoToUtcDate(date);
  return UKR_WEEKDAY_LONG_FMT.format(d) + ", " + UKR_DAY_MONTH_LONG_FMT.format(d);
}

const filters = [
  ["all", "Усі"],
  ["changes", "Зміни"],
  ["events", "Події"],
] as const;

function WeekFinder({ context, audience, onSelect }: Pick<Props, "context" | "audience" | "onSelect">) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<WeekFilter>("all");
  const entries = useMemo(() => weekEntries(context.week, audience), [context.week, audience]);
  const results = filterWeek(entries, query, filter);

  return (
    <>
      <div className="px-4 sm:px-5 pb-3 border-b border-sys-border">
        <label className="flex h-12 gap-2 items-center border border-sys-border bg-sys-bg focus-within:border-sys-accent rounded-xl px-3">
          <SearchIcon className="size-5 text-sys-text-secondary shrink-0" />
          <input ref={node => {
            // Native showModal() selects the autofocus element after the dialog opens.
            if (node) node.autofocus = matchMedia("(pointer: fine)").matches;
          }} type="search" aria-label="Пошук занять" placeholder="Предмет, викладач, група, аудиторія"
            value={query} onChange={e => setQuery(e.target.value)}
            className="w-full min-w-0 bg-transparent text-base outline-none placeholder:text-sm placeholder:text-sys-text-muted" />
        </label>
        <div className="mt-3 flex gap-1.5 items-center">
          {filters.map(([value, label]) => (
            <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}
              className={`min-h-9 px-3 rounded-lg text-sm font-semibold ${filter === value ? "bg-sys-accentSolid text-sys-onAccent" : "text-sys-text-secondary hover:bg-sys-bg"}`}>
              {label}
            </button>
          ))}
          <span role="status" className="ml-auto text-xs text-sys-text-secondary">{formatLessonCount(results.length)}</span>
        </div>
      </div>
      <div key={filter + query} className="h-[52dvh] max-h-[28rem] min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-5 pb-4">
        {results.length === 0 && (
          <div className="py-10 text-center">
            <p className="font-semibold">Занять не знайдено</p>
            {(query || filter !== "all") &&
              <button type="button" className="mt-2 p-2 text-sm text-sys-accent" onClick={() => { setQuery(""); setFilter("all"); }}>Скинути фільтри</button>}
          </div>
        )}
        {results.map(({ date, lesson, title, secondary, place }, i) => (
          <div key={lessonKey(date, lesson)}>
            {date !== results[i - 1]?.date &&
              <h3 className="pt-4 pb-1 text-xs font-bold text-sys-accent first-letter:uppercase">{dayLabel(date)}</h3>}
            <button type="button" className="flex w-full min-h-16 gap-3 py-3 items-center border-b border-sys-border/60 text-left hover:bg-sys-bg"
              onClick={() => onSelect(date, lesson)}>
              <span className="shrink-0 text-sm font-bold tabular-nums">{lesson.time.split(/[-–—]/)[0]}</span>
              <span className="flex-1 min-w-0 break-words">
                <span className={`block font-semibold text-sm ${lesson.is_cancelled ? "line-through" : ""}`}>{title}</span>
                <span className="block text-xs mt-1 text-sys-text-secondary">
                  {[secondary, place].filter(Boolean).join(" · ")}
                </span>
                {isChange(lesson) && <span className="text-xs font-semibold text-sys-status-warnText">
                  {lesson.moved_to_date ? "Перенесено" : lesson.is_cancelled ? "Скасовано" : "Заміна"}
                </span>}
              </span>
              <ChevronRightIcon className="size-4 shrink-0 text-sys-text-muted" />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

const shareButton = "inline-flex items-center justify-center gap-2 rounded-xl border border-sys-border min-h-12 text-sm font-semibold hover:bg-sys-bg disabled:opacity-50";

function ShareOptions({ context, audience, day, tool, onClose }: Omit<Props, "onSelect">) {
  const { resolvedTheme } = useTheme();
  const { showToast } = useToast();
  const [wholeWeek, setWholeWeek] = useState(tool.type === "share" && !tool.date);
  const [reminder, setReminder] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { week, mode, currentWeekNumber, weekRange, teacherId, subgroup, groups, groupId, teachers } = context;
  const selected = wholeWeek ? undefined : day;
  const groupName = groups.find(g => g.id === groupId)?.name;
  const teacherName = teachers.find(t => t.id === teacherId)?.name;
  const owner = resolveScheduleOwnerLabel(mode, groupName, teacherName, selected?.lessons ?? week[0]?.lessons);
  const shareUrl = scheduleShareUrl(mode, mode === "student" ? groupName : teacherName,
    selected?.date ?? week[0]?.date, wholeWeek);
  const feed = calendarSubscription(mode, mode === "student" ? groupId : teacherId, subgroup);
  const [picture, setPicture] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!picture) return;
    const link = URL.createObjectURL(picture);
    setUrl(link);
    return () => URL.revokeObjectURL(link);
  }, [picture]);
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const options = { subgroup, currentTeacherId: teacherId };
  const calendar = useMemo(() => buildCalendar(selected ? [selected] : week, audience, reminder),
    [selected, week, audience, reminder]);

  async function share(kind: "link" | "image" | "text" | "calendar") {
    setBusy(true);
    setError("");
    try {
      let message = "";
      if (kind === "link") {
        if (!shareUrl) return;
        try {
          await navigator.clipboard.writeText(shareUrl);
          message = "Посилання скопійовано";
        } catch {
          setManualCopy(true);
          return;
        }
      } else if (kind === "calendar") {
        downloadCalendar(calendar.content, "dfkr-" + (selected?.date ?? "week-" + week[0].date));
      } else if (kind === "image") {
        const images = await import("../../lib/shareImage");
        const blob = selected
          ? await images.generateScheduleCardBlob(selected, mode, owner, currentWeekNumber, resolvedTheme, options)
          : await images.generateWeekScheduleCardBlob(week, mode, owner, weekRange, currentWeekNumber, resolvedTheme, options);
        setPicture(new File([blob], "dfkr-" + (selected?.date ?? "week-" + week[0].date) + ".png", {type:"image/png"}));
        return;
      } else {
        const text = selected ? buildTelegramShareText(selected, mode, currentWeekNumber, owner, options) : formatWeekShareText(context);
        try {
          await navigator.clipboard.writeText(text);
          message = "Розклад скопійовано";
        } catch (err) {
          if (!navigator.share) throw err;
          await navigator.share({ text });
        }
      }
      if (message) showToast(message, "success");
      onClose();
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) setError("Не вдалося зберегти розклад. Спробуйте ще раз.");
    } finally {
      setBusy(false);
    }
  }

  if (picture) return <div className="px-4 pb-5 overflow-y-auto space-y-3">
    {url && <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="w-full max-h-[48dvh] object-contain" src={url} alt={"Розклад · " + owner + " · " + (selected ? dayLabel(selected.date) : weekRange)} />
      <div className="grid grid-cols-2 gap-2">
        <a className={shareButton + " col-span-2 bg-sys-accentSolid text-sys-onAccent hover:!bg-sys-accentSolid"} download={picture.name} href={url}>Завантажити PNG</a>
        {navigator.canShare?.({files:[picture]}) && <button type="button" className={shareButton} onClick={async () => {
          try { await navigator.share({files:[picture], title:owner}); }
          catch (e) { if (!(e instanceof Error && e.name === "AbortError")) setError("Завантажте PNG і надішліть файл вручну."); }
        }}>Поділитися</button>}
        {navigator.clipboard && "ClipboardItem" in window && <button type="button" className={shareButton} onClick={async () => {
          try {
            await navigator.clipboard.write([new ClipboardItem({"image/png": picture})]);
            showToast("Зображення скопійовано", "success");
            onClose();
          } catch { setError("Не вдалося скопіювати. Завантажте PNG."); }
        }}>Копіювати PNG</button>}
        <button type="button" className={shareButton} onClick={() => { setPicture(null); setUrl(""); setError(""); }}>Назад</button>
      </div>
    </>}
    {error && <p role="alert" className="text-sm text-sys-status-dangerText">{error}</p>}
  </div>;

  return (
    <div className="px-4 pb-5 sm:px-5 overflow-y-auto">
      {day && week.length > 0 && (
        <div className="grid grid-cols-2 p-1 rounded-xl bg-sys-bg gap-1 mb-3">
          {[false, true].map(isWeek => (
            <button type="button" key={String(isWeek)} aria-pressed={wholeWeek === isWeek} disabled={busy}
              onClick={() => { setWholeWeek(isWeek); setError(""); setManualCopy(false); }}
              className={`h-10 text-sm font-semibold rounded-lg ${wholeWeek === isWeek ? "bg-sys-card shadow-sm text-sys-accent" : "text-sys-text-secondary"}`}>
              {isWeek ? "Весь тиждень" : UKR_DAY_MONTH_LONG_FMT.format(calendarDateIsoToUtcDate(day.date))}
            </button>
          ))}
        </div>
      )}
      <p className="text-sm font-medium mb-3">{owner} · {selected ? dayLabel(selected.date) : weekRange}</p>
      <div className="grid grid-cols-2 gap-2">
        {shareUrl && (manualCopy ? (
          <label className="col-span-2 text-sm">
            Скопіюйте посилання вручну
            <input autoFocus readOnly value={shareUrl} onFocus={e => e.currentTarget.select()}
              onClick={e => e.currentTarget.select()} className="form-control mt-1 w-full px-3 py-2 text-base" />
          </label>
        ) : (
          <button type="button" className={shareButton + " col-span-2 text-sys-accent"} disabled={busy} onClick={() => share("link")}>
            <LinkIcon className="size-4" /> Скопіювати посилання
          </button>
        ))}
        <button type="button" className={shareButton} disabled={busy} onClick={() => share("text")}>
          <ClipboardListIcon /> Текст
        </button>
        <button type="button" className={shareButton} disabled={busy} onClick={() => share("image")}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect width="18" height="18" x="3" y="3" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" />
          </svg>
          Зображення
        </button>
      </div>
      <div className="mt-5 pt-4 border-t border-sys-border">
        <h3 className="flex items-center gap-2 font-bold"><CalendarIcon /> У календар</h3>
        <p className="mt-1 text-xs leading-relaxed text-sys-text-secondary">
          {formatLessonCount(calendar.count)} · Київський час. Після імпорту зміни розкладу потрібно вносити вручну.
        </p>
        {calendar.skipped > 0 && <p className="mt-2 text-xs text-sys-status-warnText">Пропущено через некоректний час — {calendar.skipped}</p>}
        <label className="my-3 flex flex-wrap gap-2 items-center justify-between text-sm">
          Нагадування
          <select value={reminder} onChange={e => setReminder(Number(e.target.value))} disabled={!calendar.count || busy}
            className="rounded-xl border border-sys-border bg-sys-bg py-2 px-3 min-h-11">
            <option value={0}>Без нагадування</option>
            {[5, 10, 15, 30, 60].map(n => <option value={n} key={n}>За {n} хв</option>)}
          </select>
        </label>
        <button type="button" disabled={busy || !calendar.count} onClick={() => share("calendar")}
          className="w-full min-h-12 bg-sys-accentSolid text-sys-onAccent rounded-xl font-bold text-sm disabled:opacity-50">
          Завантажити календар (.ics)
        </button>
      </div>
      {feed && (
        <details className="mt-3 rounded-xl border border-sys-border px-3 text-sm">
          <summary className="cursor-pointer py-3 font-semibold text-sys-accent">Підписатися на оновлення календаря</summary>
          <p className="text-xs leading-relaxed text-sys-text-secondary">
            {owner}{mode === "student" && subgroup ? " · " + subgroup + " підгр." : ""}. Попередній, поточний і наступний навчальні тижні.
            Частоту оновлень визначає календар. Посилання на заняття та завдання не передаються.
          </p>
          <input readOnly value={feed} aria-label="Адреса підписки" onFocus={e => e.target.select()}
            className="mt-3 w-full rounded-lg bg-sys-bg px-2 py-2 text-xs" />
          <div className="my-2 flex flex-wrap gap-2">
            <button type="button" className={shareButton + " px-3"} onClick={async () => {
              try { await navigator.clipboard.writeText(feed); setCopied(true); }
              catch { setError("Виділіть і скопіюйте адресу підписки вручну."); }
            }}>{copied ? "Адресу скопійовано" : "Скопіювати адресу"}</button>
            <a href={feed.replace(/^https?:/, "webcal:")} className={shareButton + " px-3"}>Apple Calendar</a>
            <a href={"https://calendar.google.com/calendar/render?cid=" + encodeURIComponent(feed.replace(/^https?:/, "webcal:"))}
              target="_blank" rel="noopener noreferrer" className={shareButton + " px-3"}>Google Календар</a>
          </div>
          <p className="pb-3 text-xs text-sys-text-secondary">
            У Google Календарі на комп’ютері виберіть «Інші календарі» → «+» → «За URL-адресою» та вставте адресу.
          </p>
        </details>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-sys-status-dangerText">{error}</p>}
    </div>
  );
}

export function ScheduleToolsDialog(props: Props) {
  const finding = props.tool.type === "find";
  return (
    <AppDialog isOpen onClose={props.onClose} variant="sheet" maxHeight="90dvh" labelledBy="schedule-tool-title">
      <div className="flex max-h-[90dvh] flex-col overflow-hidden bg-sys-card rounded-t-2xl sm:rounded-2xl text-sys-text-primary pb-safe">
        <div className="flex items-center justify-between gap-2 p-4 sm:px-5">
          <div>
            <h2 id="schedule-tool-title" className="font-bold text-xl">{finding ? "Знайти пару" : "Поділитися розкладом"}</h2>
            {finding && <p className="text-sm text-sys-text-secondary">{props.context.weekRange}</p>}
          </div>
          <button type="button" aria-label="Закрити" className="size-11 grid place-items-center rounded-xl hover:bg-sys-bg" onClick={props.onClose}>
            <CloseIcon className="size-5" />
          </button>
        </div>
        {finding ? <WeekFinder {...props} /> : <ShareOptions {...props} />}
      </div>
    </AppDialog>
  );
}
