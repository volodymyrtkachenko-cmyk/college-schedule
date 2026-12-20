"use client";

import { useEffect, useSyncExternalStore } from "react";
import { isNotFoundActive, setNotFoundActive, subscribeNotFound } from "../../lib/notFoundState";

/** Позначає, що відкрита сторінка 404, поки компонент змонтований. */
export function NotFoundMarker() {
  useEffect(() => {
    setNotFoundActive(true);
    return () => setNotFoundActive(false);
  }, []);
  return null;
}

/** true, коли зараз відображається сторінка «Такої сторінки немає». */
export function useIsNotFound(): boolean {
  return useSyncExternalStore(subscribeNotFound, isNotFoundActive, () => false);
}
