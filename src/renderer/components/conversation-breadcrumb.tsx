import { Fragment } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import type { ConversationNavigationTarget } from "../lib/conversation-navigation-tree";
import { Avatar } from "./ui/avatar";
import { Button } from "./ui/button";
import { SessionPurposeIndicator } from "./ui/session-purpose-indicator";
import { cn } from "../lib/utils";
import { describedTooltip } from "./ui/tooltip";

/** The project artwork and name always link back to Project Chat. */
const ProjectConversationLink = observer(function ProjectConversationLink({
  projectPath,
  current,
  className,
}: {
  projectPath: string;
  current?: boolean;
  className?: string;
}) {
  const root = useStore(RootStore);
  const name = root.projectCatalogStore.nameForPath(projectPath);
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn(
        "h-6 touch:min-h-11 justify-start gap-2 px-1 text-xs font-normal text-muted-foreground transition-colors [app-region:no-drag]",
        className,
      )}
      {...describedTooltip(projectPath)}
      aria-current={current ? "page" : undefined}
      onClick={() => void root.navigationStore.openProjectChat(projectPath)}
    >
      <Avatar
        kind="project"
        seed={name}
        customIcon={root.projectCatalogStore.find(projectPath)?.settings?.icon}
        className="size-[18px]"
        aria-hidden="true"
      />
      <span className="truncate">{name}</span>
    </Button>
  );
});

/** The first step of a breadcrumb: a Project Chat, or Cake Chat without a project. */
export const ConversationHomeLink = observer(function ConversationHomeLink({
  projectPath,
  current = false,
  shrink,
  className,
}: {
  projectPath: string | undefined;
  current?: boolean;
  /** Give up the project name before the conversation title, retaining the artwork. */
  shrink: boolean;
  className?: string;
}) {
  const root = useStore(RootStore);
  if (projectPath)
    return (
      <ProjectConversationLink
        projectPath={projectPath}
        current={current}
        className={cn(
          shrink
            ? "min-w-[26px] max-w-full shrink-[1000] phone:min-w-11 phone:px-[13px]"
            : "min-w-0 max-w-full shrink-0",
          className,
        )}
      />
    );
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn(
        "h-6 touch:min-h-11 shrink-0 px-1 text-xs font-normal text-muted-foreground [app-region:no-drag]",
        className,
      )}
      aria-current={current ? "page" : undefined}
      onClick={() => {
        root.appShellStore.recordConversationInteraction({
          kind: "cake-chat",
          sessionId: CAKE_CHAT_SESSION_ID,
        });
        void root.navigationStore.openGlobalChat();
      }}
    >
      <span className="truncate">Cake Chat</span>
    </Button>
  );
});

/** Persistent, navigable ownership lineage; grouping never claims Session Family ancestry. */
export const ConversationBreadcrumb = observer(function ConversationBreadcrumb({
  sessionId,
  target,
  owningProjectPath,
}: {
  sessionId: string;
  /** Names exactly this conversation. Omit to follow the selected secondary chat. */
  target?: ConversationNavigationTarget;
  owningProjectPath?: string;
}) {
  const root = useStore(RootStore);
  const navigator = root.conversationNavigatorStore;
  const currentTitle = root.sessionRegistry.forkPreviewTitle(sessionId);
  const chat = isCakeChatSessionId(sessionId)
    ? root.cakeChatCollectionStore.summaries.find((summary) => summary.sessionId === sessionId)
    : undefined;
  const projectPath =
    owningProjectPath ?? navigator.projectPathForSession(sessionId) ?? chat?.projectPath;
  const lineage = (
    target ? navigator.lineageForTarget(target) : navigator.lineageFor(sessionId)
  ).filter(
    (node) =>
      node.relationship !== "home" &&
      (node.target.kind !== "cake-chat" || node.target.sessionId !== CAKE_CHAT_SESSION_ID),
  );
  const queueCurrent =
    projectPath !== undefined &&
    lineage.length === 0 &&
    root.mergeQueueStore.shownProject === projectPath;
  // The way back to the queue from a session that it lists.
  const queueStep =
    queueCurrent ||
    (projectPath !== undefined &&
      lineage.some(
        ({ target }) =>
          target.kind === "project-session" &&
          root.mergeQueueStore.concerns(projectPath, target.sessionId),
      ));
  // Back leads there too, so an upright phone without room for both keeps the title.
  const homeClassName =
    lineage.length > 0 && root.navigationStore.sessionChatHome
      ? queueStep
        ? "phone:@max-[30rem]/chat-header:hidden"
        : "phone:@max-[21rem]/chat-header:hidden"
      : undefined;
  return (
    <div className="flex h-full w-full min-w-0 items-center">
      <nav
        aria-label="Conversation identity"
        className="flex h-full min-w-0 flex-1 items-center gap-x-0.5 overflow-hidden text-xs leading-5"
      >
        <ConversationHomeLink
          projectPath={projectPath}
          current={lineage.length === 0 && !currentTitle && !queueCurrent}
          shrink={lineage.length > 0 || Boolean(currentTitle) || queueStep}
          className={homeClassName}
        />
        {queueStep && (
          <>
            <span
              aria-hidden="true"
              className={cn("shrink-0 text-muted-foreground", homeClassName)}
            >
              ›
            </span>
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                "h-6 touch:min-h-11 shrink-0 px-1 text-xs font-normal text-muted-foreground transition-colors [app-region:no-drag]",
                queueCurrent && "font-medium text-foreground",
              )}
              aria-label="Merge queue"
              aria-current={queueCurrent ? "page" : undefined}
              onClick={() => void root.navigationStore.openMergeQueue(projectPath!)}
            >
              {queueCurrent ? (
                "Merge queue"
              ) : (
                <span className="phone:@max-[30rem]/chat-header:capitalize">
                  <span className="phone:@max-[30rem]/chat-header:hidden">Merge </span>queue
                </span>
              )}
            </Button>
          </>
        )}
        {currentTitle && (
          <>
            <span aria-hidden="true" className="shrink-0 text-muted-foreground">
              ›
            </span>
            <span
              aria-current="page"
              className="min-w-0 truncate px-1 font-medium text-foreground"
              data-tooltip={currentTitle}
            >
              {currentTitle}
            </span>
          </>
        )}
        {lineage.map((node, index) => (
          <Fragment key={node.key}>
            <span
              aria-hidden="true"
              className={cn(
                "shrink-0 text-muted-foreground",
                index === 0 && !queueStep && homeClassName,
              )}
            >
              ›
            </span>
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                // Titles start at their full width and shrink after the project crumb; the
                // current (last) title gives up space before the ancestors that lead to it.
                "h-6 touch:min-h-11 min-w-0 max-w-fit flex-auto px-1 text-xs font-normal text-muted-foreground transition-colors [app-region:no-drag]",
                index === lineage.length - 1 ? "font-medium text-foreground" : "shrink-[0.05]",
              )}
              data-tooltip={node.title}
              aria-current={index === lineage.length - 1 ? "page" : undefined}
              onClick={() => void navigator.open(node)}
            >
              {(node.target.kind === "project-session" || node.target.kind === "subagent") && (
                <span aria-hidden="true" className="me-1 inline-flex shrink-0">
                  <SessionPurposeIndicator
                    purpose={
                      node.target.kind === "subagent"
                        ? "subagent"
                        : (root.sessionCatalogStore.sessionPurpose(node.target.sessionId) ?? "user")
                    }
                  />
                </span>
              )}
              <span className="truncate">{node.title}</span>
            </Button>
          </Fragment>
        ))}
      </nav>
    </div>
  );
});
