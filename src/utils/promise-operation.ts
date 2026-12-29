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
 * The context for what promise code starts in Cake. The saved one is often from long ago, when a
 * session opened. The operation is the one whose promise code is calling now, if any.
 */
export const contextOfCall = <R>(saved: Context.Context<R>): Context.Context<R> =>
  // SAFETY: Only the parent span is left out of the context, and no effect requires one.
  Context.merge(
    Context.omit(Tracer.ParentSpan)(saved),
    calling.getStore() ?? Context.empty(),
  ) as Context.Context<R>;

/**
 * `Effect.runPromiseWith` for callbacks from promise code. Take the context from an Effect of
 * Cake: it holds the log, and without it messages are lost.
 */
export const runInOperationWith =
  <R>(context: Context.Context<R>) =>
  <A, E>(effect: Effect.Effect<A, E, R>, options?: { readonly signal?: AbortSignal }) =>
    Effect.runPromiseWith(contextOfCall(context))(effect, options);

export type RunInOperation = ReturnType<typeof runInOperationWith<never>>;
