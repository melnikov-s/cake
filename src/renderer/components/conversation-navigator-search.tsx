import { useDeferredValue, useEffect, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { SearchInput } from "./ui/search-input";

/** Keep urgent input renders separate from the observable query's recursive list work. */
export const ConversationNavigatorSearch = observer(function ConversationNavigatorSearch({
  projectPath,
  mine,
}: {
  projectPath: string | undefined;
  mine: boolean;
}) {
  const store = useStore(RootStore).conversationNavigatorStore;
  const [query, setQuery] = useState(() => store.query(projectPath, mine));
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    // External signal updates are synchronous, even inside startTransition.
    // Publish only after the deferred input render commits, not during typing.
    if (store.query(projectPath, mine) !== deferredQuery)
      store.setQuery(projectPath, deferredQuery, mine);
  }, [store, projectPath, deferredQuery, mine]);

  return (
    <SearchInput
      className="min-w-0 flex-1 [&_svg]:size-3"
      inputClassName="h-[31px] rounded-[9px] border-hairline-subtle bg-recessed shadow-none focus-visible:border-accent/35 focus-visible:ring-accent/15"
      label="Search sessions"
      placeholder="Search sessions…"
      value={query}
      onValueChange={setQuery}
    />
  );
});
