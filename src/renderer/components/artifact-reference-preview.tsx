import { useEffect, type MouseEvent, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { CakeReferenceLink } from "@/components/ui/cake-reference-link";
import { ArtifactIcon } from "@/components/ui/icons";
import { Link } from "@/components/ui/link";
import type { ArtifactStableRef } from "../../contracts/artifacts/artifact-lineage";
import { parseArtifactRef } from "../../contracts/artifacts/artifact-lineage";
import type { ArtifactReferencePreviewStore } from "../stores/ArtifactReferencePreviewStore";

export const ArtifactReferencePreview = observer(function ArtifactReferencePreview({
  reference,
  children,
  store,
  compact = false,
  onOpen,
}: {
  reference: ArtifactStableRef;
  children?: ReactNode;
  store: ArtifactReferencePreviewStore;
  /** Lists and cards keep the label and its address. */
  compact?: boolean;
  onOpen(lineageId: string, revision?: number): void;
}) {
  useEffect(() => {
    store.retainReference(reference);
    return () => store.releaseReference(reference);
  }, [reference, store]);
  const lineage = store.lineage(reference);
  const parsed = parseArtifactRef(reference);
  const open = (event: MouseEvent) => {
    event.preventDefault();
    onOpen(parsed.lineageId, parsed.revision);
  };
  if (compact)
    return (
      <Link showIcon data-artifact-reference={reference} href={reference} onClick={open}>
        {children ?? lineage?.title ?? parsed.lineageId}
      </Link>
    );
  return (
    <CakeReferenceLink
      kind="Artifact"
      itemId={parsed.lineageId}
      title={lineage?.title}
      fallback={parsed.lineageId}
      icon={<ArtifactIcon size={12} />}
      data-artifact-reference={reference}
      href={reference}
      onClick={open}
    >
      {children}
    </CakeReferenceLink>
  );
});
