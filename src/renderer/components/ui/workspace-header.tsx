import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/** Native chrome lives in the shell; tool layouts report their primary pane for alignment. */
export const WorkspaceChromeContext = createContext<
  | {
      mode: HTMLElement | null;
      actions: HTMLElement | null;
      projectIdentityInTitleBar?: boolean;
      setToolPane?(pane: HTMLElement | null): void;
    }
  | undefined
>(undefined);

export function WorkspaceModeSlot({ children }: { children: ReactNode }) {
  const target = useContext(WorkspaceChromeContext)?.mode;
  return target === undefined ? children : target ? createPortal(children, target) : null;
}

/** Conversation actions use the shell's title bar independently of the pane's title. */
export function WorkspaceActions({
  compact = false,
  children,
}: {
  compact?: boolean;
  children: ReactNode;
}) {
  const chrome = useContext(WorkspaceChromeContext);
  const actions = (
    <div
      data-slot="workspace-actions"
      className={cn(
        "flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [app-region:no-drag]",
        (!chrome || compact) && "max-w-[70%] shrink-0",
      )}
    >
      {children}
    </div>
  );
  return compact || !chrome ? actions : chrome.actions && createPortal(actions, chrome.actions);
}

export function WorkspaceHeader({
  title,
  titleLeading,
  compact = false,
  projectFallback = false,
  children,
}: {
  title: ReactNode;
  titleLeading?: ReactNode;
  compact?: boolean;
  /** Tool breadcrumb displayed only where the shell does not show the project. */
  projectFallback?: boolean;
  children: ReactNode;
}) {
  const chrome = useContext(WorkspaceChromeContext);
  if (projectFallback && chrome?.projectIdentityInTitleBar) {
    return <WorkspaceActions>{children}</WorkspaceActions>;
  }
  return (
    <header
      data-slot="workspace-header"
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-2 overflow-hidden border-b border-hairline-subtle",
        compact ? "box-content h-title-bar gap-3 px-5 [app-region:drag]" : "h-11 px-3.5",
      )}
    >
      {titleLeading}
      <div data-slot="workspace-title" className="flex h-full min-w-0 flex-1 items-center">
        {title}
      </div>
      <WorkspaceActions compact={compact}>{children}</WorkspaceActions>
    </header>
  );
}
