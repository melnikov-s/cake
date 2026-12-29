import type { ReactNode, Ref } from "react";

/**
 * The screenshot at its own proportions, as large as the space allows. The window can have any
 * shape, on any display: everything inside measures against this box, never against the screen.
 */
export function CaptureStage({
  width,
  height,
  children,
  stageRef,
}: {
  width: number;
  height: number;
  children: ReactNode;
  stageRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div className="grid h-full w-full place-items-center overflow-hidden [container-type:size]">
      <div
        ref={stageRef}
        data-slot="capture-stage"
        className="relative"
        style={{
          width: `min(100cqw, calc(100cqh * ${width / height}))`,
          aspectRatio: `${width} / ${height}`,
        }}
      >
        {children}
      </div>
    </div>
  );
}
