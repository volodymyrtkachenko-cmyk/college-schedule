"use client";

import { useEffect, useState } from "react";
import { CloseIcon, ShareUploadIcon } from "./ui/Icons";
import { INSTALL_DISMISS_KEY, installBannerHiddenUntil, installDismissal } from "../lib/pwa";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function InstallPrompt() {
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null);
  const [isIosPhone, setIsIosPhone] = useState(false);
  const [isPhone, setIsPhone] = useState(false);
  const [dismissed, setDismissed] = useState(true); // default true until checked

  useEffect(() => {
    // Перевірка збереженого закриття: банер повертається через 30 днів після «×»
    // (14 днів, якщо скасовано системне вікно), а після встановлення — ніколи.
    try {
      if (installBannerHiddenUntil(localStorage.getItem(INSTALL_DISMISS_KEY), Date.now()) > Date.now()) {
        return;
      }
    } catch {
      // Пошкоджене значення або недоступне сховище: показуємо банер як уперше.
    }
    setDismissed(false);

    // Перевірка, що пристрій — саме телефон (не ПК і не планшет)
    const checkIsPhone = () => {
      if (typeof window === "undefined" || typeof navigator === "undefined") return false;

      // Modern Client Hints API (Chromium на телефонах)
      if ("userAgentData" in navigator && (navigator as any).userAgentData?.mobile !== undefined) {
        return Boolean((navigator as any).userAgentData.mobile);
      }

      // Перевірка через User-Agent спеціально для телефонів
      const ua = navigator.userAgent || "";
      const isMobileUa = /android.*mobile|iphone|ipod|mobile/i.test(ua);
      const isTabletUa = /ipad|tablet/i.test(ua);

      return isMobileUa && !isTabletUa;
    };

    if (!checkIsPhone()) return;
    setIsPhone(true);

    // Якщо розклад вже відкрито як встановлений PWA застосунок — банер не потрібен
    const isStandalone =
      ("standalone" in window.navigator && (window.navigator as any).standalone === true) ||
      window.matchMedia("(display-mode: standalone)").matches;

    if (isStandalone) return;

    if (typeof window !== "undefined" && (window as any).__pwaInstallEvent) {
      setInstallEvent((window as any).__pwaInstallEvent as InstallPromptEvent);
    }

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      (window as any).__pwaInstallEvent = event;
      setInstallEvent(event as InstallPromptEvent);
    };

    const isIos = /iphone|ipod/i.test(navigator.userAgent);
    setIsIosPhone(isIos);

    const onInstallReady = (e: any) => {
      if (e.detail) {
        setInstallEvent(e.detail as InstallPromptEvent);
      }
    };

    const onInstalled = () => {
      setInstallEvent(null);
      setDismissed(true);
      try {
        localStorage.setItem(INSTALL_DISMISS_KEY, installDismissal(3650, Date.now()));
      } catch {}
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("pwa-install-ready", onInstallReady);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("pwa-install-ready", onInstallReady);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const handleDismiss = (days = 30) => {
    setDismissed(true);
    setInstallEvent(null);
    try {
      localStorage.setItem(INSTALL_DISMISS_KEY, installDismissal(days, Date.now()));
    } catch {
      // ignore storage errors
    }
  };

  if (dismissed || !isPhone) return null;

  if (installEvent) {
    return (
      <div className="md:hidden mx-auto mt-3 flex max-w-[1800px] items-center justify-between gap-2.5 rounded-xl border border-sys-accent/35 bg-sys-elevated px-3.5 py-2.5 text-xs sm:text-sm text-sys-text-primary shadow-sm">
        <span className="flex-1 pr-1 font-medium leading-snug">
          Встановіть розклад, щоб швидко відкривати його без інтернету.
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            className="rounded-lg bg-sys-accent px-3 py-1.5 text-xs font-bold text-white shadow-xs active:scale-95 transition-transform"
            onClick={async () => {
              await installEvent.prompt();
              const choice = await installEvent.userChoice?.catch(() => undefined);
              // The browser fires "beforeinstallprompt" only once: hide the banner either way.
              handleDismiss(choice?.outcome === "accepted" ? 3650 : 14);
            }}
          >
            Встановити
          </button>
          <button
            type="button"
            onClick={() => handleDismiss()}
            aria-label="Закрити сповіщення про встановлення"
            title="Закрити"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-sys-text-secondary hover:bg-sys-accent/15 hover:text-sys-text-primary active:scale-90 transition-colors"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  if (!isIosPhone) return null;

  return (
    <div className="md:hidden mx-auto mt-3 flex max-w-[1800px] items-center justify-between gap-2 rounded-xl border border-sys-border bg-sys-elevated px-3 py-2 text-xs text-sys-text-primary shadow-sm">
      <span className="flex-1 inline-flex flex-wrap items-center gap-1">
        <span>На iPhone натисніть «Поділитися»</span>
        <ShareUploadIcon className="inline h-3.5 w-3.5 opacity-80" />
        <span>, а потім — «На початковий екран».</span>
      </span>
      <button
        type="button"
        onClick={() => handleDismiss()}
        aria-label="Закрити підказку"
        title="Закрити"
        className="flex h-6 w-6 items-center justify-center rounded text-sys-text-secondary hover:text-sys-text-primary active:scale-90 transition-colors"
      >
        <CloseIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
