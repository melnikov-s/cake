import type { ReactNode } from "react";
import { useIconSize } from "./icon-size";
import rawCakeIconMarkup from "../../../assets/cake-icon.svg?raw";

const cakeIconMarkup = rawCakeIconMarkup.replace(/>\s+</g, "><").trim();

function Icon({
  children,
  size = 16,
  className,
  strokeWidth = 1.8,
}: {
  children: ReactNode;
  size?: number;
  className?: string;
  strokeWidth?: number;
}) {
  const dimension = useIconSize(size);
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={dimension}
      height={dimension}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const AudioLinesIcon = () => (
  <Icon size={14}>
    <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />
  </Icon>
);

export const AudioLinesOffIcon = () => (
  <Icon size={14}>
    <path d="M4 10v4M8 12v6M12 16v5M12 3v4M16 7v4M20 10v4M3 3l18 18" />
  </Icon>
);

export const EarIcon = () => (
  <Icon strokeWidth={1.6}>
    <path d="M6 8.5a6.5 6.5 0 0 1 13 0c0 6-6 6-6 10a3.5 3.5 0 0 1-7 0" />
    <path d="M10 8.5a2.5 2.5 0 0 1 5 0" />
  </Icon>
);

export const CountdownRingIcon = ({ progress }: { progress: number }) => (
  <svg
    aria-hidden="true"
    className="pointer-events-none absolute -inset-0.5 size-[34px] -rotate-90 text-accent"
    viewBox="0 0 32 32"
    fill="none"
  >
    <circle
      cx="16"
      cy="16"
      r="14.5"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      pathLength="1"
      strokeDasharray="1"
      strokeDashoffset={1 - progress}
    />
  </svg>
);

export const EarOffIcon = () => (
  <Icon>
    <path d="M8.2 3.6A6.5 6.5 0 0 1 19 8.5c0 1.8-.5 3-1.3 4M15.2 15.2C14 16.2 13 17.2 13 18.5a3.5 3.5 0 0 1-7 0M6 8.5c0-1 .2-1.9.6-2.7" />
    <path d="M10.4 7.1A2.5 2.5 0 0 1 15 8.5M12 12.5c0-.6.3-1.1.8-1.5M3 3l18 18" />
  </Icon>
);

export const FolderIcon = () => (
  <Icon>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z" />
  </Icon>
);
export const FolderPlusIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z" />
    <path strokeWidth={2.2} d="M12 10v6M9 13h6" />
  </Icon>
);
export const CakeIcon = () => {
  const size = useIconSize(18);
  const markup = cakeIconMarkup.replace(/(width|height)="16"/g, `$1="${size}"`);
  return <span className="contents" dangerouslySetInnerHTML={{ __html: markup }} />;
};
export const PlusIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);
export const LiftVeilIcon = () => (
  <Icon strokeWidth={1.75}>
    <path d="M2 4h20M5 4c0 6 3.5 9.5 11 11-1.5 2.5-4 4-7 5 4 2 5.5-1.5 8.5 0 1.5.8 3 .5 3.5 0V4" />
    <path d="M11 4c0 4.5 2 8 5 11h5" />
  </Icon>
);
export const CropIcon = () => (
  <Icon>
    <path d="M6 3v15h15M3 6h15v15" />
  </Icon>
);
export const CameraIcon = () => (
  <Icon>
    <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z" />
    <circle cx="12" cy="13" r="3" />
  </Icon>
);
export const NoteIcon = () => (
  <Icon>
    <path d="M6 3h12a2 2 0 0 1 2 2v10l-6 6H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM14 21v-4a2 2 0 0 1 2-2h4M8 8h8m-8 4h5" />
  </Icon>
);
export const CaptureArrowIcon = () => (
  <Icon>
    <path d="M5 19 19 5M9 5h10v10" />
  </Icon>
);
export const PaperclipIcon = () => (
  <Icon size={12}>
    <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l10-10a4 4 0 0 1 5.66 5.66l-10 10a2 2 0 0 1-2.83-2.83l9.19-9.19" />
  </Icon>
);
export const ReplyIcon = () => (
  <Icon size={12}>
    <path d="m9 5-6 6 6 6M3 11h10a7 7 0 0 1 7 7v1" />
  </Icon>
);
export const EraserIcon = () => (
  <Icon>
    <path d="m4 16-1-1a2 2 0 0 1 0-3l9-9a2 2 0 0 1 3 0l6 6a2 2 0 0 1 0 3l-8 8H8l-4-4Zm3-8 9 9m-4 3h9" />
  </Icon>
);
export const MoveIcon = () => (
  <Icon>
    <path d="M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3" />
  </Icon>
);
export const HandIcon = () => (
  <Icon>
    <path d="M7 12V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-12 5l-5-7a1.6 1.6 0 0 1 2.5-2L7 14z" />
  </Icon>
);
export const UndoIcon = () => (
  <Icon>
    <path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12" />
  </Icon>
);
export const CaptureDisplayIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="13" rx="2" />
    <path d="M8 21h8M12 17v4m-4-11 3 3 5-5" />
  </Icon>
);
export const PinIcon = ({ pinned = false }: { pinned?: boolean }) => (
  <Icon size={16}>
    <path d="M14 3l7 7-3 1-4 5 .5 3.5-10-10L8 10l5-4z" fill={pinned ? "currentColor" : "none"} />
    <path d="m9.5 14.5-6 6" />
  </Icon>
);
export const GripIcon = () => (
  <Icon size={14}>
    <circle cx="8" cy="6" r="1" fill="currentColor" stroke="none" />
    <circle cx="16" cy="6" r="1" fill="currentColor" stroke="none" />
    <circle cx="8" cy="12" r="1" fill="currentColor" stroke="none" />
    <circle cx="16" cy="12" r="1" fill="currentColor" stroke="none" />
    <circle cx="8" cy="18" r="1" fill="currentColor" stroke="none" />
    <circle cx="16" cy="18" r="1" fill="currentColor" stroke="none" />
  </Icon>
);
export const ExpandIcon = ({ size = 15, strokeWidth }: { size?: number; strokeWidth?: number }) => (
  <Icon size={size} strokeWidth={strokeWidth}>
    <path d="M9 4H4v5M15 4h5v5M20 15v5h-5M4 15v5h5" />
  </Icon>
);
export const OpenInWindowIcon = ({ size = 15 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M10 5H5.5A1.5 1.5 0 0 0 4 6.5v12A1.5 1.5 0 0 0 5.5 20h12a1.5 1.5 0 0 0 1.5-1.5V14M14 4h6v6M20 4l-8.5 8.5" />
  </Icon>
);
export const ZoomInIcon = () => (
  <Icon>
    <circle cx="10" cy="10" r="6" />
    <path d="m15 15 5 5M7 10h6M10 7v6" />
  </Icon>
);
export const ZoomOutIcon = () => (
  <Icon>
    <circle cx="10" cy="10" r="6" />
    <path d="m15 15 5 5M7 10h6" />
  </Icon>
);
export const ResetZoomIcon = () => (
  <Icon>
    <path d="M3 10a9 9 0 1 1 2 8M3 4v6h6" />
  </Icon>
);
export const LightningIcon = ({ size = 13 }: { size?: number }) => (
  <svg
    aria-hidden="true"
    width={useIconSize(size)}
    height={useIconSize(size)}
    viewBox="0 0 24 24"
    fill="currentColor"
  >
    <path d="M13.4 2 4 13.1h6.6L9.7 22 20 9.7h-6.8L13.4 2Z" />
  </svg>
);
export const BranchIcon = () => (
  <svg
    width={useIconSize(14)}
    height={useIconSize(14)}
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="4" cy="3.5" r="1.8" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="4" cy="12.5" r="1.8" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="12" cy="5" r="1.8" stroke="currentColor" strokeWidth="1.4" />
    <path d="M4 5.3v5.4M12 6.8c0 2.5-2.5 3.2-5.5 3.6" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);
export const PullRequestIcon = () => (
  <Icon size={14} strokeWidth={1.8}>
    <circle cx="6" cy="5" r="2" />
    <circle cx="18" cy="19" r="2" />
    <path d="M6 7v10M18 17v-5a4 4 0 0 0-4-4h-3" />
    <path d="m13 5-3 3 3 3" />
  </Icon>
);
export const RebaseIcon = () => (
  <Icon size={15}>
    <circle cx="5" cy="5" r="2" />
    <circle cx="5" cy="19" r="2" />
    <path d="M5 7v10M11 8h9M17 5l3 3-3 3M20 16h-9M14 13l-3 3 3 3" />
  </Icon>
);
export const MergeIcon = () => (
  <Icon size={15}>
    <circle cx="6" cy="5" r="2" />
    <circle cx="18" cy="5" r="2" />
    <circle cx="12" cy="19" r="2" />
    <path d="M6 7v3c0 3 6 3 6 7M18 7v3c0 3-6 3-6 7" />
  </Icon>
);
export const MergeQueueIcon = () => (
  <Icon size={15}>
    <path d="M4 6h15M4 12h15M4 18h7M18 15v6M15 18h6" />
  </Icon>
);
export const MergeResolveIcon = () => (
  <Icon size={15}>
    <circle cx="5" cy="5" r="2" />
    <circle cx="14" cy="5" r="2" />
    <path d="M5 7v2.5c0 3 4.5 3 4.5 6M14 7v2.5c0 2-2 2.7-4.5 4" />
    <path d="m12 18 2.2 2.2L20 14.5" />
  </Icon>
);
export const UserIcon = () => (
  <Icon>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21v-2a8 8 0 0 1 16 0v2" />
  </Icon>
);

export const BotIcon = () => (
  <Icon>
    <rect x="4" y="7" width="16" height="13" rx="3" />
    <path d="M12 3v4M1 12v4M23 12v4M9 16h6" />
    <circle cx="8.5" cy="12" r=".75" fill="currentColor" />
    <circle cx="15.5" cy="12" r=".75" fill="currentColor" />
  </Icon>
);
export const ChatIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M20 15a3 3 0 0 1-3 3H8l-5 3 1.7-5.1A7 7 0 0 1 4 13V8a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z" />
  </Icon>
);
/** A conversation with a panel beside it: the side chats of a chat. */
/** A message that waits until it may go out. */
export const HeldMessageIcon = () => (
  <Icon>
    <path d="M20 15a3 3 0 0 1-3 3H9l-5 3V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3Z" />
    <path d="M10 8.5v5M14 8.5v5" />
  </Icon>
);

