import { SearchIcon, ShareUploadIcon } from "../ui/Icons";

export type ScheduleTool = { type: "find" } | { type: "share"; date?: string };

interface Props {
  date?: string;
  onOpen: (tool: ScheduleTool) => void;
  shareOnly?: boolean;
  children?: React.ReactNode;
}

const button = "inline-flex items-center justify-center size-11 rounded-xl text-sys-text-secondary hover:bg-sys-accent/10 hover:text-sys-accent transition-colors";

export function ScheduleActions({ date, onOpen, shareOnly, children }: Props) {
  return (
    <div className="flex shrink-0 items-center">
      {!shareOnly && (
        <button type="button" className={button} aria-label="Пошук у розкладі тижня"
          title="Пошук у розкладі тижня · Ctrl/⌘ + Shift + K" aria-keyshortcuts="Control+Shift+K Meta+Shift+K" onClick={() => onOpen({ type: "find" })}>
          <SearchIcon className="size-[19px]" />
        </button>
      )}
      {children || (
        <button type="button" className={button} aria-label="Поділитися або додати в календар"
          title="Поділитися або додати в календар" onClick={() => onOpen({ type: "share", date })}>
          <ShareUploadIcon className="size-[18px]" />
        </button>
      )}
    </div>
  );
}
