"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReferenceRecord } from "../../lib/api";
import { getGroupCourse } from "../../lib/groupInfo";
import { filterAndRankEntities, getGroupSearchBadge } from "../../lib/quickJump";
import { favoritesKey, isFavorite, parseFavorites, toggleFavorite } from "../../lib/schedule/favorites";
import { readStoredItem } from "../../lib/browserStorage";
import { useToast } from "../ToastProvider";
import { RecentSelectionsChips } from "../RecentSelectionsChips";
import { AppDialog } from "../ui/AppDialog";
import { CheckIcon, CloseIcon } from "../ui/Icons";

interface ContextSelectionModalProps {
  isOpen: boolean;
  mode: "student" | "teacher";
  isDesktop: boolean;
  groups: ReferenceRecord[];
  teachers: ReferenceRecord[];
  groupId: number | null;
  teacherId: number | null;
  recentGroupIds: number[];
  recentTeacherIds: number[];
  onClose: () => void;
  onFavorite: (target: { mode: "student" | "teacher"; id: number; label: string }) => void;
  onSelect: (tab: "student" | "teacher", id: number) => void;
}

export function ContextSelectionModal({
  isOpen,
  mode,
  isDesktop,
  groups,
  teachers,
  groupId,
  teacherId,
  recentGroupIds,
  recentTeacherIds,
  onClose,
  onSelect,
  onFavorite,
}: ContextSelectionModalProps) {
  const [modalTab, setModalTab] = useState<"student" | "teacher">(mode);
  const [tabSlideDir, setTabSlideDir] = useState<"next" | "prev" | null>(null);
  const [modalSearch, setModalSearch] = useState("");
  const [modalCourseFilter, setModalCourseFilter] = useState<number | null>(null);
  const [modalHighlightedIndex, setModalHighlightedIndex] = useState(0);
  const { showToast } = useToast();
  const [favorites, setFavorites] = useState(() => parseFavorites(readStoredItem(favoritesKey)));
  const shortcuts = useMemo(() => favorites.flatMap(item => {
    const directory = item.mode === "student" ? groups : teachers;
    const match = directory.find(option => option.id === item.id);
    return match ? [{ ...item, label: match.name }] : [];
  }), [favorites, groups, teachers]);

  useEffect(() => {
    if (!isOpen) return;
    const sync = () => setFavorites(parseFavorites(readStoredItem(favoritesKey)));
    sync();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [isOpen]);

  function star(id: number) {
    const next = toggleFavorite(favorites, modalTab, id);
    try {
      window.localStorage.setItem(favoritesKey, JSON.stringify(next));
      setFavorites(next);
    } catch {
      showToast("Браузер не дозволив зберегти обране.", "info");
    }
  }

  const searchInputRef = useRef<HTMLInputElement>(null);
  const courseFilterInnerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const innerEl = courseFilterInnerRef.current;
    if (!innerEl) return;
    if (modalTab !== "student") {
      innerEl.setAttribute("inert", "");
    } else {
      innerEl.removeAttribute("inert");
    }
  }, [modalTab, isOpen]);

  useEffect(() => {
    if (isOpen) {
      setModalTab(mode);
      setTabSlideDir(null);
      setModalSearch("");
      setModalCourseFilter(null);
      setModalHighlightedIndex(0);
      if (isDesktop) {
        const id = window.requestAnimationFrame(() => searchInputRef.current?.focus());
        return () => window.cancelAnimationFrame(id);
      }
    }
  }, [isOpen, mode, isDesktop]);

  const handleTabSwitch = (nextTab: "student" | "teacher") => {
    if (nextTab !== modalTab) {
      setTabSlideDir(nextTab === "teacher" ? "next" : "prev");
      setModalTab(nextTab);
    }
    setModalSearch("");
    setModalCourseFilter(null);
  };

  const filteredModalOptions = useMemo(() => {
    const baseList =
      modalTab === "student"
        ? modalCourseFilter === null
          ? groups
          : groups.filter((g) => (g.course ?? getGroupCourse(g.name)) === modalCourseFilter)
        : teachers;
    return filterAndRankEntities(baseList, modalSearch, modalTab);
  }, [modalTab, groups, teachers, modalSearch, modalCourseFilter]);

  useEffect(() => {
    setModalHighlightedIndex(0);
  }, [modalSearch, modalTab, modalCourseFilter]);

  useEffect(() => {
    if (!isOpen || typeof document === "undefined") return;
    const item = filteredModalOptions[modalHighlightedIndex];
    if (!item) return;
    const el = document.getElementById(`context-modal-opt-${modalTab}-${item.id}`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [modalHighlightedIndex, isOpen, filteredModalOptions, modalTab]);

  const handleSelectOption = (tab: "student" | "teacher", id: number) => {
    onSelect(tab, id);
    onClose();
  };

  return (
    <AppDialog
      isOpen={isOpen}
      onClose={onClose}
      variant="sheet"
      maxWidth="448px"
      labelledBy="context-modal-title"
    >
      <div className="w-full rounded-t-2xl sm:rounded-2xl border border-sys-border bg-sys-card px-4 pt-2.5 pb-3 sm:p-5 pb-safe shadow-2xl h-[min(82dvh,540px)] flex flex-col overflow-hidden">
            <div className="mx-auto mb-2.5 h-1 w-9 rounded-full bg-sys-border/80 sm:hidden shrink-0" aria-hidden="true" />
            <h2 id="context-modal-title" className="sr-only">
              Оберіть групу або викладача
            </h2>
            {/* Header with tabs */}
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-sys-border/60 shrink-0">
              <div
                role="tablist"
                aria-label="Режим пошуку"
                style={{ "--seg-cols": 2, "--seg-index": modalTab === "teacher" ? 1 : 0 } as React.CSSProperties}
                className="ui-seg-xl ui-seg-pad-4 relative grid grid-cols-2 items-stretch rounded-xl border border-sys-border bg-sys-bg flex-1 isolate select-none"
              >
                <div
                  aria-hidden="true"
                  className="ui-seg-slider pointer-events-none z-0 bg-sys-accentSolid shadow-xs transform-gpu transition-transform duration-page [transition-timing-function:var(--ease-desktop-panel)]"
                />
                <button
                  type="button"
                  role="tab"
                  aria-selected={modalTab === "student"}
                  onClick={() => handleTabSwitch("student")}
                  className={`ui-seg-pill relative z-10 flex min-h-9 items-center justify-center px-2 text-xs font-semibold transition-colors duration-fast ease-smooth cursor-pointer active:scale-[0.98] ${
                    modalTab === "student" ? "text-sys-onAccent font-bold" : "text-sys-text-secondary hover:text-sys-text-primary"
                  }`}
                >
                  <span className="relative z-10 truncate">Групи ({groups.length})</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={modalTab === "teacher"}
                  onClick={() => handleTabSwitch("teacher")}
                  className={`ui-seg-pill relative z-10 flex min-h-9 items-center justify-center px-2 text-xs font-semibold transition-colors duration-fast ease-smooth cursor-pointer active:scale-[0.98] ${
                    modalTab === "teacher" ? "text-sys-onAccent font-bold" : "text-sys-text-secondary hover:text-sys-text-primary"
                  }`}
                >
                  <span className="relative z-10 truncate">Викладачі ({teachers.length})</span>
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Закрити"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sys-border text-sys-text-secondary hover:text-sys-text-primary hover:bg-sys-bg transition-colors"
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </div>

            {/* Search Input */}
            <search className="mt-3 relative block shrink-0">
              <input
                ref={searchInputRef}
                type="search"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-label={modalTab === "student" ? "Пошук групи" : "Пошук викладача"}
                value={modalSearch}
                onChange={(e) => setModalSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setModalHighlightedIndex((i) =>
                      filteredModalOptions.length > 0 ? Math.min(i + 1, filteredModalOptions.length - 1) : 0
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setModalHighlightedIndex((i) => Math.max(i - 1, 0));
                  } else if (e.key === "Enter" && filteredModalOptions.length > 0) {
                    e.preventDefault();
                    const chosen = filteredModalOptions[modalHighlightedIndex] ?? filteredModalOptions[0];
                    if (chosen) handleSelectOption(modalTab, chosen.id);
                  }
                }}
                placeholder={modalTab === "student" ? "Пошук групи, шифру (КІ-24) або курсу..." : "Пошук викладача..."}
                className="w-full h-10 rounded-xl border border-sys-border bg-sys-bg pl-3.5 pr-10 text-sm text-sys-text-primary placeholder:text-sys-text-muted focus:border-sys-accent focus:ring-2 focus:ring-sys-accent focus:outline-none"
              />
              {modalSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setModalSearch("");
                    if (isDesktop) searchInputRef.current?.focus();
                  }}
                  aria-label="Очистити пошук"
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-lg text-sys-text-muted hover:text-sys-text-primary transition-colors"
                >
                  <CloseIcon className="h-4 w-4" />
                </button>
              )}
            </search>

            {/* Course filter chips for groups */}
            <div
              data-open={modalTab === "student" ? "true" : undefined}
              aria-hidden={modalTab !== "student"}
              className="grid-accordion shrink-0"
            >
              <div className="grid-accordion-inner">
                <div
                  ref={courseFilterInnerRef}
                  className="pt-2.5 flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar"
                  role="group"
                  aria-label="Фільтр за курсом"
                >
                  {([null, 1, 2, 3, 4] as const).map((course) => {
                    const active = modalCourseFilter === course;
                    return (
                      <button
                        key={course ?? "all"}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setModalCourseFilter(course)}
                        className={`shrink-0 rounded-xl px-2.5 py-1 text-xs font-semibold border transition-colors ${
                          active
                            ? "bg-sys-accentSolid text-sys-onAccent border-sys-accentSolid shadow-xs"
                            : "bg-sys-bg border-sys-border text-sys-text-secondary hover:text-sys-text-primary hover:border-sys-accent/40"
                        }`}
                      >
                        {course === null ? "Всі" : `${course} курс`}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {!modalSearch.trim() && shortcuts.length > 0 && (
              <div role="group" aria-label="Обране" className="mt-2 flex shrink-0 items-center gap-1.5 overflow-x-auto pb-1">
                <span className="text-xs text-sys-text-secondary">Обране</span>
                {shortcuts.map(item => (
                  <button key={item.mode + item.id} type="button"
                    aria-label={`Відкрити обране · ${item.label}`}
                    onClick={() => { onFavorite(item); onClose(); }}
                    className="min-h-10 max-w-[80%] shrink-0 truncate rounded-xl bg-sys-accent/10 px-3 text-xs font-semibold text-sys-accent hover:bg-sys-accent/15">
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            {!modalSearch.trim() && !shortcuts.length && (
              <div className="shrink-0">
                <RecentSelectionsChips
                  mode={modalTab}
                  currentId={modalTab === "student" ? groupId : teacherId}
                  recentIds={modalTab === "student" ? recentGroupIds : recentTeacherIds}
                  options={modalTab === "student" ? groups : teachers}
                  onSelect={(id) => handleSelectOption(modalTab, id)}
                />
              </div>
            )}

            {/* List of items */}
            <div className="relative mt-2.5 flex-1 min-h-0 flex flex-col">
              <div
                role="group" aria-label="Результати пошуку"
                className="relative flex-1 min-h-0 overflow-y-auto overflow-x-clip [scrollbar-gutter:stable] overscroll-contain custom-scrollbar pr-1.5 pb-6"
              >
                {(() => {
                  const listItems = (
                    <>
                      {filteredModalOptions.map((opt, idx) => {
                        const isSelected = modalTab === "student" ? opt.id === groupId : opt.id === teacherId;
                        const isHighlighted = idx === modalHighlightedIndex;
                        const groupBadge = modalTab === "student" ? getGroupSearchBadge(opt) : null;
                        const starred = isFavorite(favorites, modalTab, opt.id);
                        const starLabel = `${starred ? "Прибрати з обраного" : "Додати в обране"} · ${opt.name}`;
                        return (
                          <div key={`${modalTab}-${opt.id}`} className="relative flex min-w-0">
                            <button
                              id={`context-modal-opt-${modalTab}-${opt.id}`}
                              type="button"
                              aria-pressed={isSelected && modalTab === mode}
                              onMouseEnter={() => setModalHighlightedIndex(idx)}
                              onClick={() => handleSelectOption(modalTab, opt.id)}
                              className={
                                modalTab === "student"
                                  ? `min-w-0 w-full text-left pl-2.5 pr-10 py-2.5 rounded-xl text-xs transition-colors flex flex-col justify-between border ${
                                      isSelected
                                        ? "bg-sys-accent/15 text-sys-accent font-semibold border-sys-accent/50 shadow-xs"
                                        : isHighlighted
                                          ? "bg-sys-accent/10 text-sys-text-primary border-sys-accent/40"
                                          : "bg-sys-bg/60 text-sys-text-primary border-sys-border/70 hover:bg-sys-bg hover:border-sys-accent/30"
                                    }`
                                  : `min-w-0 w-full text-left pl-3 pr-10 py-2.5 rounded-xl text-sm transition-colors flex items-center justify-between border ${
                                      isSelected
                                        ? "bg-sys-accent/15 text-sys-accent font-semibold border-sys-accent/30"
                                        : isHighlighted
                                          ? "bg-sys-accent/10 text-sys-text-primary border-sys-accent/30"
                                          : "border-transparent text-sys-text-primary hover:bg-sys-bg"
                                    }`
                              }
                            >
                              <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
                                <span
                                  className={`font-bold text-sm leading-snug ${
                                    modalTab === "teacher" ? "[overflow-wrap:anywhere] text-left min-w-0" : "[overflow-wrap:anywhere]"
                                  }`}
                                >
                                  {opt.name}
                                </span>
                                {isSelected && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-sys-accent" />}
                              </div>
                              {groupBadge && groupBadge !== opt.name && (
                                <span className="mt-0.5 text-[10px] text-sys-text-muted line-clamp-2 leading-tight break-words block">
                                  {groupBadge}
                                </span>
                              )}
                            </button>
                            <button type="button" onClick={() => star(opt.id)} aria-label={starLabel} title={starLabel}
                              aria-pressed={starred}
                              className={`absolute inset-y-0 right-0 grid w-10 place-items-center rounded-xl hover:bg-sys-accent/10 ${starred ? "text-sys-accent" : "text-sys-text-secondary"}`}>
                              <svg aria-hidden="true" className="size-[18px]" viewBox="0 0 24 24" fill={starred ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
                                <path d="m12 2 3 6.3 7 .95-5 4.9 1.2 7L12 18l-6.2 3.15 1.2-7-5-4.9 7-.95Z" />
                              </svg>
                            </button>
                          </div>
                        );
                      })}
                      {filteredModalOptions.length === 0 && (
                        <p className="col-span-full text-center py-6 text-xs text-sys-text-muted" role="status">
                          Нічого не знайдено
                        </p>
                      )}
                    </>
                  );

                  const listGridClass =
                    modalTab === "student" ? "grid grid-cols-2 gap-2 content-start" : "space-y-1";

                  return (
                    <div
                      key={modalTab}
                      data-slide-dir={tabSlideDir ?? undefined}
                      className={`guide-step-slide ${listGridClass}`}
                    >
                      {listItems}
                    </div>
                  );
                })()}
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-sys-card to-transparent"
              />
            </div>
      </div>
    </AppDialog>
  );
}
