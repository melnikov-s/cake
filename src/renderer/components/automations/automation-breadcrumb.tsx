import type { ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import {
  contextProjectPath,
  type AutomationContext,
  type AutomationId,
} from "../../../contracts/automations/automation-data";
import { RootStore } from "../../stores/RootStore";
import { ConversationHomeLink } from "../conversation-breadcrumb";
import { Button } from "../ui/button";
import { LightningIcon } from "../ui/icons";
import { ShortTime } from "../ui/short-time";

/** The title row of a run or the form where tabs fill the title bar. */
export const AutomationTitleRow = observer(function AutomationTitleRow({
  children,
}: {
  children: ReactNode;
}) {
  const { tabs } = useStore(RootStore).workspaceNavigatorStore;
  return (
    tabs && (
      <div className="flex h-11 shrink-0 items-center border-b border-hairline-subtle px-3">
        {children}
      </div>
    )
  );
});

/** Where a run or the form belongs: its project, then its automation in the tab. */
function AutomationBreadcrumb({
  context,
  automation,
  children,
}: {
  context: AutomationContext | undefined;
  automation?: { readonly id: AutomationId; readonly name: string } | undefined;
  /** What is open. */
  children: ReactNode;
}) {
  const { navigationStore: navigation } = useStore(RootStore);
  const separator = (
    <span aria-hidden="true" className="shrink-0 text-muted-foreground">
      ›
    </span>
  );
  return (
    <nav
      aria-label="Automation identity"
      className="flex h-full min-w-0 flex-1 items-center gap-x-0.5 overflow-hidden text-xs leading-5"
    >
      {context && (
        <>
          <ConversationHomeLink projectPath={contextProjectPath(context)} shrink />
          {separator}
        </>
      )}
      {automation && (
        <>
          <Button
            variant="ghost"
            size="sm"
            iconSize="inline"
            className="h-6 touch:min-h-11 max-w-fit min-w-0 flex-auto gap-1 px-1 text-xs font-normal text-muted-foreground [app-region:no-drag]"
            data-tooltip={automation.name}
            onClick={() => void navigation.openAutomation(automation.id)}
          >
            <LightningIcon />
            <span className="truncate">{automation.name}</span>
          </Button>
          {separator}
        </>
      )}
      <span aria-current="page" className="shrink-0 px-1 font-medium">
        {children}
      </span>
    </nav>
  );
}

export const AutomationFormTitle = observer(function AutomationFormTitle() {
  const { editor } = useStore(RootStore).automationsStore;
  const { automation, definition, creating } = editor;
  if (creating || !automation)
    return (
      <AutomationBreadcrumb context={definition?.context}>
        {creating ? "New automation" : "Automation"}
      </AutomationBreadcrumb>
    );
  return (
    <AutomationBreadcrumb
      context={automation.definition.context}
      automation={{ id: automation.id, name: automation.definition.name }}
    >
      Edit
    </AutomationBreadcrumb>
  );
});

export const AutomationRunTitle = observer(function AutomationRunTitle() {
  const { automationSessionsStore: sessions } = useStore(RootStore);
  const session = sessions.selectedSession;
  if (!session) return "Automation run";
  const { automationId, context } = session.identity;
  const automation = sessions.catalog.automations.find(({ id }) => id === automationId);
  const startedAt = sessions.catalog.unresolvedSessions.find(
    ({ sessionId }) => sessionId === session.sessionId,
  )?.createdAt;
  return (
    <AutomationBreadcrumb
      context={context}
      automation={automation && { id: automationId, name: automation.name }}
    >
      {startedAt ? <ShortTime at={startedAt} /> : "Run"}
    </AutomationBreadcrumb>
  );
});
