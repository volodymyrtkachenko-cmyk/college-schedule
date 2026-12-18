"use client";

import { useCallback, useEffect, useState } from "react";
import { authenticatedRequest } from "../../lib/api/client";
import { invalidateScheduleCache } from "../../lib/hooks";
import { PageHeader } from "./PageHeader";

type Health = {
  metrics?: {requests:number; failures:number; latency:number; uptime:number; popular:{name:string; count:number}[]};
  push: boolean; devices: number; tick: string | null; classroom: string | null;
  errors: number; checked: string | null; status: string | null;
};
type Edit = {
  operation: string; id: number; action: string; created: string; author: string; reversible: boolean;
  changes: { date: string; number: number; group: string; before: string; after: string }[];
};
const date = new Intl.DateTimeFormat("uk-UA", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Kyiv" });
const stamp = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "Немає даних";
const status: Record<string, string> = { running: "Синхронізація...", unchanged: "Без змін", published: "Опубліковано", draft: "Чернетка", anomaly: "Потрібна перевірка", error: "Помилка" };
const button = "min-h-11 rounded-xl bg-sys-bg px-3 font-semibold text-sys-accent disabled:opacity-50";
const panel = "rounded-2xl border border-sys-border bg-sys-card p-4";

export default function SystemPanel({ history }: {history: boolean}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [rows, setRows] = useState<Edit[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState("");
  const load = useCallback(async (before?: number) => {
    setBusy(true);
    setError("");
    try {
      if (history) {
        const edits = await authenticatedRequest<Edit[]>("/api/health/edits" + (before ? "?before=" + before : ""), {cache:"no-store"});
        setRows(old => before ? old.concat(edits) : edits);
        setMore(edits.length === 30);
      } else {
        setHealth(await authenticatedRequest<Health>("/api/health/system", {cache:"no-store"}));
        setChecked(new Date().toISOString());
      }
    } catch {
      setHealth(null);
      setError("Не вдалося завантажити дані сервера. Оновіть сторінку або перевірте підключення.");
    } finally { setBusy(false); }
  }, [history]);

  useEffect(() => { void load(); }, [load]);
  async function restore(row: Edit) {
    if (!confirm("Відновити попередній стан усієї операції №" + row.id + "? Кількість пар · " + row.changes.length)) return;
    setBusy(true);
    setNotice("");
    try {
      await authenticatedRequest("/api/health/edits/" + row.operation + "/restore", { method: "POST" });
      invalidateScheduleCache();
      setNotice("Попередній стан відновлено. Дію записано в історію.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Оновіть історію й перевірте вибрані пари.");
    } finally { setBusy(false); }
  }

  const recent = health?.tick && Math.abs(Date.parse(checked) - Date.parse(health.tick)) < 180000;
  return <div className="space-y-4 text-sm">
    <PageHeader eyebrow="КЕРУВАННЯ" title={history ? "Історія редагувань" : "Стан системи"}
      description={history ? "Разові зміни в сітці розкладу. Пов’язані пари відновлюються разом." : "Останні відомі дані сервера за київським часом."}
      actions={<button type="button" disabled={busy} className={button} onClick={() => { setNotice(""); void load(); }}>{busy ? "Завантаження…" : "Оновити"}</button>} />
    {error && <p role="alert" className="text-sys-status-dangerText">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {health && <div className="grid gap-3 sm:grid-cols-2">
      {[
        ["Сервер і база даних", "Доступні", "Перевірено " + stamp(checked)],
        ["Сповіщення", !health.push ? "Немає ключа" : recent ? "Процес активний" : "Перевірте фоновий процес",
          "Підписок · " + health.devices + " · Остання перевірка " + stamp(health.tick)],
        ["Синхронізація Classroom", stamp(health.classroom), "Акаунтів з помилками · " + health.errors],
        ["Імпорт розкладу", status[health.status || ""] || "Немає даних", stamp(health.checked)],
      ].map(([title, value, description]) => <section key={title} className={panel}>
        <h2 className="font-medium text-sys-text-secondary">{title}</h2>
        <p className="mt-2 text-lg font-bold">{value}</p>
        <p className="mt-2 text-xs text-sys-text-secondary">{description}</p>
      </section>)}
    </div>}
    {health?.metrics && <section className={panel}>
      <h2 className="font-bold">Запити до сервера</h2>
      <p className="mt-1 text-sys-text-secondary">За {Math.floor(health.metrics.uptime / 60)} хв від запуску процесу · {health.metrics.requests} запитів · у середньому {health.metrics.latency} мс</p>
      <p className={health.metrics.failures ? "text-sys-status-warnText" : ""}>Помилки сервера (5xx) · {health.metrics.failures}</p>
      <h3 className="mt-4 font-semibold">Найчастіше завантажені розклади груп</h3>
      <p className="text-xs text-sys-text-secondary mt-1">Відповіді API за тиждень, включно з автоматичними оновленнями. Повторні запити враховуються. Лічильники скидаються після перезапуску.</p>
      {health.metrics.popular.length === 0 && <p className="mt-3">Даних ще немає</p>}
      <ol className="mt-3 space-y-2">{health.metrics.popular.map(g => <li key={g.name} className="flex items-center gap-4">
        <span className="w-24 truncate">{g.name}</span>
        <progress className="flex-1 min-w-0 accent-sys-accent" aria-label={g.name} value={g.count} max={health.metrics!.popular[0].count} />
        <strong>{g.count}</strong>
      </li>)}</ol>
    </section>}
    {history && !rows.length && !busy && !error && <p>Записів ще немає. Нові редагування з’являться тут.</p>}
    {rows.map(row => <section key={row.operation} className={panel}>
      <h2 className="font-bold">{row.action} · №{row.id}</h2>
      <p className="mt-1 text-xs text-sys-text-secondary">{row.author} · {stamp(row.created)}</p>
      {row.changes.map((change, i) => <div key={i} className="my-3 border-t border-sys-border pt-3 break-words">
        <strong>Група {change.group} · {change.date.split("-").reverse().join(".")} · Пара {change.number}</strong>
        <p className="mt-1 text-sys-text-secondary">{change.before} → {change.after}</p>
      </div>)}
      {row.reversible ? <button type="button" disabled={busy} className={button} onClick={() => restore(row)}>Відновити попередній стан</button>
        : <p className="text-xs text-sys-text-secondary">Є новіші зміни або пов’язані дані. Відновлення недоступне.</p>}
    </section>)}
    {more && <button type="button" className={button} disabled={busy} onClick={() => load(rows[rows.length-1].id)}>Старіші записи</button>}
  </div>;
}
