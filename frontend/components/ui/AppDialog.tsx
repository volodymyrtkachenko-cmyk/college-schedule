"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  cancelPendingTopLayerClose,
  closeTopLayer,
  openTopLayer,
  prefersReducedMotion,
  setupClosedByFallback,
} from "@/lib/dialogTopLayer";

export interface AppDialogProps {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  /** "modal" centers in all viewports; "sheet" docks to the bottom on mobile (< 640px). */
  variant?: "modal" | "sheet";
  /** CSS max-width value assigned to `--dialog-max-w` (e.g. "500px", "32rem"). */
  maxWidth?: string;
  /** Optional CSS max-height value assigned to `--dialog-max-h`. */
  maxHeight?: string;
  /** Disables both Escape and backdrop click dismissal (e.g. while submitting). */
  closeDisabled?: boolean;
  /** Whether clicking outside the dialog surface requests close (defaults to true). */
  closeOnBackdropClick?: boolean;
  /** Accessible title element id rendered inside the dialog. */
  labelledBy?: string;
  /** Optional accessible description element id rendered inside the dialog. */
  describedBy?: string;
  /** Accessible label fallback when `labelledBy` is not provided. */
  ariaLabel?: string;
  /** Extra classes for the `<dialog>` element itself (avoid setting `display` or `padding`). */
  className?: string;
}

export function AppDialog({
  isOpen,
  onClose,
  children,
  variant = "modal",
  maxWidth = "32rem",
  maxHeight,
  closeDisabled = false,
  closeOnBackdropClick = true,
  labelledBy,
  describedBy,
  ariaLabel,
  className = "",
}: AppDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const scrollPosRef = useRef<{ x: number; y: number } | null>(null);
  const [keepMountedForExit, setKeepMountedForExit] = useState(isOpen);
  if (isOpen && !keepMountedForExit) {
    setKeepMountedForExit(true);
  }
  const isOpenRef = useRef(isOpen);
  const onCloseRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);
  const closingManagedRef = useRef(false);

  isOpenRef.current = isOpen;
  onCloseRef.current = onClose;
  closeDisabledRef.current = closeDisabled;

  // Never use `closedby="any"` directly: `setupClosedByFallback` routes outside pointer clicks
  // through `onClose()` so Close ✕, Esc, and backdrop click share one controlled exit animation.
  const closedByMode = closeDisabled ? "none" : "closerequest";

  // Keep native `closedby` attribute/property synced without relying on TS JSX extensions.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.setAttribute("closedby", closedByMode);
    (dialog as HTMLDialogElement & { closedBy?: string }).closedBy = closedByMode;
  }, [closedByMode]);

  // Open / close native top-layer lifecycle.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      closingManagedRef.current = false;
      if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement && !dialog.contains(document.activeElement)) {
        invokerRef.current = document.activeElement;
      }
      if (typeof window !== "undefined") {
        scrollPosRef.current = { x: window.scrollX, y: window.scrollY };
      }
      cancelPendingTopLayerClose(dialog);
      if (dialog.open || prefersReducedMotion()) {
        openTopLayer(dialog);
        return;
      }
      // Flush closed styles before `showModal()` so `@starting-style` transitions fire reliably every reopen.
      const rafId = window.requestAnimationFrame(() => {
        if (isOpenRef.current) {
          const computed = window.getComputedStyle(dialog);
          void computed.display;
          void computed.opacity;
          openTopLayer(dialog);
        }
      });
      return () => window.cancelAnimationFrame(rafId);
    }

    closingManagedRef.current = true;
    const cancelClose = closeTopLayer(dialog, () => {
      closingManagedRef.current = false;
      if (!isOpenRef.current) {
        const savedScroll = scrollPosRef.current;
        const invoker = invokerRef.current;
        if (invoker && invoker.isConnected && invoker !== document.body && invoker !== document.documentElement) {
          try {
            invoker.focus({ preventScroll: true });
          } catch {}
        }
        if (
          savedScroll &&
          typeof window !== "undefined" &&
          (window.scrollX !== savedScroll.x || window.scrollY !== savedScroll.y)
        ) {
          window.scrollTo(savedScroll.x, savedScroll.y);
        }
        setKeepMountedForExit(false);
      }
    });
    return () => {
      closingManagedRef.current = false;
      cancelClose();
    };
  }, [isOpen]);

  // Ensure unmount cleans up top-layer immediately.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      if (!dialog) return;
      cancelPendingTopLayerClose(dialog);
      if (dialog.open) {
        dialog.close();
      }
    };
  }, []);

  // Wire Escape cancellation guard, native `close` synchronization, and backdrop light-dismiss.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      if (closeDisabledRef.current) {
        return;
      }
      onCloseRef.current();
    };

    const handleNativeClose = () => {
      // A queued close event may arrive after the same dialog has reopened.
      if (dialog.open) return;
      if (isOpenRef.current) {
        onCloseRef.current();
      } else if (!closingManagedRef.current) {
        setKeepMountedForExit(false);
      }
    };

    dialog.addEventListener("cancel", handleCancel);
    dialog.addEventListener("close", handleNativeClose);

    const teardownFallback = setupClosedByFallback(
      dialog,
      isOpen && !closeDisabled && closeOnBackdropClick,
      () => onCloseRef.current()
    );

    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("close", handleNativeClose);
      teardownFallback();
    };
  }, [isOpen, closeDisabled, closeOnBackdropClick]);

  const shouldRenderChildren = isOpen || keepMountedForExit;

  const dialogStyle: React.CSSProperties & {
    "--dialog-max-w"?: string;
    "--dialog-max-h"?: string;
  } = {
    "--dialog-max-w": maxWidth,
    ...(maxHeight ? { "--dialog-max-h": maxHeight } : {}),
  };

  return (
    <dialog
      ref={dialogRef}
      data-variant={variant}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-label={labelledBy ? undefined : ariaLabel}
      style={dialogStyle}
      className={`app-dialog ${className}`.trim()}
    >
      {shouldRenderChildren ? children : null}
    </dialog>
  );
}
