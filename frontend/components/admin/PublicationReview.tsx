"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { authenticatedRequest } from "../../lib/api/client";
import { AppDialog } from "../ui/AppDialog";

export type Mode = "explicit_only" | "substitutions_only" | "all";
type Review = {
  revision: number;
  fingerprint: string;
  name: string;
  warnings: string[];
  changes: {slot: string; before: string; after: string}[];
};

type Props = {
  id: number;
  mode?: Mode;
  versions?: {id:number; name:string}[];
  initial?: number | null;
  close: () => void;
  published: () => void;
};

export function PublicationReview({id, mode = "all", versions, initial, close, published}: Props) {
  const [version, setVersion] = useState(initial || 0);
  const [review, setReview] = useState<Review>();
  const [accepted, setAccepted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setAccepted(false);
    setError("");
    setSearch("");
    const target = version ? "&target_version_id=" + version : "";
    authenticatedRequest<Review>("/api/drafts/" + id + "/preview?mode=" + mode + target,
      {cache:"no-store", signal:controller.signal}).then(data => {
        if (!data.fingerprint || !Array.isArray(data.changes)) throw new Error("Сервер оновлюється. Повторіть перевірку.");
        if (!controller.signal.aborted) setReview(data);
      }).catch(e => {
        if (!controller.signal.aborted) setError(e.message || "Не вдалося перевірити чернетку.");
      });
    return () => controller.abort();
  }, [id, version, mode, retry]);

  async function publish() {
    if (!review || saving || (review.warnings.length && !accepted)) return;
    setSaving(true);
    try {
      const session = await api.auth.ensureAuthenticated();
      await api.generator.publish(id, session.access_token, version || undefined, review.revision,
        !versions && mode === "all", mode, review.fingerprint);
      published();
    } catch (e) {
      setReview(undefined);
      setError(e instanceof Error ? e.message : "Не вдалося опублікувати розклад.");
    } finally { setSaving(false); }
  }
  const matches = review?.changes.filter(c => [c.slot, c.before, c.after].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const button = "min-h-11 rounded-xl px-4 font-semibold disabled:opacity-50";
  return <AppDialog isOpen onClose={close} closeDisabled={saving} labelledBy="review-heading" variant="sheet" maxWidth="38rem">
    <div className="flex flex-col max-h-[88dvh] rounded-2xl bg-sys-card text-sys-text-primary text-sm pb-safe">
      <header className="p-4 border-b border-sys-border space-y-2">
        <h2 id="review-heading" className="font-bold text-lg">Перед публікацією</h2>
        {versions ? <label>Цільова версія
          <select disabled={saving} className="form-control w-full min-h-11 px-2" value={version}
            onChange={e => { setReview(undefined); setVersion(Number(e.target.value)); }}>
            <option value={0}>Поточна активна версія</option>
            {versions.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label> : <p>{mode === "all" ? "Зі скасуваннями" : mode === "explicit_only" ? "Тільки позначені заміни" : "Без скасувань"}</p>}
        {review && <p>{review.name} · Змін у парах — {review.changes.length} · Можливих накладок — {review.warnings.length}</p>}
      </header>
      <div className="min-h-0 overflow-y-auto p-4 space-y-3">
        {error ? <div role="alert">{error} <button className={button} onClick={() => setRetry(x=>x+1)}>Повторити</button></div>
          : !review ? <p role="status">Звіряємо розклад…</p> : <>
            {review.warnings.map((w,i) => <p key={i} className="text-sys-status-warnText font-semibold">{w}</p>)}
            <p className="text-xs text-sys-text-secondary">Зіставлено викладачів і номерні аудиторії за номером пари. Перевірте спільні заняття вручну.</p>
            {review.changes.length > 5 && <input type="search" aria-label="Пошук у змінах" placeholder="Група, предмет або викладач" className="form-control w-full px-3 min-h-11" value={search} onChange={e=>setSearch(e.target.value)} />}
            {matches?.map((c,i) => <div className="pt-3 border-t border-sys-border break-words" key={i}>
              <strong>{c.slot}</strong>
              <p className="text-sys-text-secondary">Було · {c.before}</p>
              <p>Буде · {c.after}</p>
            </div>)}
            {!matches?.length && <p>{search ? "Збігів немає" : "Відмінностей у парах немає."}</p>}
          </>}
      </div>
      <footer className="p-4 border-t border-sys-border">
        {!!review?.warnings.length && <label className="flex items-center gap-2 mb-3">
          <input type="checkbox" className="size-5" checked={accepted} onChange={e=>setAccepted(e.target.checked)} />
          Усі попередження перевірено
        </label>}
        <div className="flex justify-between gap-2">
          <button type="button" disabled={saving} onClick={close} className={button}>Скасувати</button>
          <button type="button" disabled={!review || saving || (!!review.warnings.length && !accepted)}
            onClick={publish} className={button + " bg-sys-accentSolid text-sys-onAccent"}>{saving ? "Публікуємо…" : "Опублікувати"}</button>
        </div>
      </footer>
    </div>
  </AppDialog>;
}
