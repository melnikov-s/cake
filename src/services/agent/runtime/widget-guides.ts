import type { CakeOperationInvocation } from "../../../contracts/agent/cake-operation";
import {
  widgetGuideBody,
  widgetGuideNote,
  type AgentWidgetGuide,
} from "../../../contracts/widgets/widget-guide";

export interface WidgetGuides {
  /** The guide to add to this result, unless the agent has it already. */
  readonly after: (invocation: CakeOperationInvocation) => Promise<string | undefined>;
  /** The agent's context lost earlier results, so each guide is due again. */
  readonly forget: () => void;
}

/**
 * Which guides an agent has in its context. Only for calls of the agent itself: a program would
 * take the guide in its place. Not saved, so a reopened session gets each guide once more.
 */
export function createWidgetGuides(
  read: ((lineageId: string) => Promise<AgentWidgetGuide | undefined>) | undefined,
): WidgetGuides {
  let told = new Map<string, string>();
  return {
    async after({ artifact }) {
      if (artifact === undefined || !read) return undefined;
      const known = told;
      // The operation itself succeeded; advice about it must not make it fail.
      const guide = await read(artifact).catch(() => {
        console.warn("Widget guide could not be read");
        return undefined;
      });
      // `known` is not the current map if the context was compacted meanwhile.
      if (!guide || known !== told) return undefined;
      const body = widgetGuideBody(guide);
      if (told.get(artifact) === body) return undefined;
      told.set(artifact, body);
      return widgetGuideNote(guide);
    },
    forget() {
      told = new Map();
    },
  };
}
