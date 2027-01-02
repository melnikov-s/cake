import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useStore } from "r-state-tree/react";
import { IconButton } from "@/components/ui/icon-button";
import { ChevronIcon, CloseIcon } from "@/components/ui/icons";
import { swipeHandlers, type SwipeDirection } from "@/lib/swipe";
import { cn } from "@/lib/utils";
import { FullscreenSurfaceStore } from "../stores/FullscreenSurfaceStore";
import { WorkspaceChatLayout } from "./workspace-chat-layout";
import { FullscreenTranscriptContext } from "./fullscreen-transcript-context";
import { FullscreenViewportContext } from "./fullscreen-viewport-context";

/** The way to the other files of the same type in the conversation. */
export interface FullscreenNavigation {
  /** What the files are, such as "image". */
  readonly noun: string;
  readonly position?: { readonly number: number; readonly total: number };
  readonly previous: boolean;
  readonly next: boolean;
  /** This is not the file that was opened. */
  readonly moved: boolean;
  go(direction: SwipeDirection): void;
}

function NavigationButton({
  direction,
  navigation,
  reader,
}: {
  direction: SwipeDirection;
  navigation: FullscreenNavigation;
  reader: boolean;
}) {
  const previous = direction === "previous";
  return (
    <IconButton
      ariaLabel={`${previous ? "Previous" : "Next"} ${navigation.noun}`}
      // It keeps the focus at the first and last file, where a disabled button would drop it.
      aria-disabled={!navigation[direction]}
      className={cn(
        "absolute top-1/2 size-9 -translate-y-1/2 rounded-full bg-background/80 shadow-xs ring-1 ring-border/65 backdrop-blur-sm aria-disabled:cursor-default aria-disabled:opacity-30 phone:top-auto phone:bottom-[calc(var(--safe-bottom)+0.75rem)] phone:translate-y-0",
        // Beside the text if there is room, otherwise below it.
        reader && "@max-[58rem]:top-auto @max-[58rem]:bottom-3 @max-[58rem]:translate-y-0",
        previous ? "left-2.5" : "right-2.5",
      )}
      onClick={() => navigation[direction] && navigation.go(direction)}
    >
      <ChevronIcon className={cn("scale-150", previous ? "rotate-90" : "-rotate-90")} />
    </IconButton>
  );
}

