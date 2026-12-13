"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "../lib/auth";
import { api } from "../lib/api";
import { BACKEND_API_URL } from "../lib/site";

export function Heartbeat() {
  const { user } = useAuth();
  const userRef = useRef(user);
  userRef.current = user;

  useEffect(() => {
    const randomId = () => crypto.getRandomValues(new Uint32Array(3)).join("-");
    const tabId = randomId();
    let clientId = randomId();
    try {
      const key = "pulse_client_id";
      const today = new Date().toISOString().slice(0, 10);
      const previous = localStorage.getItem(key) || "";
      if (previous.startsWith(today + "-")) clientId = previous;
      else {
        clientId = today + "-" + clientId;
        localStorage.setItem(key, clientId);
      }
    } catch { /* In-memory presence only. */ }
    const sessionId = clientId + "_" + tabId;
    const baseUrl = process.env.NEXT_PUBLIC_API_URL || BACKEND_API_URL || "";

    const ping = async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      if (typeof navigator !== "undefined" && (navigator as any).connection?.saveData) return;

      const currentUser = userRef.current;
      let authHeader = "";
      if (currentUser) {
        try {
          const session = await api.auth.ensureAuthenticated();
          if (session?.access_token) {
            authHeader = `Bearer ${session.access_token}`;
          }
        } catch {}
      }

      fetch(`${baseUrl}/api/ping`, {
        method: "POST", body: sessionId, cache: "no-store",
        headers: authHeader ? { Authorization: authHeader } : {},
        keepalive: true,
        priority: "low",
      } as RequestInit & { priority?: "high" | "low" | "auto" }).catch(() => {});
    };

    // Запускаємо перший пінг у фоновому idle-вікні з низьким мережевим пріоритетом
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;
    const sendInitialPing = () => {
      if (document.visibilityState === "visible") {
        void ping();
      }
    };
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = (window as any).requestIdleCallback(sendInitialPing, { timeout: 2000 });
    } else {
      initialTimer = setTimeout(sendInitialPing, 1500);
    }

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        void ping();
      }
    }, 45_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void ping();
      }
    };

    const handleLeave = () => {
      if (typeof navigator !== "undefined" && navigator.onLine && navigator.sendBeacon) {
        navigator.sendBeacon(`${baseUrl}/api/ping?leave=1`, sessionId);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handleLeave);

    return () => {
      if (initialTimer) clearTimeout(initialTimer);
      if (idleId !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        (window as any).cancelIdleCallback(idleId);
      }
      clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handleLeave);
    };
  }, []);

  return null;
}
