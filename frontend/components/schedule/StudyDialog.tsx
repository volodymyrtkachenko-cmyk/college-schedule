"use client";

import { useEffect, useState } from "react";
import { calendarDateIsoToUtcDate, formatKyivDateIso, UKR_DAY_MONTH_LONG_FMT } from "../../lib/date";
import { formatPlural } from "../../lib/format";
import { openTaskDetailModal } from "../../lib/schedule";
import { testAlert, checkPush, disableAlerts, enableAlerts, readAlerts, canNotifyLocally, enableLocalAlerts, type AlertSettings } from "../../lib/schedule/deviceAlerts";
import type { pendingDeadlines, PlanItem } from "../../lib/schedule/study";
import { AppDialog } from "../ui/AppDialog";
import { CloseIcon, CheckIcon } from "../ui/Icons";
import type { HubContext } from "./StudyHub";
import { SemesterLoad } from "./SemesterLoad";
import { LessonVisibility } from "./LessonVisibility";
import { PersonalNotes } from "./PersonalNotes";
import dynamic from "next/dynamic";
const WeekExplorer = dynamic(() => import("./WeekExplorer").then(m => m.WeekExplorer), { ssr: false, loading: () => <p role="status">Завантаження…</p> });

const titles = {
  visibility: "Видимість пар", load: "Навантаження за семестр",
  notes: "Особисті нотатки", plan: "Мій план", rooms: "Вільні аудиторії", compare: "Порівняння розкладів", alerts: "Сповіщення",
};

interface Props extends HubContext {
  panel: keyof typeof titles;
  entries: PlanItem[];
  deadlines: ReturnType<typeof pendingDeadlines>;
  days: string[];
  save: (item: PlanItem, remove?: boolean) => boolean;
  onClose: () => void;
}

const primary = "min-h-11 rounded-xl px-4 text-sm font-bold bg-sys-accentSolid text-sys-onAccent disabled:opacity-50";
const field = "min-h-11 rounded-xl border border-sys-border bg-sys-bg px-3 py-2 text-base min-w-0";
const link = "text-sm font-semibold text-sys-accent min-h-10 px-2";
const dateLabel = (date: string) => UKR_DAY_MONTH_LONG_FMT.format(calendarDateIsoToUtcDate(date));

