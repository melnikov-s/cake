import { useEffect, useMemo, useState } from "react";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { describeError } from "../lib/error-details";
import type { ChatStore } from "../stores/ChatStore";
import type { ConversationHistoryStore } from "../stores/ConversationHistoryStore";

export function useFocusHistory(
  history: ChatStore["history"],
  todos: readonly ProjectTodo[] | undefined,
) {
  const cursor = todos && !history?.loading ? history?.nextCursor : undefined;
  const [attempt, retry] = useState(0);
  // A title/status refresh can replace focusedItems but cannot change a match.
  const scope =
    todos &&
    JSON.stringify(
      todos.map((todo) => [
        todo.id,
        todo.associations.filter((link) => link.kind === "source").map((link) => link.ref),
      ]),
    );
  const request = useMemo(() => {
    if (!todos || !history?.readAhead || cursor === undefined) return;
    return { history, todos, cursor, attempt };
  }, [history, scope, cursor, attempt]);
  const [result, setResult] = useState<{
    request: typeof request;
    page?: Awaited<ReturnType<ConversationHistoryStore["readAhead"]>>;
    error?: string;
  }>();
  useEffect(() => {
    if (!request?.history.readAhead) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (error: unknown) => {
      if (!signal.aborted) setResult({ request, error: describeError(error).message });
    };
    void request.history.readAhead(request.cursor, signal, request.todos).then((page) => {
      if (signal.aborted) return;
      if (page?.kind !== "match") {
        setResult({ request, page });
        return;
      }
      let applying = false;
      setResult({
        request,
        page: {
          kind: "match",
          continuesFocus: page.continuesFocus,
          apply: async () => {
            if (applying || signal.aborted) return false;
            applying = true;
            setResult(undefined);
            try {
              return await page.apply();
            } catch (error) {
              fail(error);
              return false;
            }
          },
        },
      });
    }, fail);
    return () => controller.abort();
  }, [request]);
  const current = request && result?.request === request ? result : undefined;
  return {
    page: current?.page,
    loading: Boolean(request && !current),
    error: current?.error,
    retry: () => retry((n) => n + 1),
  };
}
