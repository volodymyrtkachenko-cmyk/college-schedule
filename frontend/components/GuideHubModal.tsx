"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { guideFor, type GuideRole } from "../lib/guide";
import { useClassroomSubmissions } from "../lib/useClassroomSubmissions";
import { useTeacherAccess } from "../lib/useTeacherAccess";
import { useUserSettings } from "../lib/useUserSettings";
import { AppDialog } from "./ui/AppDialog";
import {
  BarChartIcon, BellIcon, BookOpenIcon, BuildingIcon, CalendarIcon, CheckIcon,
  ChevronDownIcon, ChevronRightIcon, ClipboardListIcon, ClockIcon, CloseIcon, GraduationCapIcon,
  HistoryIcon, LinkIcon, SearchIcon, ShareUploadIcon, SlidersIcon, UsersIcon, WifiOffIcon,
} from "./ui/Icons";


export interface GuideHubModalProps {
  isOpen?: boolean;
  onClose: () => void;
  initialRole?: "student" | "teacher";
  mode?: "student" | "teacher";
  groupId?: number | null;
  teacherId?: number | null;
  /** Назва обраної групи (з довідника) — лише для бейджа в шапці */
  groupName?: string | null;
  /** ПІБ обраного викладача (з довідника) — лише для бейджа в шапці */
  teacherName?: string | null;
  /** Реальні лічильники з useTaskGroups (залишено для зворотної сумісності пропсів) */
  taskCounts?: { pending: number; overdue: number; done: number } | null;
}


const GuideDemoStage = dynamic(() => import("./GuideDemoStage").then(m => m.GuideDemoStage), {
  ssr: false,
  loading: () => <div className="h-[236px] rounded-2xl bg-sys-bg" />,
});

const demos = new Set(["subject", "subgroup", "zoom", "teacher", "week", "group", "stats", "changes", "share"]);
const icons: Record<string, typeof SearchIcon> = {
  search: SearchIcon, week: CalendarIcon, favorites: UsersIcon, visibility: SlidersIcon, history: HistoryIcon,
  load: BarChartIcon, rooms: BuildingIcon, compare: UsersIcon, plan: ClipboardListIcon,
  alerts: BellIcon, share: ShareUploadIcon, calendar: CalendarIcon, offline: WifiOffIcon,
  subject: BookOpenIcon, subgroup: UsersIcon, zoom: LinkIcon, teacher: GraduationCapIcon,
  group: UsersIcon, stats: BarChartIcon, changes: ClockIcon,
};

function Example({ topic, isOpen }: { topic: string; isOpen: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const example = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (expanded) example.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);

  return (
    <div ref={example}>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
        className="flex min-h-11 items-center gap-2 font-semibold text-sys-accent">
        <ChevronDownIcon className={expanded ? "size-4 rotate-180" : "size-4"} />
        {expanded ? "Сховати приклад" : "Показати приклад"}
      </button>
      {expanded && (
        <div aria-hidden="true" className="pointer-events-none select-none">
          <GuideDemoStage topic={topic} isOpen={isOpen} />
        </div>
      )}
    </div>
  );
}

