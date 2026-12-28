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

/** The bar's part for messages from others. `compact` leaves the title's room to Needs attention. */
function incomingMessagesSection(
  store: ChatStore,
  compact = false,
): InsetDisclosureSection | undefined {
  const count = store.incomingPrompts.length;
  const [next] = store.incomingPrompts;
  if (!next) return undefined;
  const title =
    textPreview(labelComposerReferences(queuedPromptText(next))) ||
    `${next.attachments.length} attachment${next.attachments.length === 1 ? "" : "s"}`;
  const name = `${count} message${count === 1 ? "" : "s"} from other sessions`;
  return {
    id: "incoming-messages",
    label: "Messages from other sessions",
    count,
    icon: <InboxIcon />,
    summary: null,
    ...(compact ? { compactLabel: count } : { preview: title, quiet: true }),
    accessibleLabel: compact ? name : `${name}: ${title}`,
    regionLabel: "Messages from other sessions",
    renderContent: () => <IncomingPrompts store={store} />,
  };
}

export function messageSections(store: ChatStore, compact = false): InsetDisclosureSection[] {
  const incoming = store.composerVisible && incomingMessagesSection(store, compact);
  const sections = incoming ? [incoming] : [];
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
