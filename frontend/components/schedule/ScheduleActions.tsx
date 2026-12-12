import { SearchIcon, ShareUploadIcon } from "../ui/Icons";

export type ScheduleTool = { type: "find" } | { type: "share"; date?: string };

interface Props {
  date?: string;
  onOpen: (tool: ScheduleTool) => void;
  shareOnly?: boolean;
}

const button = "inline-flex items-center justify-center gap-2 h-11 w-11 lg:h-9 lg:w-auto lg:px-3 rounded-xl border border-sys-border bg-sys-card text-xs font-semibold text-sys-text-secondary hover:border-sys-accent/50 hover:text-sys-accent transition-colors";

export function ScheduleActions({ date, onOpen, shareOnly }: Props) {
  return (
    <div className="flex shrink-0 gap-2">
      {!shareOnly && (
        <button type="button" className={button} aria-label="Пошук у розкладі тижня"
          title="Пошук у розкладі тижня" onClick={() => onOpen({ type: "find" })}>
          <SearchIcon className="size-[18px]" />
          <span className="hidden lg:inline">Знайти пару</span>
        </button>
      )}
      <button type="button" className={button} aria-label="Поділитися або додати в календар"
        title="Поділитися або додати в календар" onClick={() => onOpen({ type: "share", date })}>
        <ShareUploadIcon className="size-[18px]" />
        <span className="hidden lg:inline">Поділитися</span>
      </button>
    </div>
  );
}
