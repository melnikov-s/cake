import { observer } from "r-state-tree/react";
import type { ModelCatalogStore } from "../stores/ModelCatalogStore";
import { Button } from "./ui/button";

/** Asks every provider for its current models, wherever Settings lists them. */
export const RefreshModelsButton = observer(function RefreshModelsButton({
  catalog,
}: {
  catalog: ModelCatalogStore;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      type="button"
      className="rounded-sm"
      disabled={catalog.loading}
      onClick={() => void catalog.refresh()}
    >
      {catalog.loading ? "Refreshing…" : "Refresh models"}
    </Button>
  );
});
