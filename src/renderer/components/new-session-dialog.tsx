import { observer } from "r-state-tree/react";
import type { NewSessionStore } from "../stores/NewSessionStore";
import { CakeIcon, FolderIcon } from "./ui/icons";
import { SearchableChoiceDialog } from "./ui/searchable-choice-dialog";

export const NewSessionDialog = observer(function NewSessionDialog({
  store,
}: {
  store: NewSessionStore;
}) {
  if (!store.open) return null;
  const choices = store.choices.map((choice) => ({
    ...choice,
    icon: choice.id === "cake-chat" ? <CakeIcon /> : <FolderIcon />,
  }));
  return (
    <SearchableChoiceDialog
      title="New session"
      description={
        store.draft
          ? "Choose the project with Cake’s source, or Cake Chat. You send the message yourself."
          : "Choose Cake Chat or a project."
      }
      searchLabel="Filter projects"
      initialActiveId={store.initialChoiceId}
      choices={(query) =>
        choices.filter((choice) =>
          `${choice.label} ${choice.description}`
            .toLocaleLowerCase()
            .includes(query.trim().toLocaleLowerCase()),
        )
      }
      onSelect={(id) => store.select(id)}
      onClose={() => store.close()}
    />
  );
});
