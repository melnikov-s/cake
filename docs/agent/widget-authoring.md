# Widget authoring

For generated widget source, repairs or capability questions. [Interactions](interactions.md) chooses the surface; [themes](widget-theme.md) covers live styling; [attachments](widget-attachments.md) covers chat slots and Workspace tabs; [SDK](widget-sdk.md) covers Cake calls, events, polling and composer items.

## Language and review

`widgets.present` accepts `widget.language:"html"` for a complete self-contained document with inline CSS/JavaScript: no JSX, imports, packages, external scripts or bundling.
React is the default for installed libraries, component-heavy UI and prototype manifests. Both use the widget sandbox, browser/visual acceptance, immutable revisions, fallback and retained accepted PNG. Replacements preserve language.
Give the specialist verified facts, audience, goal, bounded data, interactions and fallback; not a diary or invented facts. Only already-installed libraries are available; dependency authorization happens outside the private generation branch.

Permanent Project Chat and Global Chat publish directly with `widgets.present`; use `widgets` or `widgets.present.help` for discovery. Their specialist receives the supplied brief/data, not inherited chat history. The accepted widget appears on the successful tool result. `widgets.attach` places the same widget instance in chat slots; there is no separate Session Plugin renderer or SDK. `artifacts.commands` discovers the Cake bridge, not direct widget publishing.

## Sessions run by another integration

There is no specialist. `widgets.present` takes `source` (or a prototype's named `files`), renders it privately and returns a screenshot and a candidate. Check it, then call `widgets.present` with `{"accept":"<candidate>"}` to show it. `artifacts.replace` takes the complete revised `source`, not `instructions`. `widgets.present.help` has the source rules.

## Saved JSON state

HTML uses `globalThis.cakeArtifact.read()`, `getSnapshot()`, `subscribe(listener)`, `replace(value,expectedVersion)`. Await hydration/read before mounting an editor or saving. Version zero uses seed; saved null is real data. Save against the observed version, reread conflicts, never blindly retry.
React uses `useArtifactState(initialValue)` from `@cake/artifact-sdk`: value, hydrated, version, save and error. The hydrated value is authoritative; choose the JSON format and save timing.
Display/request widgets have no durable artifact state. Source revisions and live lineage state are separate; a pinned source view may still show current saved state.

## Errors and repair

Runtime errors and unhandled rejections stop only that view. Retry reloads with saved state. Repair sends its exact widget reference/revision and bounded diagnostic to Global Cake Chat, preserving the instance and attachments. Legacy saved Session Plugin records remain untouched for a separate data migration; they are not mounted by the new system.

## Links and downloads

Ordinary `<a href="https://…" target="_blank">` links, including React links, open through the viewing device's host. `window.open(url)` also opens through that host but returns null.
Do not rely on popup handles, document.write, named-window reuse or window features. Downloads and local hashes remain ordinary anchors; do not replace them with window.open. No opener, parent DOM, Node or Electron access is implied.

## Read aloud

Inline and attached widgets use the configured voice: HTML `globalThis.cakeSpeech`; React `useSpeech()` from `@cake/artifact-sdk`. Request speech in the brief.
Provide speak(text,{from}?), pause, resume and stop. speak returns a Promise; snapshot includes status, error, chunk/chunks and start/end offsets for sentence highlighting. Keep text readable when speech fails.
Only one speaker runs; unmount/close stops it. Missing output configuration gives a readable error. No microphone, voice choice or audio-file capability is granted; display/request widgets have no speech.

## Prepared skill templates

A loaded skill may supply widget.json with language and skill-relative source. Cake prepares its renderer once per session, at startup or on first use, from already-added widget libraries; ordinary creation reuses retained output. If Cake refuses the template, use widgets.present.
Use the skill's complete `widgets.instantiate({template,id,title,initialState,fallback})` call and data instructions directly. Each instance is an independent document.
No artifact/editor search, extra renderer reads, codemode generation, package/settings discovery or silent install/substitute. Setup failures remain explicit. This is generic skill/library support, not a built-in drawing-library integration.
