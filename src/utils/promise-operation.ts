import { AsyncLocalStorage } from "node:async_hooks";
import { Context, Effect, Tracer } from "effect";

const calling = new AsyncLocalStorage<Context.Context<never>>();

/**
 * Runs promise code that calls back into Cake, such as an agent with its tools. What it starts
 * with `callingOperation` then belongs to the operation that called it.
 */
export const carryOperation = Effect.map(Effect.context<never>(), (context) => {
  // Only the operation: promise code gets no services or log settings this way.
  const operation = Context.addOrOmit(
    Context.make(Tracer.Tracer, Context.get(context, Tracer.Tracer)),
    Tracer.ParentSpan,
    Context.getOption(context, Tracer.ParentSpan),
  );
  return <A>(call: () => A): A => calling.run(operation, call);
});

/**
 * `Effect.runPromiseWith` for callbacks from promise code. The context is often from long ago,
 * when a session opened. The operation is the one whose promise code is calling now, if any.
 */
export const runInOperationWith =
  <R>(context: Context.Context<R>) =>
  <A, E>(effect: Effect.Effect<A, E, R>, options?: { readonly signal?: AbortSignal }) =>
    // SAFETY: Only the parent span is left out of the context, and no effect requires one.
    Effect.runPromiseWith(
      Context.merge(
        Context.omit(Tracer.ParentSpan)(context),
        calling.getStore() ?? Context.empty(),
      ),
    )(effect as Effect.Effect<A, E, never>, options);

export const runInOperation = runInOperationWith(Context.empty());
