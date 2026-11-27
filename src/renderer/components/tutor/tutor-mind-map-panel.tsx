import { useMemo } from "react";
import {
  tutorMindMapPageRange,
  type TutorMindMap,
  type TutorMindMapNode,
} from "../../../contracts/tutor/tutor-mind-map";
import { tutorLevelLabels, type TutorSkill } from "../../../contracts/tutor/tutor-state";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ArrowLeftIcon, ExpandIcon } from "../ui/icons";
import { TutorMindMapGraph } from "./tutor-mind-map-graph";

interface Props {
  map: TutorMindMap | null;
  skills: readonly Pick<TutorSkill, "id" | "level">[];
  selectedNodeId: string | null;
  onSelectNode(nodeId: string): void;
  onGenerate(): void;
  onDrill(node: TutorMindMapNode): void;
  onJumpToPage?(printedPage: number): void;
  expanded: boolean;
  onToggleExpanded(): void;
  commandsDisabled?: boolean;
}

export function TutorMindMapPanel({
  map,
  skills,
  selectedNodeId,
  onSelectNode,
  onGenerate,
  onDrill,
  onJumpToPage,
  expanded,
  onToggleExpanded,
  commandsDisabled,
}: Props) {
  const levels = useMemo(() => {
    const bySkill = new Map(skills.map((skill) => [skill.id, skill.level]));
    return new Map(
      map?.nodes.map((node) => [
        node.id,
        (node.skillId ? bySkill.get(node.skillId) : undefined) ?? node.level,
      ]),
    );
  }, [map, skills]);
  const selected = map?.nodes.find((node) => node.id === selectedNodeId);
  const prerequisiteIds = new Set(
    map?.edges
      .filter((edge) => edge.to === selectedNodeId && edge.relation !== "related")
      .map((edge) => edge.from),
  );
  const prerequisites = map?.nodes.filter((node) => prerequisiteIds.has(node.id)) ?? [];
  const range = map?.chapterId && selected ? tutorMindMapPageRange(selected.pages) : undefined;
  const level = selected ? (levels.get(selected.id) ?? selected.level) : 0;

  return (
    <section
      aria-label="Mind Map"
      className={cn("flex min-h-0 flex-col", expanded ? "h-full" : "gap-2")}
    >
      <header
        className={cn(
          "flex shrink-0 flex-wrap items-center gap-1.5",
          expanded && "min-h-11 border-b border-hairline-subtle px-3",
        )}
      >
        {expanded && (
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5"
            onClick={onToggleExpanded}
            autoFocus
          >
            <ArrowLeftIcon /> Back to Tutor Chat
          </Button>
        )}
        <h2 className="mr-auto text-sm font-semibold">Mind Map</h2>
        {map && !expanded && (
          <Button variant="outline" size="sm" className="gap-1.5" onClick={onToggleExpanded}>
            <ExpandIcon /> Expand to Center
          </Button>
        )}
      </header>
      {!map ? (
        <div className={cn("space-y-2 py-2", expanded && "px-3")}>
          <p className="text-xs text-muted-foreground">No prerequisite map yet.</p>
          <Button size="sm" variant="outline" disabled={commandsDisabled} onClick={onGenerate}>
            Generate Mind Map
          </Button>
        </div>
      ) : (
        <>
          <TutorMindMapGraph
            map={map}
            levels={levels}
            selectedNodeId={selectedNodeId}
            onSelectNode={onSelectNode}
            expanded={expanded}
          />
          <div
            className={cn(
              "space-y-2",
              expanded
                ? "max-h-[40%] shrink-0 overflow-y-auto border-t border-hairline-subtle px-4 py-3"
                : selected && "rounded-md border border-hairline-subtle bg-card p-3",
            )}
          >
            <div className="space-y-2" aria-live="polite" aria-atomic="true">
              {selected ? (
                <>
                  <p className="text-xs text-muted-foreground">Node Inspector</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-medium wrap-anywhere">{selected.label}</h3>
                    <Badge size="sm" variant={level >= 4 ? "success" : "default"}>
                      {level}/5 · {tutorLevelLabels[level]}
                    </Badge>
                  </div>
                  <p className="text-xs leading-relaxed wrap-anywhere">{selected.summary}</p>
                  <p className="text-xs text-muted-foreground">
                    Prerequisites:{" "}
                    {prerequisites.length
                      ? prerequisites.map((node) => node.label).join(", ")
                      : "None"}
                  </p>
                  {range && <p className="text-xs text-muted-foreground">Source: {range.label}</p>}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">Select a concept to inspect it.</p>
              )}
            </div>
            {selected && (
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" disabled={commandsDisabled} onClick={() => onDrill(selected)}>
                  Drill in Tutor
                </Button>
                {range && onJumpToPage && (
                  <Button size="sm" variant="outline" onClick={() => onJumpToPage(range.start)}>
                    Jump to p. {range.start}
                  </Button>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
