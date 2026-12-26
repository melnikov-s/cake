import type { JsonValue } from "../../contracts/serialization/json-contract";
import type { AgentControlSource, AppControlHost } from "./app-control-data";
import { appControlRegistry } from "./app-control-registry";
import type { ControlContext } from "./control-definition";
import { agentActionReceipt } from "./control-receipts";
import { toJsonValue } from "./control-json";

export class AppControlBridge {
  constructor(private readonly host: AppControlHost) {}

  supports(command: string): boolean {
    return appControlRegistry.has(command);
  }

  async invoke(
    untrustedInput: unknown,
    source?: AgentControlSource,
    recordNotice?: ControlContext["recordNotice"],
  ): Promise<JsonValue> {
    const context: ControlContext = { host: this.host };
    if (recordNotice) context.recordNotice = recordNotice;
    if (source) context.source = source;
    const execution = await appControlRegistry.invoke(untrustedInput, context);
    if ("value" in execution) return execution.value;
    const { result } = execution;
    if (source && result.ok && result.command !== "notifications.send") {
      const receipt = agentActionReceipt(this.host, result, source);
      if (receipt) {
        const notice = {
          kind: "agent-action" as const,
          title: `Agent action · ${source.title}`,
          detail: receipt.message,
          sessionId: receipt.targetSessionId ?? source.sessionId,
        };
        if (source.projectPath) Object.assign(notice, { projectPath: source.projectPath });
        const recording = recordNotice?.(notice);
        this.host.presentation.showAgentAction({ source, ...receipt });
        await recording;
      }
    }
    return toJsonValue(result);
  }
}
