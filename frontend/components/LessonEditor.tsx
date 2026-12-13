"use client";
import { FormEvent, useEffect, useRef, useState, useMemo } from "react";
import { api, DirectoryItem, Lesson, LessonMutation, ScheduleResponse, WeekType } from "../lib/api";
import { ReferenceRecord } from "../lib/api";
import { dayFromDate, initialLessonDraft, occupiedRooms, roomConflict } from "../lib/admin/lessonEditor";
import { SearchableSelect } from "./SearchableSelect";
import { SearchableTextInput } from "./SearchableTextInput";
import { AlertTriangleIcon, CloseIcon } from "./ui/Icons";
type Props = {
  lesson?: Lesson;
  date: string;
  scheduleMode: "student" | "teacher";
  defaultGroupId: number | null;
  defaultTeacherId: number | null;
  groups: ReferenceRecord[];
  initialWeekType?: WeekType;
  availabilityWeek?: ScheduleResponse[] | null;
  onSave: (payload: LessonMutation) => Promise<void>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
  initialDay?: number;
  initialLessonNumber?: number;
};
const LESSON_TIME_LABELS: Record<number, string> = {
  1: "1 пара · 9:00–10:20",
  2: "2 пара · 10:40–12:00",
  3: "3 пара · 12:30–13:50",
  4: "4 пара · 14:00–15:20",
  5: "5 пара · 15:30–16:50",
};
const DAY_OPTIONS: [string, string][] = [
  ["1", "Понеділок"],
  ["2", "Вівторок"],
  ["3", "Середа"],
  ["4", "Четвер"],
  ["5", "П’ятниця"],
];
export function LessonEditor({
  lesson,
  date,
  scheduleMode,
  defaultGroupId,
  defaultTeacherId,
  groups,
  initialWeekType = "both",
  availabilityWeek,
  onSave,
  onDelete,
  onClose,
  initialDay,
  initialLessonNumber,
}: Props) {
  const isOneOff = Boolean(date);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [original] = useState(() => initialLessonDraft(
    lesson, date, scheduleMode, defaultGroupId, defaultTeacherId, initialWeekType, initialDay, initialLessonNumber
  ));
  const [form, setForm] = useState(original);
  const saveLock = useRef(false);
  const [subjects, setSubjects] = useState<DirectoryItem[]>([]);
  const [teacherSubjects, setTeacherSubjects] = useState<Record<number, number[]>>({});
  const [teachers, setTeachers] = useState<ReferenceRecord[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy && !e.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onClose]);
  const [loadingDirectories, setLoadingDirectories] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    Promise.all([api.directory.subjects(), api.directory.teachers(), api.directory.teacherSubjects().catch(() => ({}))])
      .then(([subjectItems, teacherItems, tsMapping]) => {
        if (!active) return;
        setSubjects(subjectItems);
        setTeacherSubjects(tsMapping as Record<number, number[]>);
        setTeachers(teacherItems);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Не вдалося завантажити довідники");
      })
      .finally(() => { if (active) setLoadingDirectories(false); });
    return () => { active = false; };
  }, []);

  const teacherRoom = useMemo(() => {
    if (!teachers) return "";
    const primary = teachers.find(t => t.id === form.teacher_id);
    const secondary = teachers.find(t => t.id === form.second_teacher_id);
    const rooms = [];
    if (primary && primary.room) rooms.push(primary.room);
    if (secondary && secondary.room) rooms.push(secondary.room);
    return rooms.length > 0 ? rooms.join(" / ") : "";
  }, [teachers, form.teacher_id, form.second_teacher_id]);

  const occupiedRoomsMap = useMemo(
    () => occupiedRooms(availabilityWeek, form.day_of_week ?? dayFromDate(date), form.lesson_number, form.week_type, lesson, date),
    [availabilityWeek, form.day_of_week, form.lesson_number, form.week_type, date, lesson]
  );

  const uniqueRooms = useMemo(() => {
    if (!teachers) return [];
    const baseRooms = Array.from(new Set(teachers.map((t) => t.room).filter(Boolean) as string[])).sort();
    return baseRooms.map((r) => {
      const busyBy = roomConflict(occupiedRoomsMap, r);
      return busyBy ? `${r} (зайнято: ${busyBy})` : r;
    });
  }, [teachers, occupiedRoomsMap]);

  const currentRoom = (form.room ? form.room.trim() : "") || (teacherRoom ? teacherRoom.trim() : "");

  const roomConflictInfo = roomConflict(occupiedRoomsMap, currentRoom);

  const sortedSubjects = useMemo(() => {
    if (!form.teacher_id || !teacherSubjects[form.teacher_id]) return subjects;
    const knownSubjectIds = new Set(teacherSubjects[form.teacher_id]);
    const known: DirectoryItem[] = [];
    const others: DirectoryItem[] = [];
    for (const sub of subjects) {
       if (knownSubjectIds.has(sub.id)) {
           known.push(sub);
       } else {
           others.push(sub);
       }
    }
    if (known.length === 0) return subjects;
    return [
       { id: -1, name: "── Часто обирають ──", disabled: true },
       ...known,
       { id: -2, name: "── Інші предмети ──", disabled: true },
       ...others
    ];
  }, [subjects, form.teacher_id, teacherSubjects]);
  const named = (items: { id: number; name: string }[], id?: number | null) =>
    id ? items.find(item => item.id === id)?.name || `№${id}` : "—";
  const weeks = { both: "Щотижня", numerator: "Чисельник", denominator: "Знаменник" };
  const originalRoom = original.room?.trim() || (lesson?.room ? `${lesson.room} (авто)` : "авто");
  const nextRoom = form.room?.trim() || (teacherRoom ? `${teacherRoom} (авто)` : "авто");
  const changes = [
    ["Група", named(groups, original.group_id), named(groups, form.group_id)],
    ["Предмет", named(subjects, original.subject_id), named(subjects, form.subject_id)],
    ["Викладач", named(teachers, original.teacher_id), named(teachers, form.teacher_id)],
    ["2-й викладач", named(teachers, original.second_teacher_id), named(teachers, form.second_teacher_id)],
    ["День", DAY_OPTIONS[(original.day_of_week ?? 1) - 1]?.[1], DAY_OPTIONS[(form.day_of_week ?? 1) - 1]?.[1]],
    ["Пара", original.lesson_number, form.lesson_number],
    ["Тиждень", weeks[original.week_type], weeks[form.week_type]],
    ["Аудиторія", originalRoom, original.room === form.room && original.teacher_id === form.teacher_id &&
      original.second_teacher_id === form.second_teacher_id ? originalRoom : nextRoom],
  ].filter(([, before, after]) => before !== after);

  const canSave = !busy && !loadingDirectories && (!lesson || changes.length > 0);
  function update<K extends keyof LessonMutation>(key: K, value: LessonMutation[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSave || saveLock.current) return;
    if (!form.subject_id) {
      setError("Оберіть предмет зі списку.");
      return;
    }
    if (form.second_teacher_id && form.second_teacher_id === form.teacher_id) {
      setError("Другий викладач має відрізнятися від основного.");
      return;
    }
    
    const payload = { ...form, date, room: form.room?.trim() || null };

    saveLock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!payload.group_id) {
        setError("Оберіть групу.");
        return;
      }
      await onSave(payload);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не вдалося зберегти");
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  }
  const deleteLabel = isOneOff ? lesson?.is_replacement ? "Прибрати заміну" : "Скасувати пару" : "Видалити";
  async function remove() {
    if (!onDelete || !window.confirm(`${deleteLabel} «${lesson?.subject_name ?? ""}»?`)) return;
    setBusy(true);
    setError(null);
    try { await onDelete(); onClose(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Не вдалося видалити заняття."); }
    finally { setBusy(false); }
  }
  return (
    <>
      {/* Subtle Drawer Backdrop so week schedule on the left remains visible */}
      <div
        className="fixed inset-0 z-[120] bg-black/65 lg:bg-black/45 lg:backdrop-blur-xs transition-opacity"
        onClick={() => {
          if (!busy) onClose();
        }}
        aria-hidden="true"
      />

      {/* Slide-over Drawer (420px width on desktop) */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={lesson ? "Редагувати заняття" : "Додати заняття"}
        className="fixed inset-y-0 right-0 z-[130] flex w-full sm:w-[420px] flex-col border-l border-sys-border bg-sys-card shadow-2xl overscroll-contain animate-in slide-in-from-right duration-200"
      >
        {/* Sticky Header */}
        <div className="sticky top-0 z-10 border-b border-sys-border bg-sys-card px-5 py-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-sys-text-primary tracking-tight">
              {lesson ? "Редагування заняття" : "Нове заняття"}
            </h2>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label="Закрити панель"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-sys-text-secondary hover:text-sys-text-primary hover:bg-sys-bg transition-colors"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>

          <p className="mt-1 text-xs font-medium text-sys-text-secondary">
            {isOneOff ? `Лише ${date.split("-").reverse().join(".")}` : "Постійний розклад"}
            {" · "}{named(groups, form.group_id)} · {form.lesson_number} пара
          </p>
        </div>

        {/* Scrollable Form Body */}
        <form id="lesson-editor-form" onSubmit={submit}
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            if (canSave) event.currentTarget.requestSubmit();
          }}
          className="flex-1 overflow-y-auto overflow-x-clip [scrollbar-gutter:stable] overscroll-contain px-5 py-4 space-y-4">
          {scheduleMode === "teacher" && (
            <label className="form-label">
              <span>Група</span>
              <SearchableSelect
                options={groups}
                disabled={Boolean(lesson?.group_id)}
                value={form.group_id || null}
                onChange={(id) => update("group_id", id ?? 0)}
                placeholder="Знайти групу"
              />
            </label>
          )}

          {/* 1. Subject (Full width) */}
          <label className="form-label">
            <span>Предмет</span>
            <SearchableSelect
              options={sortedSubjects}
              value={form.subject_id ?? null}
              onChange={(id) => {
                update("subject_id", id ?? undefined);
                if (id && !form.teacher_id) {
                  const matchingTeachers = Object.entries(teacherSubjects)
                    .filter(([, subjIds]) => subjIds.includes(id))
                    .map(([tId]) => Number(tId));
                  if (matchingTeachers.length === 1) {
                    update("teacher_id", matchingTeachers[0]);
                  }
                }
              }}
              disabled={loadingDirectories}
              placeholder={loadingDirectories ? "Завантаження…" : "Знайти предмет"}
            />
          </label>

          {/* 2. Teachers (2 columns) */}
          <div className="grid grid-cols-2 gap-3">
            <label className="form-label">
              <span>Викладач</span>
              <SearchableSelect
                options={teachers}
                value={form.teacher_id}
                onChange={(id) => update("teacher_id", id)}
                disabled={loadingDirectories}
                placeholder="Викладач"
              />
            </label>
            <label className="form-label">
              <span>2-й викладач</span>
              <SearchableSelect
                options={teachers}
                value={form.second_teacher_id}
                onChange={(id) => update("second_teacher_id", id)}
                disabled={loadingDirectories}
                placeholder="Немає"
              />
            </label>
          </div>

          {/* 3. Day & Pair (2 columns) */}
          <div className="grid grid-cols-2 gap-3">
            <label className="form-label">
              <span>День</span>
              <select
                className="form-control"
                disabled={isOneOff}
                value={form.day_of_week ?? dayFromDate(date)}
                onChange={(e) => update("day_of_week", Number(e.target.value))}
              >
                {DAY_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="form-label">
              <span>Номер пари</span>
              <select
                className="form-control"
                required
                disabled={isOneOff && Boolean(lesson)}
                value={form.lesson_number}
                onChange={(e) => update("lesson_number", Number(e.target.value))}
              >
                {Object.entries(LESSON_TIME_LABELS)
                  .filter(([val]) => Number(val) <= 4 || form.lesson_number === Number(val))
                  .map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
              </select>
            </label>
          </div>

          {/* 4. Week Type (if permanent) */}
          {!isOneOff && (
            <label className="form-label">
              <span>Тип тижня</span>
              <select
                className="form-control"
                value={form.week_type}
                onChange={(e) => update("week_type", e.target.value as WeekType)}
              >
                <option value="both">Щотижня</option>
                <option value="numerator">Чисельник</option>
                <option value="denominator">Знаменник</option>
              </select>
            </label>
          )}

          {/* 5. Room & Conflict */}
          <label className="form-label">
            <span>Аудиторія</span>
            <SearchableTextInput
              options={uniqueRooms}
              value={form.room ?? ""}
              onChange={(val) => update("room", val.replace(/\s*\((?:⚠️\s*)?зайнято:.*?\)\s*$/, ""))}
              placeholder={teacherRoom ? `За замовчуванням: ${teacherRoom}` : "Введіть аудиторію"}
            />
            <p className="mt-1 text-xs text-sys-text-secondary">Якщо порожнє, використовується аудиторія викладача.</p>
            {roomConflictInfo && (
              <p className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-800 dark:text-amber-300">
                <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                <span>У цей час аудиторія зайнята: <strong>{roomConflictInfo}</strong></span>
              </p>
            )}
          </label>

          {changes.length > 0 && (
            <div className="rounded-xl bg-sys-bg p-3 text-xs text-sys-text-secondary">
              <div className="mb-1 flex items-center justify-between gap-2">
                <strong className="text-sys-text-primary">{lesson ? "Зміни" : "Нова пара"}</strong>
                <button type="button" disabled={busy} className="font-semibold underline underline-offset-2"
                  onClick={() => { setForm(original); setError(null); }}>Скинути зміни</button>
              </div>
              {changes.map(([field, before, after]) => (
                <p key={field} className="mt-1 [overflow-wrap:anywhere]">
                  {field} · {lesson && <>{before} → </>}<strong className="text-sys-text-primary">{after}</strong>
                </p>
              ))}
            </div>
          )}

          {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3">{error}</p>}
        </form>

        {/* Sticky Action Footer */}
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t border-sys-border bg-sys-card px-3 py-3.5">
          <div>
            {lesson && onDelete ? (
              <button
                type="button"
                disabled={busy}
                onClick={remove}
                className="h-10 rounded-xl border border-sys-border bg-sys-bg px-3.5 text-xs font-semibold text-sys-text-secondary hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 active:scale-[0.98] transition-colors disabled:opacity-50"
              >
                {deleteLabel}
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="h-10 rounded-xl border border-sys-border bg-sys-bg px-4 text-xs font-semibold text-sys-text-primary hover:border-sys-border-elevated active:scale-[0.98] transition-colors"
            >
              Скасувати
            </button>
            <button
              type="submit"
              form="lesson-editor-form"
              disabled={!canSave}
              aria-keyshortcuts="Control+Enter Meta+Enter"
              title="Зберегти (Ctrl / ⌘ + Enter)"
              className="h-10 rounded-xl bg-sys-accentSolid px-5 text-xs font-bold text-sys-onAccent hover:opacity-90 active:scale-[0.98] transition-opacity disabled:opacity-50 shadow-sm"
            >
              {busy ? "Збереження…" : "Зберегти"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
