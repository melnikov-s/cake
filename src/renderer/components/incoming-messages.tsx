import { observer } from "r-state-tree/react";
import { labelComposerReferences } from "../../contracts/conversations/composer-references";
import type { ChatStore } from "../stores/ChatStore";
import { queuedPromptText } from "../lib/queued-prompts";
import { textPreview } from "../lib/text-preview";
import { IncomingPrompts } from "./queued-prompts";
import { ComposerCap } from "./ui/composer-cap";
import { ScheduledRows } from "./scheduled-prompts";
import { ClockIcon, InboxIcon } from "./ui/icons";
import { InsetDisclosures, type InsetDisclosureSection } from "./ui/inset-disclosures";

/** Messages that wait for the agent. They get their place in the chat when it reads them. */
function waitingSection(store: ChatStore, compact = false): InsetDisclosureSection | undefined {
  // Without a message box nothing can wait above it.
  const waiting = store.composerVisible ? store.incomingPrompts : [];
  const [next] = waiting;
  if (!next) return undefined;
  const count = waiting.length;
  const title =
    textPreview(labelComposerReferences(queuedPromptText(next))) ||
    `${next.attachments.length} attachment${next.attachments.length === 1 ? "" : "s"}`;
  const label = "Messages from other sessions";
  const name = `${count} message${count === 1 ? "" : "s"} from other sessions`;
  return {
    id: "incoming-messages",
    label,
    count,
    icon: <InboxIcon />,
    summary: null,
    ...(compact ? { compactLabel: count } : { preview: title, quiet: true }),
    accessibleLabel: compact ? name : `${name}: ${title}`,
    regionLabel: label,
    renderContent: () => <IncomingPrompts store={store} />,
  };
}

export function messageSections(store: ChatStore, compact = false): InsetDisclosureSection[] {
  const waiting = waitingSection(store, compact);
  const sections = waiting ? [waiting] : [];
  const scheduled = store.scheduledMessageInteraction;
  const count = scheduled.messages.length;
  if (count) {
    sections.push({
      id: "scheduled-messages",
      label: "Scheduled messages",
      count,
      compactLabel: count,
      icon: <ClockIcon />,
      summary: null,
      accessibleLabel: `${count} scheduled message${count === 1 ? "" : "s"}`,
      regionLabel: "Scheduled messages",
      renderContent: () => (
        <div role="list" aria-label="Scheduled messages" className="flex flex-col gap-1">
          <ScheduledRows store={scheduled} />
        </div>
      ),
    });
  }
  return sections;
}

/** The bar of a chat that shows no activity or attention of its own. */
export const IncomingMessagesBar = observer(function IncomingMessagesBar({
  store,
}: {
  store: ChatStore;
}) {
  const sections = messageSections(store);
  return (
    sections.length > 0 && (
      <ComposerCap>
        <InsetDisclosures sections={sections} />
      </ComposerCap>
    )
  );
});
