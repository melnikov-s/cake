import { observer } from "r-state-tree/react";
import { labelModelReferences } from "../../contracts/model-presets/model-reference";
import type { ChatStore } from "../stores/ChatStore";
import { queuedPromptText } from "../lib/queued-prompts";
import { textPreview } from "../lib/text-preview";
import { IncomingPrompts } from "./queued-prompts";
import { ComposerCap } from "./ui/composer-cap";
import { InboxIcon } from "./ui/icons";
import { InsetDisclosures, type InsetDisclosureSection } from "./ui/inset-disclosures";

/** The bar's part for messages from others. `compact` leaves the title's room to Needs attention. */
export function incomingMessagesSection(
  store: ChatStore,
  compact = false,
): InsetDisclosureSection | undefined {
  const count = store.incomingPrompts.length;
  const [next] = store.incomingPrompts;
  if (!next) return undefined;
  const title =
    textPreview(labelModelReferences(queuedPromptText(next))) ||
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

/** The bar of a chat that shows no activity or attention of its own. */
export const IncomingMessagesBar = observer(function IncomingMessagesBar({
  store,
}: {
  store: ChatStore;
}) {
  const section = incomingMessagesSection(store);
  return (
    section && (
      <ComposerCap>
        <InsetDisclosures sections={[section]} />
      </ComposerCap>
    )
  );
});