export const SideChatIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M20 15a3 3 0 0 1-3 3H8l-5 3 1.7-5.1A7 7 0 0 1 4 13V8a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z" />
    <path d="M14 5v13" />
  </Icon>
);
/** Checked list: the To-dos tab. */
export const TodoIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="m3.5 6.5 1.75 1.75L8.5 5M3.5 16.5l1.75 1.75L8.5 15M12 7h8.5M12 12h8.5M12 17h8.5" />
  </Icon>
);
/** Overlapping conversations: the Sessions tab. */
export const SessionsIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M14 10a2 2 0 0 1-2 2H7l-4 3V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2z" />
    <path d="M17.5 8H19a2 2 0 0 1 2 2v11l-4-3h-5a2 2 0 0 1-2-2v-1" />
  </Icon>
);
/** Generic widget, for widget tabs without an icon of their own. */
export const WidgetIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
  </Icon>
);
export const AnnotationIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M19 15a3 3 0 0 1-3 3H8l-4 2 1.2-4A5 5 0 0 1 5 14V8a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3z" />
    <path d="M9 9h6M9 13h4" />
  </Icon>
);
export const CopyIcon = () => (
  <Icon size={12}>
    <rect x="8" y="8" width="11" height="11" rx="2" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  </Icon>
);
export const LinkIcon = ({ className }: { className?: string }) => (
  <Icon size={15} className={className}>
    <path d="M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
  </Icon>
);
export const ForkIcon = () => (
  <Icon size={15}>
    <circle cx="6" cy="5" r="2" />
    <circle cx="18" cy="5" r="2" />
    <circle cx="12" cy="19" r="2" />
    <path d="M6 7v2a4 4 0 0 0 4 4h2M18 7v2a4 4 0 0 1-4 4h-2v4" />
  </Icon>
);
export const CircleIcon = () => (
  <Icon size={15}>
    <circle cx="12" cy="12" r="8" />
  </Icon>
);
export const CheckIcon = () => (
  <Icon size={15}>
    <path d="m5 12 4 4L19 6" />
  </Icon>
);
export const CautionIcon = ({ size = 15 }: { size?: number }) => (
  <Icon size={size} strokeWidth={2}>
    <path d="M10.3 3.6 2.5 17.1A2 2 0 0 0 4.2 20h15.6a2 2 0 0 0 1.7-2.9L13.7 3.6a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9v4M12 17h.01" />
  </Icon>
);
export const InfoIcon = () => (
  <Icon size={13}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 7.75h.01" />
  </Icon>
);
export const EditIcon = () => (
  <Icon size={13} strokeWidth={2}>
    <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
  </Icon>
);
/** Starts a new session from existing content; `PlusIcon` starts an empty one. */
export const NewSessionIcon = () => (
  <Icon>
    <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
    <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" />
  </Icon>
);
export const RemoveIcon = () => (
  <Icon size={13} strokeWidth={2}>
    <path d="M18 6 6 18M6 6l12 12" />
  </Icon>
);
export const TrashIcon = ({ size = 15 }: { size?: number } = {}) => (
  <Icon size={size}>
    <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </Icon>
);
export const ArrowDownIcon = () => (
  <Icon>
    <path d="M12 5v14m-7-7 7 7 7-7" />
  </Icon>
);
export const ArrowLeftIcon = () => (
  <Icon>
    <path d="m12 19-7-7 7-7M5 12h14" />
  </Icon>
);
export const BackIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="m15 18-6-6 6-6" />
  </Icon>
);
export const ForwardIcon = () => (
  <Icon>
    <path d="m9 18 6-6-6-6" />
  </Icon>
);
export const ReloadIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M20 6v5h-5" />
    <path d="M18.5 15a7 7 0 1 1-1-8.5L20 11" />
  </Icon>
);
export const UpdateIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 16V8m-3.5 3.5L12 8l3.5 3.5" />
  </Icon>
);
export const NetworkIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M2 8.8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8.5 15.5a5.5 5.5 0 0 1 7 0" />
    <circle cx="12" cy="19" r="1" fill="currentColor" stroke="none" />
  </Icon>
);
export const BrowserIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </Icon>
);
export const HomeIcon = () => (
  <Icon>
    <path d="m3.5 11 8.5-7 8.5 7M6 9.5V20h12V9.5M10 20v-5.5h4V20" />
  </Icon>
);
export const StarIcon = ({ filled = false }: { filled?: boolean }) => (
  <Icon>
    <path
      fill={filled ? "currentColor" : "none"}
      d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"
    />
  </Icon>
);
export const CloudIcon = () => (
  <Icon>
    <path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.78A6 6 0 0 0 4.5 12.5 3.25 3.25 0 0 0 6.75 19Z" />
  </Icon>
);
/** Exclamation in a circle: an opened Needs attention item. */
export const AttentionIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5M12 16.5h.01" />
  </Icon>
);
/** Inbox tray: an update Cake delivered on its own. */
export const InboxIcon = () => (
  <Icon>
    <path d="M3 13h5l1.5 3h5l1.5-3h5" />
    <path d="M5.5 5h13L21 13v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5z" />
  </Icon>
);
export const ContextIcon = () => (
  <Icon>
    <path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5" />
  </Icon>
);
export const GaugeIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M5.6 19a9 9 0 1 1 12.8 0M12 13l4-4" />
    <circle cx="12" cy="13" r="1" />
  </Icon>
);
export const ContextRingIcon = ({
  percent,
  strokeClassName = "stroke-accent",
}: {
  percent: number;
  strokeClassName?: string;
}) => (
  <svg
    aria-hidden="true"
    className="size-3.5 shrink-0 overflow-visible"
    viewBox="0 0 16 16"
    fill="none"
  >
    <circle
      className="stroke-muted-foreground/30"
      cx="8"
      cy="8"
      r="6"
      strokeWidth="2"
      pathLength={100}
    />
    <circle
      className={`origin-center -rotate-90 ${strokeClassName}`}
      cx="8"
      cy="8"
      r="6"
      strokeWidth="2"
      strokeLinecap="round"
      pathLength={100}
      strokeDasharray={`${Math.max(0, Math.min(100, percent))} 100`}
    />
  </svg>
);
export const InspectIcon = () => (
  <Icon>
    <path d="M5 4h6M5 4v6M19 20h-6M19 20v-6" />
    <path d="m8 8 8 4-4 2-2 4z" />
  </Icon>
);
export const SidebarIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <rect x="3.5" y="4" width="17" height="16" rx="3" />
    <path d="M9 4v16" />
  </Icon>
);
export const MenuIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </Icon>
);
export const ChatSidebarIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <rect x="3.5" y="4" width="17" height="16" rx="3" />
    <path d="M15 4v16" />
  </Icon>
);
export const ChevronIcon = ({ className }: { className?: string }) => (
  <Icon size={13} className={className}>
    <path d="m8 10 4 4 4-4" />
  </Icon>
);
export const ChevronDownIcon = ({ size = 14 }: { size?: number }) => (
  <Icon size={size} strokeWidth={2}>
    <path d="m6 9 6 6 6-6" />
  </Icon>
);
export const MarkdownIcon = () => (
  <svg
    aria-hidden="true"
    width={useIconSize(18)}
    height={useIconSize(16)}
    viewBox="0 0 18 16"
    fill="currentColor"
  >
    <path d="M1 3.25A1.25 1.25 0 0 1 2.25 2h13.5A1.25 1.25 0 0 1 17 3.25v9.5A1.25 1.25 0 0 1 15.75 14H2.25A1.25 1.25 0 0 1 1 12.75zm2 2v5.5h1.5V7.5L6 9.35 7.5 7.5v3.25H9v-5.5H7.5L6 7.2 4.5 5.25zm8 0v3h-1.5L12.75 11l3.25-2.75h-1.5v-3z" />
  </svg>
);
export const ArtifactIcon = ({ size = 15 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M7 3.5h7l4 4V20H7z" />
    <path d="M14 3.5V8h4M10 12h5M10 15h5" />
  </Icon>
);
export const MicrophoneIcon = () => (
  <Icon>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
  </Icon>
);
export const SpeakerIcon = () => (
  <Icon>
    <path d="M11 5 6.5 9H3v6h3.5L11 19zM15 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" />
  </Icon>
);
export const SpeakerOffIcon = () => (
  <Icon>
    <path d="M11 5 6.5 9H3v6h3.5L11 19zM15.5 9.5l5 5m0-5-5 5" />
  </Icon>
);
export const SendIcon = () => (
  <Icon>
    <path d="m5 12 7-7 7 7M12 19V5" />
  </Icon>
);
export const ClockIcon = () => (
  <Icon size={13} strokeWidth={2}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Icon>
);
/** Goes on up to a line and stops there. */
export const UntilIcon = () => (
  <Icon size={13} strokeWidth={2}>
    <path d="M3 12h13m-5-5 5 5-5 5M21 5v14" />
  </Icon>
);
export const RepeatIcon = ({ size = 13 }: { size?: number } = {}) => (
  <Icon size={size} strokeWidth={2}>
    <path d="m17 2 4 4-4 4" />
    <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
    <path d="m7 22-4-4 4-4" />
    <path d="M21 13v1a4 4 0 0 1-4 4H3" />
  </Icon>
);
export const PlayIcon = () => (
  <Icon>
    <path d="M8 5.5v13l11-6.5z" fill="currentColor" strokeLinejoin="round" />
  </Icon>
);
export const PauseIcon = () => (
  <Icon>
    <path d="M9 6v12m6-12v12" strokeWidth="2.5" />
  </Icon>
);
export const StopIcon = () => (
  <Icon>
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
  </Icon>
);
export const StopAfterStepIcon = () => (
  <Icon>
    <path d="M4 12h9m-3.5-3.5L13 12l-3.5 3.5M19 6v12" />
  </Icon>
);
export const CloseIcon = ({
  size = 20,
  strokeWidth = 1.8,
}: {
  size?: number;
  strokeWidth?: number;
}) => (
  <Icon size={size} strokeWidth={strokeWidth}>
    <path d="m6 6 12 12M18 6 6 18" />
  </Icon>
);
export const ResolveIcon = () => (
  <Icon size={14}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="m8.5 12 2.25 2.25L15.8 9.2" />
  </Icon>
);
export const RestoreIcon = () => (
  <Icon size={14}>
    <path d="M4.5 9A8 8 0 1 1 4 14" />
    <path d="M4.5 4.5V9H9" />
  </Icon>
);
export const SettingsIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06-2.83 2.83-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21h-4v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06-2.83-2.83.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3v-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06 2.83-2.83.06.06A1.65 1.65 0 0 0 9 4.68h.08a1.65 1.65 0 0 0 1-1.51V3h4v.09A1.65 1.65 0 0 0 15 4.6a1.65 1.65 0 0 0 1.82-.33l.06-.06 2.83 2.83-.06.06A1.65 1.65 0 0 0 19.32 9v.08a1.65 1.65 0 0 0 1.51 1H21v4h-.09A1.65 1.65 0 0 0 19.4 15z" />
  </Icon>
);
export const TerminalIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <rect x="3.5" y="4" width="17" height="16" rx="3" />
    <path d="m7.5 9 3 3-3 3M13 15h3.5" />
  </Icon>
);
export const VsCodeIcon = () => (
  <svg
    aria-hidden="true"
    width={useIconSize(16)}
    height={useIconSize(16)}
    viewBox="0 0 24 24"
    fill="currentColor"
  >
    <path d="M17.5 2.3 9.2 10 4.4 6.3 2 7.7v8.6l2.4 1.4 4.8-3.7 8.3 7.7 4.5-2.2v-15zM4.7 14.5v-5l2.9 2.5zm12.6 2.2L11.1 12l6.2-4.7z" />
  </svg>
);
export const DockBottomIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
    <path d="M4 14h16M9 17h6" />
  </Icon>
);
export const MoveTopIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
    <path d="M4 10h16M9 7h6" />
  </Icon>
);
export const TreeIcon = () => (
  <Icon size={15}>
    <circle cx="6" cy="5" r="2" />
    <circle cx="6" cy="19" r="2" />
    <path d="M6 7v10" />
    <path d="M8 5h4a2 2 0 0 1 2 2v3.5" />
    <path d="M8 19h4a2 2 0 0 0 2-2v-3.5" />
  </Icon>
);
/** An electric spark: rays from one point. */
export const SparkIcon = () => (
  <Icon size={14}>
    <path d="M12 3v5M12 16v5M3 12h5M16 12h5M5.75 5.75 9 9M15 15l3.25 3.25M18.25 5.75 15 9M9 15l-3.25 3.25" />
  </Icon>
);
/** A worker started by another agent. */
export const SubagentIcon = () => (
  <Icon size={14}>
    <path d="M5 4v8.5a4 4 0 0 0 4 4h3" />
    <circle cx="16" cy="16.5" r="4" />
  </Icon>
);
export const SkillIcon = () => (
  <Icon size={14}>
    <path d="M12 6.5C9.75 5 7 4.5 3.5 5v13c3.5-.5 6.25 0 8.5 1.5 2.25-1.5 5-2 8.5-1.5V5c-3.5-.5-6.25 0-8.5 1.5ZM12 6.5v13" />
  </Icon>
);
export const FileIcon = () => (
  <Icon size={14}>
    <path d="M6 3h8l4 4v14H6zM14 3v5h4" />
  </Icon>
);
export const CommitIcon = () => (
  <Icon size={14}>
    <circle cx="12" cy="12" r="4" />
    <path d="M3 12h5M16 12h5" />
  </Icon>
);
export const DiffIcon = () => (
  <Icon size={14}>
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <path d="M12 4v16M7 9h3M8.5 7.5v3M14 9h3M14 15h3" />
  </Icon>
);

