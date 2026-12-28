import { useState } from "react";
import { observer } from "r-state-tree/react";
import type { EphemeralInstruction } from "../../contracts/cake-chats/ephemeral-instructions";
import { shortClock } from "../../utils/trigger-text";
import type { EphemeralInstructionStore } from "../stores/EphemeralInstructionStore";
import { MenuButton, type ContextMenuItem } from "./ui/context-menu";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { IconButton } from "./ui/icon-button";
import { ClockIcon, RemoveIcon } from "./ui/icons";
import { MetaList } from "./ui/meta-list";

const ends = [
  ["1 hour", 1],
  ["4 hours", 4],
  ["1 day", 24],
  ["1 week", 168],
] as const;

const endItems = (
  store: EphemeralInstructionStore,
  { id, endsAt }: EphemeralInstruction,
): ContextMenuItem[] => [
  ...ends.map(([label, hours]) => ({
    label,
    onSelect: () => void store.setEnd(id, Date.now() + hours * 3_600_000),
  })),
  {
    label: "No end time",
    disabled: endsAt === undefined,
    onSelect: () => void store.setEnd(id, undefined),
  },
];

/** Every active skill and temporary instruction. Each opens to its full text. */
export const EphemeralInstructionList = observer(function EphemeralInstructionList({
  store,
}: {
  store: EphemeralInstructionStore;
}) {
  return (
    <div role="list" aria-label="Active skills and instructions" className="flex flex-col gap-1">
      {store.items.map((item) => (
        <InstructionRow key={item.id} store={store} item={item} />
      ))}
    </div>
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
  const { name = item.text.split("\n", 1)[0]!, endsAt } = item;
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
                endsAt !== undefined && `Ends ${shortClock(new Date(endsAt).toISOString())}`,
              ]}
            />
          }
          onClick={() => setOpen(!open)}
        />
        <MenuButton
          iconSize="inline"
          tooltip="Set end time"
          ariaLabel={`Set end time: ${name}`}
          menuLabel="End time"
          items={endItems(store, item)}
        >
          <ClockIcon />
        </MenuButton>
        <IconButton
          iconSize="inline"
          tooltip="Close"
          ariaLabel={`Close: ${name}`}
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
