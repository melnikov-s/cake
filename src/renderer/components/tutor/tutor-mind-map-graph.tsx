import { useId, useMemo, useRef, useState } from "react";
import type { TutorMindMap } from "../../../contracts/tutor/tutor-mind-map";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { ZoomInIcon, ZoomOutIcon } from "../ui/icons";
import {
  mindMapNodeHeight,
  mindMapNodeWidth,
  tutorMindMapLayout,
  tutorMindMapMasteryColor,
} from "./tutor-mind-map-layout";

interface Props {
  map: TutorMindMap;
  levels: ReadonlyMap<string, number>;
  selectedNodeId: string | null;
  onSelectNode(nodeId: string): void;
  expanded: boolean;
}

const masteryStyles = {
  success: { border: "border-success", dot: "bg-success" },
  accent: { border: "border-accent", dot: "bg-accent" },
  warning: { border: "border-warning", dot: "bg-warning" },
  "muted-foreground": { border: "border-muted-foreground", dot: "bg-muted-foreground" },
};

const zoomStops = [0.65, 0.8, 1, 1.25, 1.5, 2];

export function TutorMindMapGraph({ map, levels, selectedNodeId, onSelectNode, expanded }: Props) {
  const layout = useMemo(() => tutorMindMapLayout(map), [map]);
  const arrowId = useId();
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const [zoomIndex, setZoomIndex] = useState(2);
  const zoom = expanded ? (zoomStops[zoomIndex] ?? 1) : 1;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {expanded && (
        <div
          aria-label="Map zoom"
          className="flex shrink-0 items-center justify-end gap-1 border-b border-hairline-subtle px-3 py-1"
        >
          <IconButton
            tooltip="Zoom out"
            disabled={zoomIndex === 0}
            onClick={() => setZoomIndex((value) => value - 1)}
          >
            <ZoomOutIcon />
          </IconButton>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Reset map zoom"
            onClick={() => setZoomIndex(2)}
          >
            {Math.round(zoom * 100)}%
          </Button>
          <IconButton
            tooltip="Zoom in"
            disabled={zoomIndex === zoomStops.length - 1}
            onClick={() => setZoomIndex((value) => value + 1)}
          >
            <ZoomInIcon />
          </IconButton>
        </div>
      )}
      <div
        role="region"
        aria-label="Prerequisite graph"
        tabIndex={0}
        className={cn(
          "overflow-auto bg-background outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
          expanded
            ? "flex-1 cursor-grab active:cursor-grabbing"
            : "max-h-80 rounded-md border border-hairline-subtle",
        )}
        onPointerDown={(event) => {
          if (
            !expanded ||
            event.button !== 0 ||
            event.pointerType !== "mouse" ||
            !(event.target instanceof Element) ||
            event.target.closest("button")
          )
            return;
          const viewport = event.currentTarget;
          drag.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            left: viewport.scrollLeft,
            top: viewport.scrollTop,
          };
          viewport.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const pan = drag.current;
          if (!pan || pan.pointerId !== event.pointerId) return;
          event.currentTarget.scrollLeft = pan.left + pan.x - event.clientX;
          event.currentTarget.scrollTop = pan.top + pan.y - event.clientY;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <div className={cn("flex w-max min-w-full", expanded && "min-h-full")}>
          <svg
            width={Math.round(layout.width * zoom)}
            height={Math.round(layout.height * zoom)}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="m-auto block shrink-0"
            role="group"
            aria-label="Concepts"
          >
            <defs>
              <marker id={arrowId} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M0 0L6 3L0 6Z" fill="context-stroke" />
              </marker>
            </defs>
            <g aria-hidden="true" className="fill-none stroke-muted-foreground/60">
              {layout.edges.map(({ from, to, related, path }) => (
                <path
                  key={JSON.stringify([from, to, related])}
                  d={path}
                  className={cn(
                    (from === selectedNodeId || to === selectedNodeId) && "stroke-accent",
                  )}
                  strokeWidth={1.4}
                  strokeDasharray={
                    related ? "1 4" : (levels.get(from) ?? 0) < 4 ? "5 4" : undefined
                  }
                  strokeLinecap="round"
                  markerEnd={related ? undefined : `url(#${arrowId})`}
                />
              ))}
            </g>
            {layout.nodes.map(({ node, x, y }) => {
              const level = levels.get(node.id) ?? node.level;
              const selected = selectedNodeId === node.id;
              const styles = masteryStyles[tutorMindMapMasteryColor(level)];
              return (
                <foreignObject
                  key={node.id}
                  x={x - 4}
                  y={y - 4}
                  width={mindMapNodeWidth + 8}
                  height={mindMapNodeHeight + 8}
                >
                  <div className="h-full p-1">
                    <Button
                      variant="outline"
                      className={cn(
                        "h-full w-full flex-col items-start gap-1 px-2.5 text-left whitespace-normal",
                        styles.border,
                        selected && "border-2 bg-sidebar-active font-semibold",
                      )}
                      aria-label={`${node.label}, mastery ${level} out of 5`}
                      aria-pressed={selected}
                      onClick={() => onSelectNode(node.id)}
                      title={node.label}
                    >
                      <span className="line-clamp-2 leading-tight wrap-anywhere">{node.label}</span>
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <span
                          aria-hidden="true"
                          className={cn("size-1.5 shrink-0 rounded-full", styles.dot)}
                        />
                        <span className="tabular-nums">{level}/5</span>
                      </span>
                    </Button>
                  </div>
                </foreignObject>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
