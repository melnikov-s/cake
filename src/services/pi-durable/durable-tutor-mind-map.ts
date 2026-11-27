import { defineTool } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import {
  TUTOR_SET_MIND_MAP,
  tutorMindMapLimits,
  type TutorMindMap,
  type TutorMindMapInput,
} from "../../contracts/tutor/tutor-mind-map";

const uuid = Type.String({ format: "uuid" });
const nodeId = Type.String({ minLength: 1, maxLength: tutorMindMapLimits.id, pattern: "^\\S+$" });

export const tutorMindMapInstructions =
  "On “Generate Mind Map” or after a useful diagnostic or chapter milestone, call tutor_set_mind_map for the active scope. Use a compact concept graph with prerequisite edges directed from foundation to dependent and no prerequisite cycles. Reuse concept IDs when refreshing the same map. Link known active skill IDs, use earned mastery only, and use 0 for concepts without mastery evidence. In book chapters cite verified printed pages or ranges (such as 76–79); omit pages for topics. Do not print the graph in chat. “Drill in Tutor” is a navigation command, not a learner answer: begin with one targeted Socratic question on the named concept.";

export function tutorMindMapTool(setMap: (input: TutorMindMapInput) => TutorMindMap) {
  return defineTool({
    name: TUTOR_SET_MIND_MAP,
    description:
      "Replace the active topic or book chapter's prerequisite graph and show it in Mind Map.",
    parameters: Type.Object(
      {
        itemId: uuid,
        chapterId: Type.Optional(uuid),
        nodes: Type.Array(
          Type.Object(
            {
              id: nodeId,
              label: Type.String({ minLength: 1, maxLength: 160 }),
              summary: Type.String({ minLength: 1, maxLength: tutorMindMapLimits.summary }),
              level: Type.Integer({ minimum: 0, maximum: 5 }),
              skillId: Type.Optional(uuid),
              pages: Type.Optional(Type.String({ maxLength: tutorMindMapLimits.pages })),
            },
            { additionalProperties: false },
          ),
          { minItems: 1, maxItems: tutorMindMapLimits.nodes },
        ),
        edges: Type.Array(
          Type.Object(
            {
              from: nodeId,
              to: nodeId,
              relation: Type.Optional(
                Type.Union([Type.Literal("prerequisite"), Type.Literal("related")]),
              ),
            },
            { additionalProperties: false },
          ),
          { maxItems: tutorMindMapLimits.edges },
        ),
      },
      { additionalProperties: false },
    ),
    replay: "unsafe",
    executionMode: "sequential",
    async execute(input) {
      const { nodes, edges } = setMap(input);
      return {
        output: [
          {
            type: "text",
            text: `Saved Mind Map: ${nodes.length} concepts, ${edges.length} connections.`,
          },
        ],
      };
    },
  });
}
