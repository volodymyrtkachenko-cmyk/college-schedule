"use client";

import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { isNotFoundActive, setNotFoundActive, subscribeNotFound } from "../../lib/notFoundState";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** Позначає, що відкрита сторінка 404, поки компонент змонтований. */
export function NotFoundMarker() {
  // Layout-ефект дочірнього компонента спрацьовує раніше за ефекти OnboardingGate,
  // тож вітальний екран не встигає блимнути поверх 404.
  useIsomorphicLayoutEffect(() => {
    setNotFoundActive(true);
    return () => setNotFoundActive(false);
  }, []);
  return null;
}

/** true, коли зараз відображається сторінка «Такої сторінки немає». */
export function useIsNotFound(): boolean {
  return useSyncExternalStore(subscribeNotFound, isNotFoundActive, () => false);
}
