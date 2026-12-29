import type { CakeOperationExecutionContext } from "../../contracts/agent/cake-operation";
import type { WidgetGenerationProgress } from "../../contracts/widgets/widget-generation";

/** Streams widget builder progress into the calling tool's live result. */
export function widgetProgressReporter(context: CakeOperationExecutionContext) {
  return (progress: WidgetGenerationProgress) =>
    context.onUpdate?.({
      widgetGeneration: {
        phase: progress.phase,
        files: progress.files,
        characters: progress.characters,
      },
    });
}