export function FullscreenSurface({
  children,
  eyebrow,
  mode = "reader",
  navigation,
  onClose,
  title,
  toolbar,
  chatSidebar,
}: {
  children: ReactNode;
  eyebrow?: string;
  mode?: "reader" | "canvas" | "dialog";
  navigation?: FullscreenNavigation;
  onClose(): void;
  title: string;
  toolbar?: ReactNode;
  chatSidebar?: Pick<
    ComponentProps<typeof WorkspaceChatLayout>,
    | "chatSidebar"
    | "chatSidebarVisible"
    | "chatSidebarWidth"
    | "dedicatedChatSidebar"
    | "onChatSidebarWidthChange"
  >;
}) {
  const fullscreenSurfaces = useStore(FullscreenSurfaceStore);
  const transcript = useContext(FullscreenTranscriptContext);
  const viewport = useContext(FullscreenViewportContext);
  useLayoutEffect(() => transcript?.retain(), [transcript]);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const surfaceId = useRef(crypto.randomUUID()).current;
  const titleId = useId();
  onCloseRef.current = onClose;
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const swipe = useMemo(
    () => swipeHandlers((direction) => navigationRef.current?.go(direction)),
    [],
  );

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const release = fullscreenSurfaces.open(
      surfaceId,
      surface,
      () => onCloseRef.current(),
      (direction) => {
        const current = navigationRef.current;
        current?.go(direction);
        return current !== undefined;
      },
    );
    const opener = document.activeElement;
    if (!surface.contains(opener)) closeButton.current?.focus({ preventScroll: true });
    return () => {
      release();
      // Returning focus to a transcript control must not scroll the transcript.
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, [fullscreenSurfaces, surfaceId]);

  const showEyebrow =
    Boolean(eyebrow?.trim()) && eyebrow?.trim().toLowerCase() !== title.trim().toLowerCase();

  const main = (
    <main
      {...(navigation && swipe)}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-1 justify-center overflow-auto px-8 py-8 max-[620px]:px-4 max-[620px]:py-5",
        mode !== "canvas" && "phone:pb-safe-5",
        mode === "canvas" && "overflow-hidden p-0 max-[620px]:p-0 phone:pb-(--safe-bottom)",
        mode === "dialog" && "items-center p-6",
        // The last lines stay clear of the buttons below the text.
        navigation && mode === "reader" && "@max-[58rem]:pb-18 phone:pb-safe-18",
      )}
    >
      <article
        className={cn(
          "w-full max-w-3xl",
          mode === "canvas" && "h-full min-h-0 max-w-none overflow-hidden",
          mode === "dialog" && "max-w-[34rem]",
        )}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
      </article>
    </main>
  );
  const content = (
    <div
      className={cn(
        "relative flex h-full min-h-0 flex-1",
        navigation && mode === "reader" && "@container",
      )}
    >
      {main}
      {navigation && (
        <>
          <NavigationButton
            direction="previous"
            navigation={navigation}
            reader={mode === "reader"}
          />
          <NavigationButton direction="next" navigation={navigation} reader={mode === "reader"} />
        </>
      )}
    </div>
  );

  return createPortal(
    // z-45 keeps the surface above all workbench content while staying below
    // the shared z-50 overlay band, so overlays opened from within this surface
    // (e.g. a diagram's own fullscreen view) stack on top of it.
    <div
      ref={surfaceRef}
      data-slot="fullscreen-surface"
      data-transcript-selection-owner={transcript?.selectionOwnerId}
      className={cn(
        "safe-x inset-0 z-45 flex flex-col bg-background text-foreground",
        !navigation?.moved && "motion-safe:animate-fade-in",
        viewport ? "absolute" : "fixed",
        mode === "dialog" && "bg-background/85 backdrop-blur-md",
      )}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={mode === "dialog" ? onClose : undefined}
    >
      <header
        className="box-content flex h-title-bar shrink-0 items-center justify-between gap-4 border-b border-border/65 bg-background/95 pr-3.5 pl-[84px] backdrop-blur-md touch:pl-3.5 phone:h-auto phone:min-h-title-bar phone:flex-wrap phone:gap-x-1.5 phone:gap-y-0 phone:pl-3.5 [-webkit-app-region:drag]"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          {showEyebrow && (
            <span
              data-tooltip={eyebrow}
              className="max-w-[26rem] shrink-0 truncate max-[720px]:hidden phone:inline rounded-sm border border-border/70 bg-muted/60 px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
            >
              {eyebrow}
            </span>
          )}
          <h2
            id={titleId}
            className="min-w-0 truncate text-xs font-semibold tracking-tight text-foreground"
          >
            {title}
          </h2>
          {navigation?.position && (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {navigation.position.number} of {navigation.position.total}
            </span>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 [-webkit-app-region:no-drag] phone:contents *:shrink-0 [&>*:has([data-slot=widget-toolbar])]:shrink">
          {toolbar}
          {toolbar && <div className="mx-0.5 h-4 w-px shrink-0 bg-border/60" aria-hidden="true" />}
          <IconButton
            ref={closeButton}
            tooltip="Exit fullscreen"
            ariaLabel={`Exit fullscreen ${title}`}
            onClick={onClose}
          >
            <CloseIcon />
          </IconButton>
        </div>
      </header>
      {chatSidebar ? (
        <div
          className="min-h-0 flex-1"
          onMouseDown={(event) => {
            if (event.target instanceof Element && event.target.closest("aside, [role=separator]"))
              event.stopPropagation();
          }}
        >
          <WorkspaceChatLayout
            {...chatSidebar}
            className="h-full w-full"
            workspaceLabel={title}
            workspace={content}
          />
        </div>
      ) : (
        content
      )}
    </div>,
    viewport ?? document.body,
  );
}