export function GuideHubModal({
  isOpen = true,
  onClose,
  initialRole,
  mode,
  groupName = null,
  teacherName = null,
}: GuideHubModalProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { isLinked, linkedEmail } = useClassroomSubmissions();
  const { isTeacherUnlocked } = useTeacherAccess();
  const { settings, updateSetting } = useUserSettings();

  const [role, setRole] = useState<GuideRole>(initialRole ?? mode ?? "student");
  const [query, setQuery] = useState("");
  const [direction, setDirection] = useState<"next" | "prev">("next");
  const [selected, setSelected] = useState<string | null>(null);
  const sections = useMemo(() => guideFor(role, query), [role, query]);
  const topics = sections.flatMap(section => section.topics);
  const index = topics.findIndex(item => item.id === selected);
  const topic = topics[index];
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const restore = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let next = initialRole ?? mode;
    if (!next) {
      try {
        next = localStorage.getItem("schedule:mode") === "teacher" ? "teacher" : "student";
      } catch { /* Use the student guide if preferences are unavailable. */ }
    }
    setRole(next ?? "student");
    setQuery("");
    setSelected(null);
    restore.current = null;
  }, [isOpen, initialRole, mode]);

  useEffect(() => {
    if (!isOpen) return;
    if (selected) {
      heading.current?.focus({ preventScroll: true });
    } else if (restore.current) {
      const row = document.getElementById("guide-row-" + restore.current);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
      restore.current = null;
    } else if (list.current) {
      list.current.scrollTop = 0;
    }
  }, [isOpen, selected, role, query]);

  function navigate(next: number) {
    if (!topics[next] || next === index) return;
    setDirection(next > index ? "next" : "prev");
    setSelected(topics[next].id);
  }

  function showIndex() {
    restore.current = selected;
    setSelected(null);
  }

  return (
    <AppDialog isOpen={isOpen} onClose={onClose} variant="sheet" maxWidth="500px" labelledBy="guide-title">
      <div className="flex h-[min(42rem,90dvh)] flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-sys-border bg-sys-card text-sys-text-primary pb-safe"
        onKeyDown={e => {
          if (!topic || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: topics.length - 1 };
          if (!Object.hasOwn(target, e.key)) return;
          e.preventDefault();
          navigate(target[e.key as keyof typeof target]);
        }}>
        <div className="shrink-0 px-4 pt-2 pb-3 border-b border-sys-border">
          <div className="mx-auto h-1 w-9 rounded-full bg-sys-border sm:hidden" aria-hidden="true" />
          <div className="flex items-center justify-between gap-2 min-h-12">
            <h2 id="guide-title" className="text-lg font-bold">Гід та довідник</h2>
            <button type="button" onClick={onClose} aria-label="Закрити"
              className="grid size-11 -mr-2 place-items-center rounded-xl text-sys-text-secondary hover:bg-sys-bg">
              <CloseIcon className="size-5" />
            </button>
          </div>
          {topic ? (
            <div className="flex items-center justify-between gap-2">
              <button type="button" onClick={showIndex} className="min-h-10 font-semibold text-sm text-sys-accent">
                ← {query.trim() ? "До результатів" : "До змісту"}
              </button>
              <span className="text-sm text-sys-text-secondary tabular-nums">{index + 1} / {topics.length}</span>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-sys-bg p-1" role="group" aria-label="Для кого цей гід">
                {(["student", "teacher"] as const).map(value => (
                  <button type="button" key={value} aria-pressed={role === value} onClick={() => setRole(value)}
                    className="min-h-10 rounded-lg text-sm font-semibold text-sys-text-secondary aria-pressed:bg-sys-card aria-pressed:text-sys-accent transition-colors">
                    {value === "student" ? "Студент" : "Викладач"}
                  </button>
                ))}
              </div>
              <label className="flex min-h-11 items-center gap-2 rounded-xl border border-sys-border px-3 focus-within:border-sys-accent">
                <SearchIcon className="size-4 shrink-0 text-sys-text-secondary" />
                <input aria-label="Пошук у гіді" ref={search} value={query} type="search" maxLength={80}
                  placeholder="Пошук у гіді" onChange={e => setQuery(e.target.value)}
                  className="min-w-0 w-full bg-transparent text-base placeholder:text-sys-text-muted outline-none" />
              </label>
            </div>
          )}
        </div>
        {!topic ? (
          <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
            <p className="sr-only" role="status">Знайдено тем — {topics.length}</p>
            {sections.map(section => (
              <section key={section.title}>
                <h3 className="pt-5 pb-1 text-xs font-semibold tracking-wide uppercase text-sys-text-secondary">{section.title}</h3>
                {section.topics.map(item => {
                  const Icon = icons[item.id] ?? BookOpenIcon;
                  return (
                    <button type="button" key={item.id} id={"guide-row-" + item.id} onClick={() => navigate(topics.indexOf(item))}
                      className="flex items-center w-full min-h-12 gap-3 py-2.5 text-left text-sm font-medium border-b border-sys-border last:border-0 hover:text-sys-accent">
                      <Icon className="size-[18px] text-sys-accent shrink-0" />
                      {item.title}
                      <ChevronRightIcon className="ml-auto size-4 text-sys-text-muted shrink-0" />
                    </button>
                  );
                })}
              </section>
            ))}
            {!topics.length && (
              <div className="py-8 text-center text-sm">
                <p className="font-semibold">Такої теми немає</p>
                <p className="mt-2 text-sys-text-secondary">Спробуйте «пари», «календар» або іншу роль.</p>
                <button type="button" className="min-h-11 text-sys-accent font-semibold"
                  onClick={() => { setQuery(""); search.current?.focus(); }}>Очистити пошук</button>
              </div>
            )}
          </div>
        ) : (
          <>
            <article key={topic.id} data-slide-dir={direction} className="guide-step-slide flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4 text-sm leading-relaxed">
              <div>
                <h3 ref={heading} tabIndex={-1} className="text-lg font-bold leading-snug outline-none">{topic.title}</h3>
                <p className="mt-1.5 font-semibold text-sys-accent">{topic.path}</p>
              </div>
              <ol className="space-y-3">
                {topic.steps.map((text, i) => (
                  <li key={text} className="flex gap-2.5">
                    <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-sys-bg text-xs text-sys-accent font-bold">{i + 1}</span>
                    <span>{text}</span>
                  </li>
                ))}
              </ol>
              {topic.tip && <p className="rounded-xl bg-sys-bg px-3 py-2.5 text-sys-text-secondary">{topic.tip}</p>}
              {topic.id === "load" && (role === "student" ? groupName : teacherName) && (
                <p className="text-sys-text-secondary">Вибраний розклад · {role === "student" ? groupName : teacherName}</p>
              )}
              {topic.id === "subject" && (
                <div className="w-full flex items-center justify-between gap-2 rounded-xl border border-sys-border bg-sys-bg px-3 py-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-sys-text-secondary truncate">
                    {isLinked ? (
                      <>
                        <CheckIcon className="h-3.5 w-3.5 text-sys-status-okText shrink-0" />
                        <span className="truncate">Завдання й оцінки ({linkedEmail})</span>
                      </>
                    ) : (
                      <span>Прив&apos;яжіть @kre.dp.ua для завдань і оцінок</span>
                    )}
                  </span>
                  {!isLinked && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        setTimeout(() => window.dispatchEvent(new CustomEvent("trigger-classroom-sync")), 120);
                      }}
                      className="shrink-0 rounded-lg bg-sys-accentSolid px-3 py-1.5 text-[11px] font-bold text-sys-onAccent hover:opacity-95 active:scale-95 transition-opacity cursor-pointer"
                    >
                      Прив&apos;язати →
                    </button>
                  )}
                </div>
              )}

              {topic.id === "subgroup" && (
                <div className="w-full flex flex-wrap gap-2 items-center justify-between rounded-xl border border-sys-border bg-sys-bg px-3 py-2 text-xs">
                  <span className="font-semibold text-sys-text-secondary">Ваша підгрупа</span>
                  <div className="inline-flex gap-1">
                    {(["all", 1, 2] as const).map((sub) => (
                      <button
                        key={String(sub)}
                        type="button"
                        aria-pressed={settings.defaultSubgroup === sub}
                        onClick={() => updateSetting("defaultSubgroup", sub)}
                        className={`rounded-lg px-2.5 min-h-10 text-xs font-bold transition-colors cursor-pointer ${
                          settings.defaultSubgroup === sub
                            ? "bg-sys-accentSolid text-sys-onAccent"
                            : "bg-sys-card text-sys-text-secondary border border-sys-border hover:text-sys-text-primary"
                        }`}
                      >
                        {sub === "all" ? "Обидві" : `${sub} підгр.`}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {topic.id === "zoom" && (
                <div className="w-full flex items-center justify-between gap-2 rounded-xl border border-sys-border bg-sys-bg px-3 py-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-sys-text-secondary truncate">
                    {isLinked ? (
                      <>
                        <CheckIcon className="h-3.5 w-3.5 text-sys-status-okText shrink-0" />
                        <span className="truncate">Під’єднано {linkedEmail}</span>
                      </>
                    ) : (
                      <span>Потрібна пошта @kre.dp.ua для доступу до посилань</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      setTimeout(() => window.dispatchEvent(new CustomEvent("trigger-classroom-sync")), 120);
                    }}
                    className="shrink-0 rounded-lg bg-sys-accentSolid px-3 py-1.5 text-[11px] font-bold text-sys-onAccent hover:opacity-95 active:scale-95 transition-opacity cursor-pointer"
                  >
                    {isLinked ? "Оновити" : "Прив'язати →"}
                  </button>
                </div>
              )}

              {topic.id === "group" && isTeacherUnlocked && (
                <div className="w-full inline-flex items-center gap-1.5 rounded-xl border border-sys-border bg-sys-bg px-3 py-2 text-xs font-semibold text-sys-status-okText">
                  <CheckIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>Посилання Meet/Zoom на цьому пристрої відкрито</span>
                </div>
              )}

              {topic.id === "group" && !isTeacherUnlocked && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    if (pathname?.startsWith("/settings")) {
                      router.replace("/settings?mode=teacher");
                    } else {
                      router.push("/settings?mode=teacher");
                    }
                  }}
                  className="w-full rounded-xl bg-sys-accentSolid py-2 text-xs font-bold text-sys-onAccent hover:opacity-95 active:scale-[0.99] transition-opacity cursor-pointer"
                >
                  Ввести PIN-код викладача для посилань →
                </button>
              )}

              {topic.id === "stats" && (
                <div className="w-full flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      router.push("/statistics?mode=teacher");
                    }}
                    className="flex-1 rounded-xl bg-sys-accentSolid py-2 px-3 text-xs font-bold text-sys-onAccent hover:opacity-95 active:scale-[0.99] transition-opacity cursor-pointer"
                  >
                    Статистика →
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      router.push("/educational-process");
                    }}
                    className="flex-1 rounded-xl border border-sys-border bg-sys-bg py-2 px-3 text-xs font-semibold text-sys-text-secondary hover:text-sys-text-primary active:scale-[0.99] transition-colors cursor-pointer"
                  >
                    Графік процесу →
                  </button>
                </div>
              )}

              {demos.has(topic.id) && <Example topic={topic.id} isOpen={isOpen} />}
            </article>
            <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3 border-t border-sys-border">
              <button type="button" onClick={() => index === 0 ? showIndex() : navigate(index - 1)}
                className="rounded-xl border border-sys-border min-h-11 px-4 text-sm font-semibold">
                ← Назад
              </button>
              <button type="button" onClick={() => index + 1 < topics.length ? navigate(index + 1) : onClose()}
                className="rounded-xl bg-sys-accentSolid text-sys-onAccent min-h-11 px-5 text-sm font-bold">
                {index + 1 < topics.length ? "Далі →" : "Зрозуміло"}
              </button>
            </div>
          </>
        )}
      </div>
    </AppDialog>
  );
}
