import type { CakeInterviewOperationOptions } from "../../contracts/interviews/interview-agent-control";
import { Schema } from "effect";
import {
  InterviewDefinition,
  InterviewEntry,
  InterviewResult,
  validateInterviewResponse,
  type InterviewRecord,
} from "../../contracts/interviews/interview";
import { jsonValueSchema } from "../../contracts/serialization/json-contract";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import type { CakeOperationHost } from "../../contracts/agent/cake-operation-context";

export function createCakeInterviewOperations(
  host: Pick<CakeOperationHost, "appendEntry" | "origin" | "settleInterview">,
  options: CakeInterviewOperationOptions,
): CakeOperationDefinition[] {
  return [
    {
      command: "interview.open",
      topic: "interview",
      summary: "Ask structured questions",
      guidance: [
        "When requirements gathering involves multiple questions or design decisions, use an interview. Present recommended defaults first. Collect independent answers in one structured form.",
        "Ask one question at a time only when later questions depend on earlier answers or the user wants to discuss each decision. Use chat for follow-up questions that depend on submitted answers.",
        "Fields are optional: schema must accept {}. Selects allow freeform; recommended choice first, no Other option needed. multiple: true takes several and answers with an array.",
      ],
      inputSchema: Schema.Struct({ request: InterviewDefinition }),
      examples: [
        {
          input: {
            request: {
              protocol: "cake.request/v1",
              id: "deployment-settings",
              title: "Deployment settings",
              responseSchema: { type: "object", properties: { region: { type: "string" } } },
              view: {
                type: "form",
                fields: [
                  {
                    id: "region",
                    label: "Region",
                    type: "select",
                    options: [{ value: "us-east-1", label: "US East" }],
                  },
                ],
              },
              fallback: { markdown: "Choose a deployment region." },
            },
          },
        },
      ],
      result:
        "The validated response and interview invocation ID, or an explicit cancelled result.",
      waitsForPerson: true,
      limitations: [
        "Interview widgets have no network, filesystem, Node, Electron, parent, or Cake API access.",
      ],
      async execute(input, context) {
        // SAFETY: CakeOperationRegistry decoded input with InterviewDefinition.
        const { request } = input as { request: InterviewDefinition };
        const { sessionId, assistantEntryId } = context.runtime;
        if (!sessionId) throw new Error("The Cake session is not ready");
        const origin =
          host.origin?.(context.toolCallId) ??
          (assistantEntryId ? { assistantEntryId, toolCallId: context.toolCallId } : undefined);
        if (!origin) throw new Error("An interview requires an originating assistant message");
        const record: InterviewRecord = {
          id: context.toolCallId,
          sessionId,
          request,
        };
        const entry = Schema.decodeUnknownSync(InterviewEntry)({
          ...record,
          origin,
        });
        await host.appendEntry(
          "cake.interview/v1",
          Schema.decodeUnknownSync(jsonValueSchema)(entry),
        );
        const ask = () => options.requestInterview(record, context.signal);
        const value = await (context.waitForPerson ? context.waitForPerson(ask) : ask());
        if (value === undefined && context.signal.aborted)
          throw context.signal.reason instanceof Error
            ? context.signal.reason
            : new Error("The interview ended because its turn was interrupted");
        const result = Schema.decodeUnknownSync(InterviewResult)(
          value === undefined
            ? { interviewId: record.id, cancelled: true }
            : {
                interviewId: record.id,
                cancelled: false,
                value: validateInterviewResponse(request.responseSchema, value),
              },
        );
        await host.settleInterview?.(result);
        return result;
      },
    },
  ];
}
