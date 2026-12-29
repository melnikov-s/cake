import { useState } from "react";
import { observer } from "r-state-tree/react";
import type { EphemeralInstruction } from "../../contracts/cake-chats/ephemeral-instructions";
import type { EphemeralInstructionStore } from "../stores/EphemeralInstructionStore";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { IconButton } from "./ui/icon-button";
import { RemoveIcon, SkillIcon, UntilIcon } from "./ui/icons";
import { InsetSheet, InsetSheetHeading } from "./ui/inset-sheet";
import { MetaList } from "./ui/meta-list";

/** Every active skill and temporary instruction, behind their number. Each opens to its full text. */
export const EphemeralInstructionsButton = observer(function EphemeralInstructionsButton({
  store,
}: {
  store: EphemeralInstructionStore;
}) {
  const { items, summary } = store;
  if (!items.length) return null;
  const label = "Active in this chat";
  return (
    <InsetSheet
      name={summary}
      title={summary}
      label={label}
      trigger={
        <>
          <span aria-hidden="true" className="flex shrink-0 text-muted-foreground">
            <SkillIcon />
          </span>
          {items.length}
        </>
      }
    >
      {() => (
        <>
          <InsetSheetHeading label={label} count={items.length} />
          <div
            role="list"
            aria-label="Active skills and instructions"
            className="flex flex-col gap-1"
          >
            {items.map((item) => (
              <InstructionRow key={item.id} store={store} item={item} />
            ))}
          </div>
        </>
      )}
    </InsetSheet>
  );
});

const InstructionRow = observer(function InstructionRow({
  store,
  item,
}: {
  store: EphemeralInstructionStore;
  item: EphemeralInstruction;
}) {
  const [open, setOpen] = useState(false);
  const { name = item.text.split("\n", 1)[0]!, untilCompaction = false } = item;
  return (
    <div role="listitem" className="rounded-md bg-muted/40 px-2 py-1.5 text-xs">
      <div className="flex items-center gap-1">
        <DisclosureTrigger
          className="min-h-6 flex-1 text-sm font-normal"
          open={open}
          title={name}
          chevronPosition="start"
          trailing={
            <MetaList
              className="flex-nowrap text-xs whitespace-nowrap"
              items={[
                item.addedBy === "user" ? "Added by you" : "Added by agent",
                untilCompaction && "Until next compaction",
              ]}
            />
          }
          onClick={() => setOpen(!open)}
        />
        <IconButton
          iconSize="inline"
          tooltip="Keep until next compaction"
          ariaLabel={`Keep until next compaction: ${name}`}
          aria-pressed={untilCompaction}
          pressedAppearance="subtle"
          onClick={() => void store.setUntilCompaction(item.id, !untilCompaction)}
        >
          <UntilIcon />
        </IconButton>
        <IconButton
          iconSize="inline"
          tooltip="Remove now"
          ariaLabel={`Remove now: ${name}`}
          onClick={() => void store.close(item.id)}
        >
          <RemoveIcon />
        </IconButton>
      </div>
      {open && (
        <p className="py-1.5 pl-5 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
          {item.text}
        </p>
      )}
    </div>
  );
});
