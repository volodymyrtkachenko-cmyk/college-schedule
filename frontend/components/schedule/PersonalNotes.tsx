import { useState } from "react";
import type { HubContext } from "./StudyHub";
import { isScheduled } from "../../lib/schedule/dayHelpers";
import { readStoredItem } from "../../lib/browserStorage";

type Note = { label: string; text: string };
type Notes = Record<string, Note>;

function read(key: string): Notes {
  const data = JSON.parse(localStorage.getItem(key) || "{}");
  if (!data || Array.isArray(data) || typeof data !== "object" ||
      Object.values(data).some(n => !n || typeof (n as Note).text !== "string" || typeof (n as Note).label !== "string")) {
    throw new Error("invalid notes");
  }
  return data;
}

export function PersonalNotes({ week, day, kind, target, approximate }: HubContext) {
  const key = ["schedule:privateNotes:v1", readStoredItem("schedule:classroom_google_user_id") || "guest", kind, target].join(":");
  const [notes, setNotes] = useState<Notes>(() => {
    try { return read(key); } catch { return {}; }
  });
  const options = new Map<string, string>();
  if (!approximate) for (const d of week) {
    for (const l of d.lessons.filter(isScheduled)) {
      const id = [d.date, l.lesson_number, l.group_id, l.subject_id ?? l.subject_name].join("/");
      const label = d.date.split("-").reverse().join(".") + " · №" + l.lesson_number + " · " + l.subject_name;
      options.set(id, label + (kind === "teacher" && l.group_name ? " · " + l.group_name : ""));
    }
  }
  for (const [id, note] of Object.entries(notes)) if (!options.has(id)) options.set(id, note.label);
  const [selected, setSelected] = useState(() => Array.from(options.keys()).find(id => id.startsWith(day.date)) || options.keys().next().value || "");
  const [text, setText] = useState(notes[selected]?.text || "");
  const [message, setMessage] = useState("");
  const saved = notes[selected]?.text || "";
  const dirty = saved !== text;

  function save(remove: boolean) {
    if (!selected || !options.has(selected)) return;
    if (remove && !confirm("Видалити нотатку до цієї пари?")) return;
    try {
      const current = read(key);
      if ((current[selected]?.text || "") !== saved) {
        setMessage("Нотатка змінилася в іншій вкладці. Скопіюйте свій текст і відкрийте нотатки знову.");
        return;
      }
      if (remove) delete current[selected];
      else current[selected] = { label: options.get(selected)!, text: text.trim() };
      localStorage.setItem(key, JSON.stringify(current));
      setNotes(current);
      setText(current[selected]?.text || "");
      setMessage(remove ? "Видалено" : "Збережено на пристрої");
    } catch { setMessage("Не вдалося зберегти нотатку. Перевірте доступ до сховища браузера."); }
  }

  if (!options.size) return <p>На цьому тижні немає доступних пар для нотаток.</p>;
  return <div className="space-y-3 text-sm">
    <p className="text-xs text-sys-text-secondary">Нотатки зберігаються тільки в цьому профілі браузера. На спільному пристрої їх можуть бачити інші користувачі цього профілю.</p>
    <label className="block">Пара
      <select className="form-control mt-1 w-full min-h-11 px-2" value={selected} onChange={e => {
        if (dirty && !confirm("Перейти до іншої пари без збереження?")) return;
        setSelected(e.target.value);
        setText(notes[e.target.value]?.text || "");
        setMessage("");
      }}>
        {Array.from(options, ([id, label]) => <option key={id} value={id}>{notes[id] ? "● " : ""}{label}</option>)}
      </select>
    </label>
    <textarea aria-label="Особиста нотатка" value={text} onChange={e => { setText(e.target.value); setMessage(""); }}
      rows={5} maxLength={3000} placeholder="Що важливо запам’ятати…" className="form-control block w-full resize-y p-3 text-base" />
    <div className="flex items-center gap-3">
      <button type="button" disabled={!dirty || !text.trim()} onClick={() => save(false)}
        className="min-h-11 rounded-xl bg-sys-accentSolid px-4 font-bold text-sys-onAccent disabled:opacity-50">Зберегти нотатку</button>
      {saved && <button type="button" className="min-h-11 px-2 text-sys-status-dangerText" onClick={() => save(true)}>Видалити</button>}
    </div>
    <p role="status">{message}</p>
  </div>;
}
