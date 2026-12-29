import type { RootProjection } from "../models/RootProjection";
import type { Runtime } from "../runtime";

/** One subscription for the window, however many to-do links it draws. */
export const observeDiscussedTodos = (runtime: Runtime, projection: RootProjection) =>
  runtime.observe(
    (client) => client.projectTodos.observeDiscussed(),
    (update) => projection.discussedTodos.apply(update),
    {
      // Without an answer every to-do link opens its conversation, which reports what is wrong.
      reportFailure: () => {},
    },
  );
