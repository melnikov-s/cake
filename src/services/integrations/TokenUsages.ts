import { Context, type Effect } from "effect";
import type {
  TokenUsageError,
  TokenUsageReport,
  TokenUsageRequest,
} from "../../contracts/models/token-usage";

/**
 * Where the tokens of Cake's sessions went. Only read when asked. One scan runs at a time, and it
 * stops when nobody waits for it any more.
 */
export class TokenUsages extends Context.Service<
  TokenUsages,
  {
    readonly read: (request: TokenUsageRequest) => Effect.Effect<TokenUsageReport, TokenUsageError>;
  }
>()("cake/services/integrations/TokenUsages") {}
