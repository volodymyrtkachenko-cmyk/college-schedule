import type { Metadata } from "next";
import Link from "next/link";
import { SearchIcon } from "@/components/ui/Icons";
import { NotFoundMarker } from "@/components/navigation/NotFoundMarker";

// Без цього файлу Next.js показує англомовну сторінку «404 This page could not be found»
// на білому фоні, яка ігнорує темну тему й не дає шляху назад до розкладу.
export const metadata: Metadata = {
  title: "Сторінку не знайдено",
  robots: { index: false, follow: true },
};

export default function NotFound() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="min-h-dvh flex items-center justify-center p-4 pb-28 bg-[var(--page-bg)] text-sys-text-primary outline-none"
    >
      <NotFoundMarker />
      <div className="not-found-card w-full max-w-md p-6 rounded-2xl bg-sys-card border border-sys-border shadow-lg text-center space-y-4">
        <div className="w-14 h-14 mx-auto rounded-full bg-sys-hover border border-sys-border flex items-center justify-center text-sys-text-secondary">
          <SearchIcon className="h-6 w-6" />
        </div>
        <div>
          <h1 className="text-lg font-bold text-sys-text-primary">Такої сторінки немає</h1>
          <p className="mt-1 text-sm text-sys-text-secondary leading-relaxed">
            Можливо, номер групи або прізвище викладача введено з помилкою, або посилання застаріло.
          </p>
        </div>
        <nav aria-label="Куди перейти" className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
          <Link
            href="/groups"
            className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl bg-sys-accentSolid text-sys-onAccent font-medium text-sm hover:opacity-90 active:scale-[0.98] transition-opacity"
          >
            Список груп
          </Link>
          <Link
            href="/teachers"
            className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl bg-sys-card hover:bg-sys-hover border border-sys-border text-sys-text-primary font-medium text-sm transition-colors"
          >
            Викладачі
          </Link>
          <Link
            href="/"
            className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl bg-sys-card hover:bg-sys-hover border border-sys-border text-sys-text-primary font-medium text-sm transition-colors"
          >
            На головну
          </Link>
        </nav>
      </div>
    </main>
  );
}
