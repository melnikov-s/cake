import { withoutSqliteWarning } from "../../../src/services/worktrees/log-tail";

/** The production Durable SQLite adapter causes Node's SQLite warning. All other stderr is unexpected. */
export const unexpectedNodeStderr = withoutSqliteWarning;