export const SearchIcon = ({ size = 14, className }: { size?: number; className?: string }) => (
  <Icon size={size} className={className}>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </Icon>
);

export const MoreIcon = ({ size = 16, className }: { size?: number; className?: string }) => (
  <Icon size={size} className={className}>
    <circle cx="6" cy="12" r="1.25" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" />
    <circle cx="18" cy="12" r="1.25" fill="currentColor" stroke="none" />
  </Icon>
);

/* Marks an integration can use; see lib/integration-icons.ts. Drawn bold to stay clear at 12px. */
export const LakeIcon = () => (
  <Icon>
    <path d="M3.5 12 9 4.5l3.5 5 2.2-2.6 5.8 5.1" />
    <path d="M3 15.8c1.5-1.3 3-1.3 4.5 0s3 1.3 4.5 0 3-1.3 4.5 0 3 1.3 4.5 0M3 20.3c1.5-1.3 3-1.3 4.5 0s3 1.3 4.5 0 3-1.3 4.5 0 3 1.3 4.5 0" />
  </Icon>
);
export const RiverIcon = () => (
  <Icon>
    <path d="M9.5 3c-6 4.5 4.5 6.5 0 11-2.6 2.6-3.6 4.5-3 7M15.5 3c-5 4.5 6 6.5 1.5 11-2.3 2.3-2.8 4.5-1.5 7" />
  </Icon>
);
export const WavesIcon = () => (
  <Icon>
    <path d="M3 7c1.5-1.7 3-1.7 4.5 0s3 1.7 4.5 0 3-1.7 4.5 0 3 1.7 4.5 0M3 12.5c1.5-1.7 3-1.7 4.5 0s3 1.7 4.5 0 3-1.7 4.5 0 3 1.7 4.5 0M3 18c1.5-1.7 3-1.7 4.5 0s3 1.7 4.5 0 3-1.7 4.5 0 3 1.7 4.5 0" />
  </Icon>
);
export const WaterIcon = () => (
  <Icon>
    <path
      fill="currentColor"
      d="M12 3c4 4.3 6.5 7.7 6.5 11.2a6.5 6.5 0 0 1-13 0C5.5 10.7 8 7.3 12 3z"
    />
  </Icon>
);
export const LeafIcon = () => (
  <Icon>
    <path d="M7 17C3.5 9.5 9 4 20 4c.5 11-5 16.5-13 13zM4 20.5 13 11" />
  </Icon>
);
export const FlaskIcon = () => (
  <Icon>
    <path d="M8.5 3h7M10 3v6.5L4.8 18.3A1.8 1.8 0 0 0 6.4 21h11.2a1.8 1.8 0 0 0 1.6-2.7L14 9.5V3M7.5 15h9" />
  </Icon>
);
/** Stands in for an integration without an icon of its own. */
export const PlugIcon = () => (
  <Icon>
    <path d="M8.5 3v5M15.5 3v5M5.5 8h13v3.5a6.5 6.5 0 0 1-13 0zM12 18v3" />
  </Icon>
);
