import { useState } from "react";
import { useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";

/** An offset into the list, or into one row where the heights above it are only estimates. */
export interface ListPlace {
  readonly row?: string;
  readonly offset: number;
}

/**
 * Where a list of the Workspace was left. On an upright touch screen the list and the chat are tabs,
 * so opening something and coming back must not start the list at the top again, and neither may
 * turning the device. Key the component by its list.
 */
export function useListPlace(list: string) {
  const navigator = useStore(RootStore).workspaceNavigatorStore;
  const [initial] = useState(() => (navigator.touch ? navigator.listPlaces.get(list) : undefined));
  return {
    initial,
    remember: (place: () => ListPlace) => {
      if (navigator.touch) navigator.listPlaces.set(list, place());
    },
  };
}
