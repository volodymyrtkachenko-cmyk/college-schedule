"use client";

import { useSyncExternalStore } from "react";

export type ViewportTier = "mobile" | "tablet" | "desktop";

interface ViewportSnapshot {
  tier: ViewportTier;
  isMounted: boolean;
  isDesktop: boolean;
  isMobile: boolean;
  isTablet: boolean;
  desktopMotion: boolean;
}

const SERVER_SNAPSHOT: ViewportSnapshot = {
  tier: "desktop",
  isMounted: false,
  isDesktop: true,
  isMobile: false,
  isTablet: false,
  desktopMotion: false,
};

let currentSnapshot: ViewportSnapshot = SERVER_SNAPSHOT;
let listenersInitialized = false;
const subscribers = new Set<() => void>();

function computeClientSnapshot(): ViewportSnapshot {
  if (typeof window === "undefined") return SERVER_SNAPSHOT;
  const w = window.innerWidth;
  const tier: ViewportTier = w < 640 ? "mobile" : w < 1024 ? "tablet" : "desktop";
  const desktopMotion =
    tier === "desktop" &&
    (window.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches ?? false) &&
    !(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false);

  if (
    currentSnapshot.isMounted &&
    currentSnapshot.tier === tier &&
    currentSnapshot.desktopMotion === desktopMotion
  ) {
    return currentSnapshot;
  }
  currentSnapshot = {
    tier,
    isMounted: true,
    isDesktop: tier === "desktop",
    isMobile: tier === "mobile",
    isTablet: tier === "tablet",
    desktopMotion,
  };
  return currentSnapshot;
}

function initViewportListeners() {
  if (listenersInitialized || typeof window === "undefined") return;
  listenersInitialized = true;
  computeClientSnapshot();

  // Сповіщаємо підписників завжди: React сам порівнює знімок із тим, що відрендерено
  // (Object.is), і не перерендерює зайвого. Попередня перевірка prev !== next губила
  // оновлення, коли currentSnapshot уже встиг оновитися через getSnapshot під час рендера
  // на проміжній ширині — tier лишався «mobile» на широкому екрані, і сторінка ставала порожньою.
  const notify = () => {
    computeClientSnapshot();
    subscribers.forEach((cb) => cb());
  };

  const mqlMobile = window.matchMedia("(max-width: 639px)");
  const mqlTablet = window.matchMedia("(min-width: 640px) and (max-width: 1023px)");
  const mqlDesktop = window.matchMedia("(min-width: 1024px)");
  const mqlPointer = window.matchMedia("(hover: hover) and (pointer: fine)");
  const mqlReduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  mqlMobile.addEventListener("change", notify);
  mqlTablet.addEventListener("change", notify);
  mqlDesktop.addEventListener("change", notify);
  mqlPointer.addEventListener("change", notify);
  mqlReduced.addEventListener("change", notify);
  // Страховка: подія "change" у matchMedia приходить лише на кроці рендерингу, і коли ширина
  // встигає змінитися туди-назад між кадрами (швидке звуження/розширення вікна, зміна
  // емуляції, повернення сторінки з bfcache), остання зміна губилася: tier лишався «mobile»
  // на широкому екрані, і сторінка ставала порожньою (мобільний блок прихований CSS-ом,
  // десктопний — не змонтований). computeClientSnapshot повертає той самий об'єкт, якщо
  // tier не змінився, тож зайвих рендерів немає.
  window.addEventListener("resize", notify, { passive: true });
  window.addEventListener("pageshow", notify);
}

function subscribe(callback: () => void): () => void {
  initViewportListeners();
  subscribers.add(callback);
  return () => {
    subscribers.delete(callback);
  };
}

function getClientSnapshot(): ViewportSnapshot {
  initViewportListeners();
  return computeClientSnapshot();
}

function getServerSnapshot(): ViewportSnapshot {
  return SERVER_SNAPSHOT;
}

export function useViewportTier(): ViewportSnapshot {
  return useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
}

export function useDesktopMotionEnabled(): boolean {
  return useViewportTier().desktopMotion;
}
