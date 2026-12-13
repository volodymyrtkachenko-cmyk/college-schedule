"use client";

import { KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { convertEnToUkLayout, convertUkToEnLayout } from "../lib/quickJump";
import { useAnimatedDisclosure } from "../lib/useAnimatedDisclosure";

type Option = { id: number; name: string; disabled?: boolean };

export function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = "Оберіть зі списку",
  disabled,
  ariaLabel,
  emptyLabel = "Не вибрано",
  leadingIcon,
}: {
  options: Option[];
  value: number | null | undefined;
  onChange: (id: number | null) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  emptyLabel?: string;
  leadingIcon?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const listId = useId();
  const { shouldRender, isClosing } = useAnimatedDisclosure(open, 170);

  const selected = options.find((option) => option.id === value);
  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return options;
    const qUk = convertEnToUkLayout(q);
    const qEn = convertUkToEnLayout(q);
    return options.filter((option) => {
      const nameLower = option.name.toLocaleLowerCase();
      return nameLower.includes(q) || nameLower.includes(qUk) || nameLower.includes(qEn);
    });
  }, [options, query]);
  const enabled = filtered.filter((option) => !option.disabled);

  useEffect(() => {
    if (!open) return;
    const targetId =
      activeIndex === 0
        ? `${listId}-option-none`
        : enabled[activeIndex - 1]
        ? `${listId}-option-${enabled[activeIndex - 1].id}`
        : null;
    if (!targetId || typeof document === "undefined") return;
    const el = document.getElementById(targetId);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open, enabled, listId]);

  useEffect(() => {
    function onClickOutside(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  function select(id: number | null) {
    onChange(id);
    setOpen(false);
    setQuery("");
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      if (open) event.preventDefault();
      setOpen(false);
      setQuery("");
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => Math.min(index + 1, enabled.length));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => Math.max(index - 1, 0));
      return;
    }
    if (event.key === "Enter" && open && !event.nativeEvent.isComposing && (activeIndex === 0 || enabled.length > 0)) {
      event.preventDefault();
      select(activeIndex === 0 ? null : enabled[activeIndex - 1]?.id ?? enabled[0].id);
    }
  }

  return (
    <div ref={ref} className="relative mt-1">
      {leadingIcon && (
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sys-text-muted flex items-center">
          {leadingIcon}
        </span>
      )}
      <input
        type="text"
        role="combobox"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? activeIndex === 0 ? `${listId}-option-none` : `${listId}-option-${enabled[activeIndex - 1]?.id}` : undefined}
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        disabled={disabled}
        placeholder={open && selected ? selected.name : placeholder}
        value={open ? query : (selected ? selected.name : "")}
        onFocus={() => {
          setOpen(true);
          setQuery("");
          const selectedIndex = options.filter((option) => !option.disabled)
            .findIndex((option) => option.id === value);
          setActiveIndex(selectedIndex < 0 ? 0 : selectedIndex + 1);
        }}
        onChange={(event) => {
          const next = event.target.value;
          setOpen(true);
          setQuery(next);
          setActiveIndex(next.trim() ? 1 : 0);
        }}
        onKeyDown={handleKeyDown}
        className={`form-control w-full${leadingIcon ? " pl-9" : ""}`}
      />
      {shouldRender && (
        <div
          id={listId}
          role="listbox"
          data-closing={isClosing ? "true" : undefined}
          style={{ "--popup-y": "-4px", "--popup-origin": "top center" } as CSSProperties}
          className="discrete-popup absolute z-50 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-sys-border bg-sys-card py-1 shadow-2xl"
        >
          <div
            id={`${listId}-option-none`}
            role="option"
            aria-selected={value == null}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActiveIndex(0)}
            onClick={() => select(null)}
            className={`min-h-[40px] flex items-center cursor-pointer px-4 py-2.5 text-sm text-sys-text-secondary transition-colors ${
              activeIndex === 0 ? "bg-sys-accent/10 text-sys-text-primary" : "hover:bg-sys-accent/10 hover:text-sys-text-primary"
            }`}
          >
            {emptyLabel}
          </div>
          {filtered.map((option) => {
            const optionIndex = enabled.findIndex((item) => item.id === option.id);
            const isActive = optionIndex + 1 === activeIndex && !option.disabled;
            return (
              <div
                key={option.id}
                id={`${listId}-option-${option.id}`}
                role="option"
                aria-selected={option.id === value}
                aria-disabled={option.disabled || undefined}
                tabIndex={-1}
                onMouseEnter={() => !option.disabled && setActiveIndex(optionIndex + 1)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => !option.disabled && select(option.id)}
                className={`min-h-[40px] flex items-center px-4 py-2 text-sm transition-colors ${
                  option.id === value ? "bg-sys-accent/10 text-sys-accent" : "text-sys-text-primary"
                } ${option.disabled ? "cursor-default text-sys-text-muted" : "cursor-pointer"} ${
                  isActive ? "bg-sys-accent/10" : "hover:bg-sys-accent/10"
                }`}
              >
                {option.name}
              </div>
            );
          })}
          {enabled.length === 0 && (
            <p className="px-4 py-3 text-sm text-sys-text-muted" role="status">
              За вашим запитом нічого не знайдено.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
