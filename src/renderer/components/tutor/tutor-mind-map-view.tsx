import { observer } from "r-state-tree/react";
import type { TutorStore } from "../../stores/TutorStore";
import { TutorMindMapPanel } from "./tutor-mind-map-panel";

export const TutorMindMapView = observer(function TutorMindMapView({
  tutor,
  expanded = false,
}: {
  tutor: TutorStore;
  expanded?: boolean;
}) {
  const book = tutor.book;
  return (
    <TutorMindMapPanel
      map={tutor.mindMap}
      skills={tutor.mapSkills}
      selectedNodeId={tutor.selectedNodeId}
      onSelectNode={(id) => tutor.selectNode(id)}
      onGenerate={() => tutor.generateMindMap()}
      onDrill={(node) => void tutor.drillNode(node.id)}
      onJumpToPage={book && ((page) => tutor.viewPhysicalPage(book.id, page))}
      expanded={expanded}
      onToggleExpanded={() => (expanded ? tutor.showChat() : tutor.expandMindMap())}
      commandsDisabled={!tutor.canSendCommand}
    />
  );
});
