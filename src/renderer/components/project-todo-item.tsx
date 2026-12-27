import { MetaList } from "./ui/meta-list";
import { useId, useRef, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import {
  projectTodoAssociationKey,
  projectTodoAttentionDetail,
  projectTodoCategory,
} from "../../contracts/projects/project-todos";
import { Avatar } from "@/components/ui/avatar";
import { TooltipBubble, useTooltip } from "@/components/ui/tooltip";
import { NavItem } from "@/components/ui/nav-item";
import {
  ContextMenu,
  ContextMenuPhoneButton,
  type ContextMenuItem,
} from "@/components/ui/context-menu";
import { formatSnoozeDeadline, snoozeTimeZone } from "../lib/project-todo-snooze";
import { ProjectTodoWorkLink } from "./project-todo-work-link";
import { ProjectTodoSnoozePicker } from "./project-todo-snooze-picker";
import { isRoutineMergeReview } from "../../contracts/worktrees/completion-review";
import { ProjectTodoAttentionEditor } from "./project-todo-attention-editor";
import { Button } from "@/components/ui/button";
import { Markdown } from "./ai-elements/markdown";
import { IconButton } from "@/components/ui/icon-button";
import { PaperclipIcon, CloseIcon, ChevronIcon, LinkIcon } from "@/components/ui/icons";
import { ProjectTodoStateAction } from "./project-todo-state-action";
import { ProjectTodoLabelPicker } from "./project-todo-label-picker";
import { ProjectTodoStatusIndicator } from "./project-todo-status-indicator";
import { cn } from "@/lib/utils";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import type { Project } from "../models/Project";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";

/** Chat Markdown, scaled to the card's caption text. */
const descriptionClassName =
  "space-y-2 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-2 [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1 [&_:is(h1,h2,h3,h4,h5,h6)]:text-xs [&_:is(h1,h2,h3,h4,h5,h6)]:leading-4 [&_:is(ul,ol)]:my-1 [&_code]:py-0 [&_code]:text-xs [&_code]:leading-4";

const hoverActionClassName =
  "opacity-0 disabled:opacity-0 group-hover/nav-item:opacity-100 group-hover/nav-item:disabled:opacity-30 group-has-[:focus-visible]/nav-item:opacity-100 group-has-[:focus-visible]/nav-item:disabled:opacity-30 touch:opacity-100 touch:disabled:opacity-30";

export const ProjectTodoItem = observer(function ProjectTodoItem({
  item,
  store,
  section,
  allowsCakeMerge = true,
  projects = [],
  position,
  count,
}: {
  item: ProjectTodo;
  store: ProjectTodosStore;
  section?: string;
  allowsCakeMerge?: boolean;
  projects?: readonly Project[];
  position?: number;
  count?: number;
}) {
  const updateId = useId();
  const detailsId = `${updateId}-details`;
  const projectsId = `${updateId}-projects`;
  const projectIcons = useRef<HTMLSpanElement>(null);
  const projectTooltip = useTooltip(projects.length > 0);
  const projectNames = projects.map((project) => project.name).join(", ");
  const hoveredProject = projects.find(
    (project) => project.path === projectTooltip.anchor?.dataset.todoProjectIcon,
  );
  const selected = store.isFocused(item.id);
  const inspected = store.visible && store.inspectedItemId === item.id;
  const attention = projectTodoCategory(item) === "attention";
  const attentionDetail = attention ? projectTodoAttentionDetail(item) : undefined;
  const latestUpdate = item.description !== item.title ? item.description.trim() : "";
  const disclosure = store.itemDisclosure(item.id);
  const expanded = disclosure?.details ?? false;
  const linksExpanded = disclosure?.links ?? false;
  const summary = store.itemActivitySummary(item);
  const sessionIds = new Set<string>();
  const associations = item.associations.filter((association) => {
    if (association.kind !== "session") return true;
    if (sessionIds.has(association.sessionId)) return false;
    sessionIds.add(association.sessionId);
    return true;
  });
  const representative = item.responses?.representative;
  const existingResponse = associations.find(
    (link) => link.kind === "source" && link.ref === representative,
  );
  const otherResponses =
    item.responses?.refs.filter(
      (ref) =>
        ref !== representative &&
        !associations.some((link) => link.kind === "source" && link.ref === ref),
    ) ?? [];
  const workLinks = representative
    ? [
        existingResponse ?? {
          kind: "source" as const,
          ref: representative,
          title: "Agent response",
        },
        ...associations.filter((link) => link !== existingResponse),
      ]
    : associations;
  const totalLinks = workLinks.length + otherResponses.length;
  const statusParts: ReactNode[] = [];
  if (item.state === "open" && !item.snoozedUntil) {
    if (summary.mergeFailed) {
      statusParts.push(
        <span key="merge-failed" className="font-medium text-destructive">
          Merge failed
        </span>,
      );
    } else if (summary.readyToMerge) {
      statusParts.push(
        <span key="ready" className="font-medium text-success">
          {allowsCakeMerge ? "Ready to merge" : "Ready"}
        </span>,
      );
    } else if (summary.running > 0) {
      statusParts.push(
        <span key="running" className="font-medium tabular-nums text-accent">
          {summary.running} running
        </span>,
      );
    } else if (summary.error > 0) {
      statusParts.push(
        <span key="error" className="font-medium tabular-nums text-destructive">
          {summary.error} failed
        </span>,
      );
    } else if (summary.blocked > 0 || summary.waiting > 0) {
      statusParts.push(
        <span key="waiting" className="font-medium text-attention">
          Waiting
        </span>,
      );
    }
  }
  if (summary.totalSessions > 1 && summary.resolved > 0) {
    statusParts.push(
      <span key="resolved" className="tabular-nums text-muted-foreground">
        {summary.resolved}/{summary.totalSessions} resolved
      </span>,
    );
  }
  if (item.snoozedUntil && item.state === "open") {
    statusParts.push(
      <span key="snoozed" className="tabular-nums text-muted-foreground">
        Snoozed until{" "}
        <time dateTime={item.snoozedUntil} title={snoozeTimeZone()}>
          {formatSnoozeDeadline(item.snoozedUntil)}
        </time>
      </span>,
    );
  }
  const menuItems: ContextMenuItem[] =
    item.state === "open"
      ? [
          {
            label: item.snoozedUntil ? "Change snooze" : "Snooze",
            disabled: store.busy,
            items: [
              ...[
                ["15 minutes", 15],
                ["1 hour", 60],
                ["4 hours", 240],
                ["1 day", 1440],
                ["1 week", 10080],
              ].map(([label, minutes]) => ({
                label: String(label),
                onSelect: () =>
                  void store.snooze(
                    item,
                    new Date(Date.now() + Number(minutes) * 60_000).toISOString(),
                  ),
              })),
              {
                label: "Custom",
                content: (close) => (
                  <ProjectTodoSnoozePicker item={item} store={store} onClose={close} />
                ),
              },
            ],
          },
          ...(item.snoozedUntil
            ? [
                {
                  label: "Unsnooze",
                  disabled: store.busy,
                  onSelect: () => void store.unsnooze(item),
                },
              ]
            : []),
          ...(item.attentionReason && !item.needsAttention
            ? [
                {
                  label: "Restore needs attention",
                  disabled: store.busy,
                  onSelect: () => void store.restoreAttention(item),
                },
              ]
            : [
                {
                  label: item.needsAttention ? "Edit attention reason…" : "Mark needs attention…",
                  disabled: store.busy,
                  content: (close: () => void) => (
                    <ProjectTodoAttentionEditor item={item} store={store} onClose={close} />
                  ),
                },
              ]),
        ]
      : [];
  menuItems.push({
    label: "Delete to-do…",
    disabled: store.busy,
    onSelect: () => store.requestDelete(item),
  });
  const rowContent = (
    <NavItem
      wholeRowAction
      selectableText
      associated={selected || inspected}
      viewFocused={selected}
      aria-busy={store.busy}
      actionProps={{
        "data-slot": "todo-conversation",
        "aria-pressed": selected,
        "aria-label": item.title,
        "aria-describedby":
          [projects.length ? projectsId : undefined, latestUpdate ? updateId : undefined]
            .filter(Boolean)
            .join(" ") || undefined,
        onFocus: (event) => {
          if (projectIcons.current && event.currentTarget.matches(":focus-visible"))
            projectTooltip.show(projectIcons.current);
        },
        onBlur: projectTooltip.hide,
        "aria-disabled": false,
      }}
      onClick={() => (selected ? store.leaveConversation(item) : store.openConversation(item))}
      className={cn(
        "relative -mx-2 grid w-[calc(100%+1rem)] items-start gap-x-2.5 gap-y-0 rounded-lg px-2 py-2 text-sm leading-5 [&>button:first-child]:col-start-2 [&>button:first-child]:row-start-1 [&>button:first-child]:items-start touch:[&>button:first-child]:pt-3 phone:[&>button:first-child]:pt-0 [&>[data-slot=nav-trailing]]:col-start-1 [&>[data-slot=nav-trailing]]:row-start-1 [&_a>svg]:hidden",
        "grid-cols-[auto_minmax(0,1fr)] touch:grid-cols-[auto_minmax(0,1fr)_auto] phone:grid-cols-[auto_minmax(0,1fr)]",
      )}
      label={
        <span
          className={cn(
            "font-medium leading-5",
            item.state === "done" ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {projects.length > 0 && (
            <span ref={projectIcons}>
              {projects.map((project) => (
                <span
                  key={project.path}
                  className="mr-1 inline-block align-[-4px]"
                  data-todo-project-icon={project.path}
                  aria-hidden="true"
                  onMouseEnter={(event) => projectTooltip.show(event.currentTarget)}
                  onMouseLeave={projectTooltip.hide}
                >
                  <Avatar
                    kind="project"
                    seed={project.name}
                    customIcon={project.settings.icon}
                    className="size-[18px]"
                  />
                </span>
              ))}
            </span>
          )}
          {item.title}
        </span>
      }
      trailing={
        <ProjectTodoStatusIndicator
          item={item}
          summary={summary}
          allowsCakeMerge={allowsCakeMerge}
          // Top-align the inline indicator so it centers on the title's first line, not its baseline.
          className="mt-0.5 align-top"
        />
      }
    >
      {projects.length > 0 && (
        <span id={projectsId} className="sr-only">
          {projects.length === 1 ? "Project: " : "Projects: "}
          {projectNames}
        </span>
      )}
      {projectTooltip.anchor && projectNames && (
        <TooltipBubble
          anchor={projectTooltip.anchor}
          label={hoveredProject?.name ?? projectNames}
          wrap
        />
      )}
      {/* Float the hover/focus action pill over the top-right corner so titles use full width
          without wrapping at rest or reflowing on hover; tablets keep a dedicated column and
          phones a row below the text. */}
      <div className="pointer-events-none absolute top-[3px] right-1 z-10 flex justify-end group-hover/nav-item:pointer-events-auto group-has-[:focus-visible]/nav-item:pointer-events-auto touch:pointer-events-auto touch:static touch:col-start-3 touch:row-start-1 touch:-mt-[5px] phone:col-start-2 phone:row-start-3 phone:mt-0 phone:justify-start">
        <div
          data-slot="todo-actions"
          className={cn(
            "flex items-center gap-0.5 rounded-md border border-hairline bg-card/95 p-0.5 shadow-xs backdrop-blur-sm transition-opacity phone:-ml-3 phone:border-0 phone:bg-transparent phone:p-0 phone:shadow-none phone:backdrop-blur-none",
            hoverActionClassName,
          )}
        >
          <IconButton
            data-slot="todo-disclosure"
            iconSize="inline"
            className={cn("size-6 touch:size-11", hoverActionClassName)}
            tooltip={`Details: ${item.title}`}
            wrapTooltip
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => store.toggleItemExpanded(item.id)}
          >
            <ChevronIcon className={cn(!expanded && "-rotate-90")} />
          </IconButton>
          <ProjectTodoStateAction
            item={item}
            title={item.title}
            done={item.state === "done"}
            store={store}
            className={cn("size-6 touch:size-11", hoverActionClassName)}
          />
          <IconButton
            iconSize="inline"
            className={cn("size-6 touch:size-11", hoverActionClassName)}
            tooltip={`Attach to-do as context: ${item.title}`}
            onClick={(event) => {
              event.stopPropagation();
              void store.attachContext(item);
            }}
          >
            <PaperclipIcon />
          </IconButton>
          {(selected || attention) && (
            <IconButton
              iconSize="inline"
              className={cn("size-6 touch:size-11", hoverActionClassName)}
              tooltip={`${selected ? "All messages" : "Dismiss attention"}: ${item.title}`}
              disabled={!selected && store.busy}
              onClick={(event) => {
                event.stopPropagation();
                if (selected) store.leaveConversation(item);
                else void store.dismissAttention(item);
              }}
            >
              <CloseIcon size={12} />
            </IconButton>
          )}
          <ContextMenuPhoneButton label={`More actions: ${item.title}`} />
        </div>
      </div>
      <div
        id={detailsId}
        className="@container/todo-update col-start-2 min-w-0 touch:col-span-2 phone:[grid-column:2]"
      >
        {latestUpdate && (
          <div
            id={updateId}
            data-slot="todo-description"
            className={cn(
              "mt-1 min-w-0 text-xs leading-4 text-muted-foreground",
              !expanded && "line-clamp-2",
            )}
            onClick={(event) => {
              // A description link navigates; it never also opens the conversation.
              if (event.target instanceof Element && event.target.closest("a"))
                event.stopPropagation();
            }}
          >
            <Markdown inline={!expanded} omitHtml className={descriptionClassName}>
              {latestUpdate}
            </Markdown>
          </div>
        )}
        {expanded &&
          attention &&
          item.attentionReason &&
          isRoutineMergeReview(item.attentionReason.trim()) && (
            <p className="mt-1.5 min-w-0 break-words text-xs leading-4 text-muted-foreground">
              {item.attentionReason}
            </p>
          )}
        {attentionDetail && (
          <p className="mt-1.5 min-w-0 break-words rounded-md bg-attention/15 px-2 py-1 text-xs leading-4 text-foreground">
            {attentionDetail}
          </p>
        )}
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
            {/* First, because the picker of an unlabelled to-do is invisible but keeps its place. */}
            {statusParts.length > 0 && (
              <MetaList className="items-center gap-y-0.5" items={statusParts} />
            )}
            <ProjectTodoLabelPicker
              item={item}
              store={store}
              showName
              className="max-w-44"
              unlabelledClassName={hoverActionClassName}
            />
          </div>
          {totalLinks > 0 && (
            <Button
              variant="ghost"
              size="sm"
              iconSize="inline"
              aria-expanded={linksExpanded}
              aria-label={`${linksExpanded ? "Hide" : "Show"} ${totalLinks} ${totalLinks === 1 ? "link" : "links"} for ${item.title}`}
              title={`${totalLinks} linked ${totalLinks === 1 ? "item" : "items"}`}
              className={cn(
                "h-5 shrink-0 gap-1 rounded-full px-1.5 text-xs font-normal tabular-nums text-muted-foreground phone:min-w-11",
                linksExpanded && "bg-accent/15 text-accent hover:bg-accent/20 hover:text-accent",
              )}
              onClick={(event) => {
                event.stopPropagation();
                store.toggleLinksExpanded(item.id);
              }}
            >
              <LinkIcon className="size-3" />
              <span>{totalLinks}</span>
            </Button>
          )}
        </div>
        {linksExpanded && totalLinks > 0 && (
          <div className="mt-2 border-t border-hairline-subtle pt-2">
            {workLinks.length > 0 && (
              <ul aria-label={`Work for ${item.title}`} className="flex w-full flex-col gap-0.5">
                {workLinks.map((association) => (
                  <li key={projectTodoAssociationKey(association)} className="flex min-w-0">
                    <ProjectTodoWorkLink association={association} />
                  </li>
                ))}
              </ul>
            )}
            {otherResponses.length > 0 && (
              <details className="relative w-fit px-2 py-0.5 text-xs leading-4 text-muted-foreground">
                <summary className="cursor-pointer hover:underline">
                  Other responses ({otherResponses.length})
                </summary>
                <ul aria-label={`Other responses for ${item.title}`}>
                  {otherResponses.map((ref, index) => (
                    <li key={ref}>
                      <ProjectTodoWorkLink
                        association={{ kind: "source", ref, title: `Response ${index + 1}` }}
                      />
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
    </NavItem>
  );
  return (
    <li
      className="list-none"
      data-todo-id={item.id}
      data-animated-list-key={item.id}
      data-todo-section={section}
      aria-label={section ? `${section} to-do` : undefined}
      aria-posinset={position}
      aria-setsize={count}
    >
      <ContextMenu label={`Actions for ${item.title}`} items={menuItems}>
        {rowContent}
      </ContextMenu>
    </li>
  );
});
