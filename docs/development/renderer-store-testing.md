# Renderer workflow integration testing

Use [`project-settings-dialog.test.tsx`](../../tests/app/renderer/project-settings-dialog.test.tsx) as the pilot for renderer workflow tests. Start at the real React product surface, not at a Store method. The goal is fewer valuable tests proving user workflows, without duplicating them in separate component and Store suites.

## Contract

1. Mount the real `RootStore` with `createRendererStoreFixture` and render the real feature component.
2. Use real projection Models and collaborating Stores, with coherent authority records from focused fixture builders.
3. Replace only external service boundaries using typed `Client` overrides.
4. Establish initial authority and surface state in a small feature-specific fixture. Opening a surface during setup is fine; do not perform the behavior under test there.
5. Drive workflow actions through accessible UI controls with React Testing Library and `user-event`.
6. Assert visible results and important service-boundary effects, not internal Store fields or calls to peer Stores.
7. Unmount React before disposing the Root fixture; use `using` for automatic cleanup.

Do not mock or hand-assemble Stores, Models, parent callbacks, or Store context. Do not mock internal modules with `vi.mock`. Do not use `as unknown as Client`; `createTestClient` validates service overrides and fails on unexpected service calls. Shared setup should expose the user interaction driver, not a facade for invoking workflow Store methods.

## Convert and consolidate

- Replace direct Store and mocked-component coverage of the same workflow rather than retaining parallel suites.
- Select meaningful user journeys, not a one-for-one translation of every old test.
- Preserve important failure, cancellation, and stale-result contracts when they affect the user. Drive their triggering action through the UI and control service completion with deferred promises, not elapsed-time sleeps.
- Drop implementation-only assertions; do not delete a meaningful contract merely because exercising it through the UI is harder.
- Do not add tests solely proving a removed feature is absent.
- Existing Store suites are migration backlog, not the template for new renderer workflow tests. Retain a narrowly documented regression when it has no honest replacement; do not invent UI wiring or mock a native editor just to delete its old test.

## Fixtures and service fakes

- **Fixture builders** create valid plain authority records. Share a builder when more than one test needs the shape; keep scenario-specific facts visible in the test.
- **Models and Stores** are real and freshly instantiated for every test. Never share mutable instances.
- **Service fakes** represent external authorities, such as Saved Draft storage. Return realistic responses and deliver projection updates when the real authority would do so; do not manufacture impossible state combinations.
- **The root fixture** owns common composition, projection initialization, typed Client construction, and disposal. Keep feature rendering and scenario defaults in small local fixture factories until there is demonstrated reuse.

## Choose the execution environment

React workflow tests live under `tests/app/renderer` and run with `pnpm test`. They integrate the real in-process renderer while replacing external services. See the [test policy](agent-verification.md#test-policy).

Test focus, keyboard input, controlled inputs, popovers and dialogs here too. Use an Electron spec only for what jsdom cannot prove: real layout, scrolling, real text selection, frames, native windows, or starting and quitting the built app. State that reason in the spec, and extend an existing one before adding another. Build the application before running it.

Main/domain/service behavior outside React still belongs at its real integration boundary. Reserve `tests/integration` for tests driving real external services such as Git, Pi, subprocesses, bundlers, or network servers. This renderer policy does not imply routing backend-only behavior through an unrelated UI.

## Test the backend and the window together

Use the full-app harness in `tests/full-app` when a behavior needs both halves of Cake: something
is saved and restored, the agent runs a tool, a model answers, a chat continues after a restart.
It runs the production main process, backend, RPC and window in one Vitest process, on jsdom. Only
Electron, the model provider and the network are stand-ins. When a typed `Client` override shows
the same behavior, use the renderer fixture above: it takes a tenth of the time.

```ts
it("keeps an answer after a restart", async () => {
  const cake = await startCake({ projects: ["shop"] });
  await cake.user.type(await newSession(cake, "shop"), "Hello{Enter}");
  (await cake.model.nextTurn()).say("Hi.").end();
  await screen.findByText("Hi.");
  await cake.restart();
  await cake.user.click((await showSessions(cake)).getByRole("button", { name: /^Hello/ }));
  await screen.findByText("Hi.");
});
```

- `startCake` creates its own home, Pi folder and projects, and closes Cake when the test ends.
  `state` adds saved application state and `files` writes anything else before Cake starts.
- `cake.model.nextTurn()` waits until Cake asks the model. The turn stays open until `end()`, so a
  test can look at the screen before the first word, between two words and during a tool call.
- `cake.savedState()` reads what Cake would load next time. Choices show before they are saved, so
  read it inside `waitFor`.
- `cake.system` answers dialogs and menus and lists opened links and notifications.
- `harness/navigation.ts` has the common steps. Add one there when a second test needs it.
- Act as the user and wait with `findBy…` or `waitFor`. Never wait for a fixed time. Only the direct
  result of a click or key can be checked at once. What the backend sends arrives in parts, so wait
  for each part: the first item of a list does not mean that the second is there.
- jsdom loads no CSS. Copies of a control for other window widths all exist, so limit a query to
  its region.
- `cake.user.click` waits until the control is enabled and takes clicks. It fails if Cake has
  replaced the control since you found it.
- Before you expect that something is absent, wait for what replaces it. An empty screen that is
  still loading passes too.
- A session keeps changing for a moment after you reopen it. The window shows its own copy until the
  saved one arrives, and the message field takes focus once the session is ready. Wait for the saved
  content, and test the keyboard before you reopen.
- `getByRole` is slow on very long lists. Search in the model picker first, as `chooseModel` does.

It has one main window and no layout. Keep positions, scrolling, text selection, real drags,
widget and artifact frames, the Browser and VS Code views, other windows, native menus and
separate processes in Electron. An unsupported Electron call fails with its name.

Run one with `pnpm validation:run -- vitest run --project full-app tests/full-app/<name>.test.ts`.
