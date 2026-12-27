import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Option, Schema } from "effect";
import { jsonObjectSchema } from "../../../contracts/serialization/json-contract";
import type { ChatSourceRuntime } from "../../integrations/chat-source";

const decodeCall = Schema.decodeUnknownOption(jsonObjectSchema);

export const afterToolExtension =
  (afterTool: ChatSourceRuntime["afterTool"]): ExtensionFactory =>
  (pi) => {
    pi.on("tool_result", (event) => {
      const { toolName, parentToolCallId, input, content, structuredContent } = event;
      // The model reads only what the tool that made this call returns.
      if (parentToolCallId !== undefined) return undefined;
      const text = content.map((block) => (block.type === "text" ? block.text : "")).join("");
      const cakeCall = toolName === "cake" ? Option.getOrUndefined(decodeCall(input)) : undefined;
      const reminder = afterTool({ text, ...(cakeCall ? { cakeCall } : null) });
      if (!reminder) return undefined;
      return {
        content: [...content, { type: "text", text: reminder }],
        ...(structuredContent === undefined ? null : { structuredContent }),
      };
    });
  };
