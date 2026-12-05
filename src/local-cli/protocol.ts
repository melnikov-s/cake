import type {
  cakeToolEnvelopeSchema,
  CakeOperationImageContent,
} from "../contracts/agent/cake-operation";
import type { JsonValue } from "../contracts/serialization/json-contract";

export const version = "cake.cli/v1";

export type Envelope = typeof cakeToolEnvelopeSchema.Type;
export type Request =
  | { readonly action: "identify" }
  | { readonly action: "call"; readonly envelope: Envelope };

export interface ToolSuccess {
  readonly ok: true;
  readonly command: string;
  readonly result: JsonValue;
  readonly images?: readonly CakeOperationImageContent[];
}
export type ToolReply = ToolSuccess | ReturnType<typeof failure>;
export const maxRequestBytes = 1_048_576;
// Cake results can include four 8 MB images encoded as base64, plus JSON metadata.
export const maxResponseBytes = 46_000_000;
export const probeTimeoutMs = 1_500;
export const callTimeoutMs = 305_000;

export interface InstanceInfo {
  readonly id: string;
  readonly pid: number;
  readonly profile: string;
  readonly launch: "release" | "debug" | "preview";
  readonly host: "local" | "remote";
}

export const failure = (code: string, error: string) => ({ ok: false as const, code, error });