function Plan({ day, entries, deadlines, save, onClose }: Props) {
  const empty = { id: "", date: day.date, text: "", note: "", done: false };
  const [draft, setDraft] = useState(empty);
  const [all, setAll] = useState(false);
  const [remove, setRemove] = useState("");
  const [error, setError] = useState(false);
  const visible = entries.filter(item => all || item.date === day.date);
  const homework = deadlines.filter(item => all || item.date === day.date);
  const today = formatKyivDateIso();

  function store(item: PlanItem, deleting = false) {
    const ok = save(item, deleting);
    setError(!ok);
    if (ok) setRemove("");
    return ok;
  }

  return (
    <div className="space-y-3">
      <form className="flex flex-col gap-2" onSubmit={event => {
        event.preventDefault();
        if (!draft.text.trim()) return;
        if (store({ ...draft, id: draft.id || crypto.randomUUID(), text: draft.text.trim(), note: draft.note.trim() })) {
          if (draft.date !== day.date) setAll(true);
          setDraft(empty);
        }
      }}>
        <input required maxLength={180} value={draft.text} onChange={e => setDraft({ ...draft, text: e.target.value })}
          className={field} aria-label="Назва завдання" placeholder="Що запланувати?" />
        <textarea maxLength={2000} rows={2} value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })}
          className={field} aria-label="Нотатка" placeholder="Нотатка (за бажанням)" />
        <div className="flex gap-2 flex-wrap">
          <input required type="date" aria-label="Дата завдання" value={draft.date} onChange={e => setDraft({ ...draft, date: e.target.value })}
            className={field + " flex-1"} />
          <button type="submit" disabled={!draft.text.trim()} className={primary}>{draft.id ? "Зберегти" : "Додати"}</button>
          {draft.id && <button type="button" className={link} onClick={() => setDraft(empty)}>Скасувати</button>}
        </div>
      </form>
      <p className="text-xs text-sys-text-secondary">Особисті записи зберігаються в цьому браузері й доступні офлайн.</p>
      {error && <p role="alert">Браузер не дозволив зберегти запис. Перевірте доступ до сховища.</p>}
      <div className="flex gap-2 border-t border-sys-border pt-3">
        {[false, true].map(value => (
          <button type="button" key={String(value)} aria-pressed={all === value} onClick={() => setAll(value)}
            className={link + (all === value ? " bg-sys-accent/10 rounded-lg" : "")}>
            {value ? "Усі дати" : dateLabel(day.date)}
          </button>
        ))}
      </div>
      {!homework.length && !visible.length && <p className="py-4 text-center text-sm text-sys-text-secondary">Завдань поки немає</p>}
      {homework.map(({ task, date }) => (
        <button key={task.url + task.title} type="button" className="w-full text-left rounded-xl p-3 bg-sys-bg"
          onClick={() => { onClose(); openTaskDetailModal({ task }); }}>
          <span className="text-xs text-sys-accent font-bold">Classroom · {dateLabel(date)} · {task.subject}</span>
          <span className="block text-sm font-semibold">{task.title}</span>
        </button>
      ))}
      {visible.map(item => (
        <div key={item.id} className="rounded-xl border border-sys-border px-3 pt-3">
          <div className="flex gap-3">
            <button type="button" role="checkbox" aria-checked={item.done} aria-label={item.text}
              onClick={() => {
                const updated = { ...item, done: !item.done };
                if (store(updated) && draft.id === item.id) setDraft({ ...draft, done: updated.done });
              }}
              className={`size-7 shrink-0 grid place-items-center rounded-lg border border-sys-accent/60 ${item.done ? "bg-sys-accentSolid text-sys-onAccent" : ""}`}>
              {item.done && <CheckIcon />}
            </button>
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <p className={item.done ? "line-through text-sys-text-secondary" : "font-semibold"}>{item.text}</p>
              {item.note && <p className="whitespace-pre-wrap text-sm mt-1 text-sys-text-secondary">{item.note}</p>}
              <p className="mt-1 text-xs text-sys-text-secondary">
                {dateLabel(item.date)} {item.date.slice(0, 4)}{!item.done && item.date < today && " · Прострочено"}
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            {remove === item.id ? (
              <>
                <button className={link} onClick={() => setRemove("")}>Скасувати</button>
                <button className={link} onClick={() => {
                  if (store(item, true) && draft.id === item.id) setDraft(empty);
                }}>Підтвердити видалення</button>
              </>
            ) : (
              <>
                <button className={link} onClick={event => {
                  setDraft(item);
                  event.currentTarget.closest("section")?.querySelector("input")?.focus();
                }}>Змінити</button>
                <button className={link} onClick={() => setRemove(item.id)}>Видалити</button>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function Alerts({ owner, kind, target, days, ready }: Props) {
  const [saved, setSaved] = useState(readAlerts);
  const [subgroup, setSubgroup] = useState(saved?.kind === kind && saved?.target === target ? saved.subgroup : null);
  const [quiet, setQuiet] = useState(Boolean(saved?.quiet));
  const [from, setFrom] = useState(saved?.quiet?.[0] ?? 22 * 60);
  const [until, setUntil] = useState(saved?.quiet?.[1] ?? 7 * 60);
  const [minutes, setMinutes] = useState(saved?.minutes ?? 10);
  const [evening, setEvening] = useState(saved?.evening ?? false);
  const [changes, setChanges] = useState(saved?.changes ?? true);
  const [due, setDue] = useState(saved?.due ?? false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [service, setService] = useState<Awaited<ReturnType<typeof checkPush>>>();
  useEffect(() => {
    checkPush().then(setService).catch(() => setService(null));
  }, []);
  const local = service === null && canNotifyLocally() && (!saved || saved.local);
  const hhmm = (n: number) => [Math.floor(n / 60), n % 60].map(v => String(v).padStart(2, "0")).join(":");
  function parseTime(text: string) {
    const [hours, minutes] = text.split(":").map(Number);
    return hours * 60 + minutes;
  }
  const invalidQuiet = quiet && (!Number.isFinite(from + until) || from === until);
  async function apply(disable: boolean) {
    setBusy(true);
    setStatus("");
    try {
      if (disable) {
        await disableAlerts();
        setSaved(null);
        setStatus("Сповіщення вимкнено");
      } else if (service || local) {
        const settings: AlertSettings = {
          kind, target, owner, minutes, changes, evening: !!service && evening, due, local: !service,
          subgroup: kind === "group" ? subgroup ?? null : null, quiet: quiet ? [from, until] : null,
        };
        if (service) await enableAlerts(service, settings, days);
        else await enableLocalAlerts(settings);
        setSaved(settings);
        setStatus("Налаштування збережено");
      }
    } catch {
      setStatus("Не вдалося змінити підписку. Перевірте інтернет і дозвіл на сповіщення.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 text-sm">
      {saved && <p className="font-medium text-sys-accent">Поточна підписка · {saved.owner}</p>}
      <p>Налаштування для {owner}. На цьому пристрої можна вибрати один розклад.</p>
      <label className="flex items-center justify-between gap-2">До початку пари
        <select className={field} value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
          <option value={0}>Вимкнено</option>
          {[5, 10, 15, 30].map(n => <option key={n} value={n}>За {n} хв</option>)}
        </select>
      </label>
      {kind === "group" && (
        <label className="flex items-center justify-between gap-2">Підгрупа
          <select className={field} value={subgroup ?? 0} onChange={e => setSubgroup(e.target.value === "1" ? 1 : e.target.value === "2" ? 2 : null)}>
            <option value={0}>Обидві</option><option value={1}>Перша</option><option value={2}>Друга</option>
          </select>
        </label>
      )}
      <label className="flex gap-3 items-center">
        <input className="size-5" type="checkbox" checked={quiet} onChange={e => setQuiet(e.target.checked)} />
        Тихі години за Києвом
      </label>
      {quiet && (
        <div className="grid grid-cols-2 gap-2">
          <label>Від<input type="time" className={field + " block w-full mt-1"} value={Number.isFinite(from) ? hhmm(from) : ""}
            onChange={e => setFrom(parseTime(e.target.value))} /></label>
          <label>До<input type="time" className={field + " block w-full mt-1"} value={Number.isFinite(until) ? hhmm(until) : ""}
            onChange={e => setUntil(parseTime(e.target.value))} /></label>
          {invalidQuiet && <p className="col-span-2 text-sys-status-dangerText">Укажіть різний час початку й завершення.</p>}
        </div>
      )}
      <label className="flex gap-3 items-center"><input className="size-5" type="checkbox" checked={changes} onChange={e => setChanges(e.target.checked)} />{local ? "Зміни відкритого тижня" : "Зміни на найближчі 7 днів"}</label>
      <label className="flex gap-3 items-center"><input className="size-5" type="checkbox" checked={due} onChange={e => setDue(e.target.checked)} />Завдання на день о 09:00 за Києвом</label>
      {service && <label className="flex gap-3 items-center">
        <input className="size-5 shrink-0" type="checkbox" checked={evening} onChange={e => setEvening(e.target.checked)} />
        Розклад на завтра о 20:00 за Києвом, якщо є пари
      </label>}
      {service && evening && quiet && (from < until ? from <= 1200 && until > 1200 : from <= 1200 || until > 1200) &&
        <p className="text-xs text-sys-text-secondary">О 20:00 діють тихі години. Зведення надійде після них, якщо вони завершаться до півночі.</p>}
      {due && !local && <p className="text-xs text-sys-text-secondary">Під час відкриття цього розкладу на сервер передаються лише дати незавершених завдань з плану та Classroom. Зараз {formatPlural(days.length, "дата", "дати", "дат")}.</p>}
      {local && (
        <p className="rounded-xl bg-sys-bg p-3">Фонові сповіщення зараз недоступні. Нагадування працюватимуть, поки цей розклад відкритий у браузері. Для закритої вкладки скористайтеся календарем.</p>
      )}
      {service === null && !local && (
        <p className="rounded-xl bg-sys-bg p-3">Push зараз недоступні. Потрібні налаштований сервер і браузер із підтримкою Web Push. На iPhone відкрийте застосунок із початкового екрана. Нагадування також є в меню «Поділитися» через календар.</p>
      )}
      {service === undefined && <p>Перевіряємо підтримку сповіщень…</p>}
      {(service || local) && <button type="button" className={primary} disabled={busy || invalidQuiet || (!changes && !minutes && !due && !(service && evening)) || (due && !ready)} onClick={() => apply(false)}>
        {saved?.local && service ? "Увімкнути фонові сповіщення" : saved ? "Зберегти для " + owner : local ? "Увімкнути у вкладці" : "Увімкнути сповіщення"}
      </button>}
      {service && saved && !saved.local && <button type="button" className={link} disabled={busy}
        onClick={async () => {
          setBusy(true);
          setStatus("");
          try {
            await testAlert();
            setStatus("Сервіс доставки прийняв тест. Перевірте сповіщення на цьому пристрої.");
          } catch { setStatus("Не вдалося надіслати тест. Перевірте дозволи й активну підписку."); }
          finally { setBusy(false); }
        }}>Надіслати тест собі</button>}
      {saved && <button type="button" className={link} disabled={busy} onClick={() => apply(true)}>Вимкнути</button>}
      <p role="status">{status}</p>
    </div>
  );
}

export default function StudyDialog(props: Props) {
  return (
    <AppDialog isOpen onClose={props.onClose} variant="sheet" maxWidth="38rem" maxHeight="91dvh" labelledBy="study-heading">
      <div className="flex flex-col max-h-[91dvh] bg-sys-card text-sys-text-primary rounded-t-2xl sm:rounded-2xl pb-safe">
        <div className="flex justify-between items-center px-4 sm:px-6 py-3 border-b border-sys-border">
          <h2 id="study-heading" className="text-xl font-bold tracking-tight">{titles[props.panel]}</h2>
          <button type="button" onClick={props.onClose} aria-label="Закрити" className="grid size-11 place-items-center hover:bg-sys-bg rounded-xl"><CloseIcon className="size-5" /></button>
        </div>
        <section className="overflow-y-auto overscroll-contain p-4 sm:p-6">
          {props.panel === "visibility" ? <LessonVisibility {...props} /> : props.panel === "load" ? <SemesterLoad {...props} /> :
            props.panel === "notes" ? <PersonalNotes {...props} /> : props.panel === "plan" ? <Plan {...props} /> : props.panel === "alerts" ? <Alerts {...props} /> :
            <WeekExplorer {...props} rooms={props.panel === "rooms"} />}
        </section>
      </div>
    </AppDialog>
  );
}
