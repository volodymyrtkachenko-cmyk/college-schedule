import type { Page } from "@playwright/test";

export interface LayoutReport {
  viewport: { width: number; height: number };
  pageOverflowX: number;
  offenders: string[];
  brokenWords: string[];
  cls: number;
  clsSources: string[];
}

/** Ініціалізатор: накопичує Cumulative Layout Shift з першого кадру. */
export const CLS_INIT_SCRIPT = `
  window.__e2eCls = 0;
  window.__e2eClsSources = [];
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.hadRecentInput) continue;
        window.__e2eCls += entry.value;
        for (const src of entry.sources || []) {
          const n = src.node;
          if (!n || !n.tagName) continue;
          const cls = typeof n.className === "string" ? n.className.trim().split(/\s+/).slice(0, 5).join(".") : "";
          window.__e2eClsSources.push(Math.round(entry.value * 1000) / 1000 + " " + n.tagName.toLowerCase() + "." + cls + " «" + (n.textContent || "").trim().slice(0, 30) + "»");
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch (e) {}
`;

/**
 * Перевіряє поточний екран на типові дефекти верстки:
 * - горизонтальний скрол сторінки та елементи, що вилазять за правий/лівий край;
 * - «розірвані» посеред слова назви предметів/викладачів/аудиторій у картках пар;
 * - накопичений зсув макета (CLS).
 */
export async function auditLayout(page: Page): Promise<LayoutReport> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const vw = doc.clientWidth;

    const describe = (el: Element) => {
      const id = el.id ? `#${el.id}` : "";
      const cls = typeof (el as HTMLElement).className === "string"
        ? "." + (el as HTMLElement).className.trim().split(/\s+/).slice(0, 4).join(".")
        : "";
      const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
      return `${el.tagName.toLowerCase()}${id}${cls} «${text}»`;
    };

    const clippedByAncestor = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const st = getComputedStyle(p);
        if (/(auto|scroll|hidden|clip)/.test(st.overflowX) || st.position === "fixed") return true;
      }
      return false;
    };

    const offenders: string[] = [];
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.position === "fixed") continue;
      if (st.clip !== "auto" && st.position === "absolute") continue; // sr-only
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if ((r.right > vw + 1 || r.left < -1) && !clippedByAncestor(el)) offenders.push(describe(el));
      if (offenders.length >= 12) break;
    }

    // Розрив слова: слово ширше за доступну ширину рядка неминуче переноситься посередині.
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const brokenWords: string[] = [];
    const targets = document.querySelectorAll(
      "main article h3, main article h3 button, main article [title], main article button",
    );
    for (const el of Array.from(targets)) {
      const html = el as HTMLElement;
      if (!html.offsetParent) continue;
      const st = getComputedStyle(html);
      if (st.whiteSpace === "nowrap" || st.textOverflow === "ellipsis") continue;
      const available = html.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight);
      if (available <= 0) continue;
      ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
      const letterSpacing = parseFloat(st.letterSpacing) || 0;
      for (const word of (html.textContent || "").split(/[\s/\-–—]+/).filter((w) => w.length > 3)) {
        const width = ctx.measureText(word).width + letterSpacing * word.length;
        if (width > available + 0.5) {
          brokenWords.push(`«${word}» ${Math.round(width)}px > ${Math.round(available)}px у ${describe(html)}`);
        }
      }
      if (brokenWords.length >= 12) break;
    }

    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      pageOverflowX: Math.max(0, doc.scrollWidth - vw),
      offenders,
      brokenWords: Array.from(new Set(brokenWords)),
      cls: Math.round(((window as unknown as { __e2eCls?: number }).__e2eCls || 0) * 1000) / 1000,
      clsSources: ((window as unknown as { __e2eClsSources?: string[] }).__e2eClsSources || []).slice(0, 8),
    };
  });
}
