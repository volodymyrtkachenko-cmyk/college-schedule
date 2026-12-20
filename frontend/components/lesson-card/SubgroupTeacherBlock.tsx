"use client";

import React from "react";
import { Lesson } from "../../lib/api";
import { MeetingInfo } from "../../lib/lesson-card";
import { QuickJumpTarget } from "../../lib/quickJump";
import { LockedMeetingBadge, MeetingActionBadge } from "./LessonCardMeetingControls";

export type SubgroupBlockVariant = "desktop-day" | "mobile-day" | "week";

interface SecondaryItem {
  name: string;
  displayName: string;
  target: QuickJumpTarget;
}

function PersonIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-sys-text-muted shrink-0"
      aria-hidden="true"
    >
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

export function SubgroupTeacherBlock({
  variant,
  lesson,
  isTeacherView,
  isDualTeachers,
  isSingleSubgroupShown,
  singleSubgroupIdx,
  secondaryItems,
  teacherMeetings,
  row3Meetings,
  subgroupRooms,
  hasGroupAccess,
  isMeetingLiveOrSoon,
  onSubgroupToggle,
  onQuickJump,
  onLockedClick,
  onMeetingLinkClick,
}: {
  variant: SubgroupBlockVariant;
  lesson: Lesson;
  isTeacherView: boolean;
  isDualTeachers: boolean;
  isSingleSubgroupShown: boolean;
  singleSubgroupIdx: number | null;
  secondaryItems: SecondaryItem[];
  teacherMeetings: (MeetingInfo | null)[];
  row3Meetings: MeetingInfo[];
  subgroupRooms: [string | null, string | null];
  hasGroupAccess: boolean;
  isMeetingLiveOrSoon: boolean;
  onSubgroupToggle: (target: 1 | 2 | "all") => void;
  onQuickJump?: (target: QuickJumpTarget) => void;
  onLockedClick: (e?: React.MouseEvent) => void;
  onMeetingLinkClick: (e: React.MouseEvent<HTMLAnchorElement>, m: MeetingInfo) => void;
}) {
  const isWeek = variant === "week";

  if (isDualTeachers) {
    return (
      <div className={`flex min-w-0 flex-col gap-1 ${isSingleSubgroupShown ? "max-w-full" : "w-full"}`}>
        {secondaryItems.map((item, idx) => {
          if (singleSubgroupIdx !== null && singleSubgroupIdx !== idx) return null;
          const subNum = idx === 0 ? 1 : 2;
          const ownMeeting = teacherMeetings[idx];
          const ownRoom = subgroupRooms[idx];
          // Імʼя кнопки починається з видимого тексту «N підгр.» (WCAG 2.5.3 «Label in Name»).
          const label = isSingleSubgroupShown
            ? `${subNum} підгр. — ваша підгрупа, натисніть, щоб показати обидві`
            : `${subNum} підгр. — показати лише цю підгрупу`;
          return (
            <div key={subNum} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-sys-text-secondary">
              {/* flex-wrap: довге прізвище (подвійне) переноситься під мітку підгрупи, а не рветься посеред слова. */}
              <div className="flex min-w-0 flex-[1_1_8rem] flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onSubgroupToggle(isSingleSubgroupShown ? "all" : subNum);
                  }}
                  title={label}
                  aria-label={label}
                  aria-pressed={isSingleSubgroupShown}
                  className={`inline-flex shrink-0 items-center justify-center rounded-md border px-1.5 font-semibold transition-colors hover:border-sys-accent/40 hover:text-sys-accent ${isWeek ? "min-h-6 text-[11px]" : "min-h-8 sm:min-h-7"} ${
                    isSingleSubgroupShown ? "border-sys-accent/35 bg-sys-accent/10 text-sys-accent" : "border-sys-border bg-sys-bg/80"
                  }`}
                >
                  {subNum} підгр.{isSingleSubgroupShown && <span aria-hidden="true" className="ml-1">×</span>}
                </button>
                {onQuickJump ? (
                  <button type="button" title={item.displayName}
                    onClick={(e) => { e.stopPropagation(); onQuickJump(item.target); }}
                    className={`min-w-0 text-left font-medium leading-snug [overflow-wrap:anywhere] hover:text-sys-accent hover:underline ${isWeek ? "" : "sm:text-sm"}`}>
                    {item.displayName}
                  </button>
                ) : (
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{item.displayName}</span>
                )}
              </div>
              {!isSingleSubgroupShown && (ownMeeting ? (
                <MeetingActionBadge
                  meeting={ownMeeting}
                  variant={isWeek ? "dual-week" : "dual-compact"}
                  hasGroupAccess={hasGroupAccess}
                  isLiveOrSoon={isMeetingLiveOrSoon}
                  onLockedClick={onLockedClick}
                  onLinkClick={onMeetingLinkClick}
                />
              ) : !hasGroupAccess && !ownRoom && (lesson.has_protected_link || lesson.is_online) ? (
                <LockedMeetingBadge size={isWeek ? "tiny" : "compact"} onClick={onLockedClick} />
              ) : ownRoom ? (
                <span className="max-w-full font-semibold text-sys-text-primary [overflow-wrap:anywhere]">ауд. {ownRoom}</span>
              ) : null)}
            </div>
          );
        })}

        {!isSingleSubgroupShown && variant === "mobile-day" && row3Meetings[0] && (
          <div className="flex justify-end w-full pt-0.5">
            <MeetingActionBadge
              meeting={row3Meetings[0]}
              variant="dual-compact"
              hasGroupAccess={hasGroupAccess}
              isLiveOrSoon={isMeetingLiveOrSoon}
              onLockedClick={onLockedClick}
              onLinkClick={onMeetingLinkClick}
            />
          </div>
        )}
      </div>
    );
  }

  if (secondaryItems.length === 0) return null;

  if (variant === "mobile-day") {
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-sys-text-secondary">
        {isTeacherView && (
          <span className="text-sys-text-muted">
            {secondaryItems.length > 1 ? "Групи: " : "Група: "}
          </span>
        )}
        {secondaryItems.map((item, idx) => (
          <span key={`${item.name}-${idx}`} className="inline-flex min-w-0 max-w-full items-center">
            {idx > 0 && <span className="text-sys-text-muted mr-1"> / </span>}
            {onQuickJump ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onQuickJump(item.target);
                }}
                className="text-left py-0.5 [overflow-wrap:anywhere] font-medium text-sys-text-secondary hover:text-sys-accent active:text-sys-accent active:scale-95 transition-colors duration-fast ease-smooth focus:outline-none underline-offset-2 hover:underline"
                title={item.displayName}
              >
                {item.displayName}
              </button>
            ) : (
              <span>{item.displayName}</span>
            )}
          </span>
        ))}
      </div>
    );
  }

  if (isWeek) {
    return (
      <div className="text-xs text-sys-text-secondary [overflow-wrap:anywhere]">
        {isTeacherView && (
          <span className="text-sys-text-muted">
            {secondaryItems.length > 1 ? "Групи: " : "Група: "}
          </span>
        )}
        {secondaryItems.map((item, idx) => (
          <span key={`${item.name}-${idx}`}>
            {idx > 0 && <span className="text-sys-text-muted"> / </span>}
            {onQuickJump ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onQuickJump(item.target);
                }}
                className="text-left font-medium text-sys-text-secondary no-underline underline-offset-2 hover:text-sys-accent hover:underline focus:outline-none"
              >
                {item.displayName}
              </button>
            ) : (
              <span>{item.displayName}</span>
            )}
          </span>
        ))}
      </div>
    );
  }

  return (
    <>
      <PersonIcon size={13} />
      {secondaryItems.map((item, idx) => (
        <span key={idx}>
          {idx > 0 && <span className="text-sys-text-muted"> / </span>}
          {onQuickJump ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onQuickJump(item.target);
              }}
              className="hover:text-sys-accent hover:underline focus:outline-none"
            >
              {item.displayName}
            </button>
          ) : (
            <span>{item.displayName}</span>
          )}
        </span>
      ))}
    </>
  );
}
