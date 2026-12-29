# Native Excalidraw scene edits (0.18.1)

Use Excalidraw's native scene JSON as the artifact state, not a Cake drawing
protocol. The editor seed is only a starting value. Always inspect the latest
`artifacts.state.read` before an edit; manual edits are live state.
Ordinary creation and editing are fully documented in SKILL.md: use the skill
widget template and skeleton initialState for a new drawing, or its live-state
recipes to rename labels and append native shapes/text. Do not read this reference
or discover tool contracts for those routine operations. This reference is for
advanced scene/editor work.

## Document shape

```ts
{
  type: "excalidraw",
  version: 2,             // Excalidraw file format, NOT the storage CAS version
  source: "artifact",
  elements: [...],        // native editable objects, and those erased in the last 24 hours
  appState: { viewBackgroundColor: "#ffffff", gridSize: 20, gridModeEnabled: false, ... },
  files: { ... },         // native file IDs -> binary-file records with dataURL
  savedVersion: 12        // storage version the editor wrote; never set it yourself
}
```

The SDK `version` is the separate storage compare-and-swap version. Source
revision, scene format version, native element version, and storage version are
not interchangeable.

Keep unknown document fields and element `customData`. Preserve element IDs,
`seed`, native `version`/`versionNonce`, fractional ordering `index`, `groupIds`,
`frameId`, `boundElements`, text `containerId`, connector bindings and files
unless the requested edit specifically changes them. Excalidraw's file-export
serializer drops deleted elements and unused files. The template keeps unused files,
and keeps an erased element for 24 hours after its `updated` time, so that other open
copies learn that it is gone. Its next save after that drops the element. Do not serialize the
entire runtime appState: collaborators, Maps, file handles, APIs, DOM references,
hover/drag/edit state and viewport dimensions do not belong in storage.

## Construct new elements with the library

When writing renderer code or using an available library execution environment,
use `convertToExcalidrawElements`, not hand-written partial native objects. Ordinary
tool-based shape additions instead use the complete native element recipe in
SKILL.md; they do not require code generation or importing the library into
codemode. `artifacts.state.update` does not run the skeleton converter. Never
reintroduce a `skeleton` field into an initialized scene.

Explicit stable IDs help later surgical edits:

```tsx
import { convertToExcalidrawElements } from "@excalidraw/excalidraw";

const elements = convertToExcalidrawElements(
  [
    {
      id: "client",
      type: "rectangle",
      x: 60,
      y: 80,
      width: 180,
      height: 80,
      label: { text: "Client" },
    },
    {
      id: "service",
      type: "rectangle",
      x: 360,
      y: 80,
      width: 180,
      height: 80,
      label: { text: "Service" },
    },
    {
      id: "request",
      type: "arrow",
      x: 240,
      y: 120,
      points: [
        [0, 0],
        [120, 0],
      ],
      start: { id: "client" },
      end: { id: "service" },
      label: { text: "Request" },
    },
  ],
  { regenerateIds: false },
);
```

Before using converter output as an initial seed or staged state, JSON-roundtrip
the complete selected persistent scene: `JSON.parse(JSON.stringify(scene))`.
Native elements may have own `customData: undefined`; postMessage does not remove
it. Apply the same normalization to every save, preserving JSON metadata, recent deletion
tombstones and files.

The converter creates native defaults and reciprocal container/text/arrow
bindings. Verify the resulting IDs, text bounds, arrows, and ordering; the
converter may create additional bound label objects. Do not pass an entire
existing drawing through a skeleton converter to make one small edit.

## Surgical edits

1. Read current state and its storage version. Identify target IDs by label,
   frame membership, or explicit user reference. Ask when ambiguous.
2. Map IDs to their current array positions only after this read. A JSON-pointer
   index is a location in this exact snapshot, never a persistent identity.
3. Modify the smallest region. Preserve all unrelated objects verbatim, including
   intentionally deleted tombstones. `newElementWith(element, updates)` is the
   library helper for updating an existing element and bumping its native
   version, nonce and timestamp without changing its ID.
4. For document edits use bounded `artifacts.state.update` with the observed
   `expectedVersion`, including label/content changes. Keep native geometry and
   reciprocal bindings consistent when changing structure. Use `artifacts.replace`
   for editor source/behavior changes, not as the default document-editing path.
   Complex geometric edits should use native editor actions when available;
   don't launch a programming workflow just to rename a label.
5. On a version conflict reread, relocate the IDs, and reapply the intended delta.
   Never retry a stale full-scene overwrite against a newer version.
6. Read back accepted state and inspect the rendered candidate. Do not claim a
   persisted change on an SDK/storage error or from a preview alone.

For a label edit, update `text` and `originalText` together on the native text
object using a state update. The maintained editor template restores elements
with native binding repair and text-dimension refresh, bumps changed text versions,
and saves normalized wrapping/container placement. The agent need not calculate
font metrics or regenerate source. Leave `containerId` and the parent's
`boundElements` entry intact. Existing immutable editor implementations need a
one-time source revision to adopt this behavior; editing a skill file does not
patch already-published browser output. Connector endpoint geometry is relative to the connector's
`x`/`y`; moving a node requires native binding recalculation, not just changing
an arrow's global coordinates. Removing a node requires repairing reciprocal
bindings and attached labels. Prefer native editor actions for complex movement,
resizing, grouping, frame wrapping, and elbow-arrow routing.

## View, frames, and flow diagrams

- Scroll, zoom, selection, theme and tool belong to one open copy and are not
  stored. Drawings from earlier editor versions may still contain `selection`,
  `appState.selectedGroupIds` and `editingGroupId`; they are stale, and the next edit
  in the editor removes them. A stored `scrollX`, `scrollY` and `zoom` stay as the
  view in which the drawing opens. They never move an open copy.
- `appState` shares `viewBackgroundColor`, `gridSize`, `gridStep`,
  `gridModeEnabled` and `name` between open copies.
- `groupIds` represents groups; it is not a replacement for `frameId`.
- A native frame is an editable frame element with its own ID and name; children
  reference it via `frameId`. The skeleton converter also accepts a frame with
  `children: [existingChildId, ...]`. Include the referenced children in the same
  conversion input when creating a new scene, and use native Wrap selection in
  frame for live manual edits. Keep frame bounds and clipping intentional.
- Use frames for regions or steps, bound text for labels, and native bound arrows
  for flow direction. Keep diagrams small enough to read at the initial zoom;
  do not sacrifice editable relationships for a rasterized flowchart.
- For another independent drawing, use `widgets.instantiate` with
  `template: "excalidraw-artifacts"` and a new skeleton or native scene as
  `initialState`. This skill supplies the renderer; no prior artifact/editor link
  is needed. For a follow-up, edit the existing lineage instead.
- Excalidraw supplies selection, text entry, pan/zoom, free draw, shapes, arrows,
  grouping, frame tools, keyboard shortcuts, undo/redo, and Clear canvas. Keep
  these native controls available; do not recreate them as Cake operations.

## Mermaid

The installed Excalidraw package includes its Mermaid-to-Excalidraw dependency
and native Mermaid insertion UI. Prefer that native action for manual insertion
or paste supported Mermaid syntax. For an agent-generated conversion, use the
installed converter's actual exported API in the private generation branch,
then `convertToExcalidrawElements` on its returned skeleton and retain any returned
files. Inspect support and the rendered result: supported flows should become
editable objects; some unsupported diagram types may produce image output.
Do not claim arbitrary Mermaid diagrams become native editable shapes.

When adding a Mermaid flow to an existing scene, offset only the new objects,
choose noncolliding IDs, preserve their internal bindings, append them in correct
order, and leave the old objects untouched. Never replace an existing frame with
a new whole-canvas conversion to change one node. No Mermaid-specific Cake tool
or application dependency is required; additional directly imported packages
must be installed with user authorization in the widget package environment.

## Undo, clearing, and export

The template applies external updates with native `CaptureUpdateAction.NEVER`,
without remounting or clearing native history. Undo therefore takes back only what
was done in that copy, never an agent's or another device's edit.
User undo/redo produces ordinary live saves. Native undo is editor-local, not a
second persistent artifact revision history; after reopening, saved state is
restored but the old native undo stack is not.

Only clear when the user asks. Use native Clear canvas for manual clearing; an
agent clear should be an explicit staged state edit, preserving unrelated document
metadata and using native deletion semantics where undo is intended. Deleting the
artifact is not the same as clearing its drawing. Do not reset the initial seed
or remove the artifact link to clear a saved canvas.

Use the native Excalidraw menu for PNG, SVG, and editable `.excalidraw` exports. PNG and SVG may optionally embed the editable
scene through Excalidraw's export settings. Exporting a file is not an artifact save and does not publish a source
revision. The host must support generic sandbox file downloads/Blob URLs; if it
does not, report the capability blocker rather than hiding export or inventing a
library-specific Cake tool. Images must use retained local/data assets, not remote
fetches; font resources come from the template's `@cake/assets/…` import.

## Save behavior and review checklist

The template waits for SDK hydration, debounces changes, and runs one save at a time.
A copy remembers the stored drawing as it last took it in. When a newer version
arrives, it compares both the stored and its own drawing with that ancestor and
merges them per element and field:

- A change made on one side is kept, whether or not the element's native `version`
  was raised. That is why agents need not raise it.
- If both sides changed the same field, the local value wins, because it is saved
  later. `boundElements` keeps the additions of both sides.
- A deletion is the field `isDeleted`, so it survives a move of the same element.
- An element erased more than 24 hours ago is left out of a save. That alone never
  causes a save. A copy without own changes to such an element drops it as well.
- An element being drawn, resized or typed into is updated in place; Excalidraw
  holds on to that object.
- An arrow between two shapes that were moved on different devices keeps one
  device's route. Moving either shape again reroutes it.

A save that loses the race for a storage version merges the winner and saves again,
without a message. Any other failure keeps the edits on the canvas for Retry saving
drawing. While a save is running, newer versions wait for its result.

`savedVersion` equals the storage version if the editor wrote that version. Any
other version came from an agent: then changed text is laid out, missing element
fields and drawing order are filled in, and the result is saved. An editor's own
layout is never redone, because devices measure text slightly differently and would
keep correcting each other. Text is measured only after its font has loaded.

The native editor stays mounted through a transient disconnect, and the SDK's
`read()` backs Reconnect drawing. Do not remove these guards when adapting the template.

Check loading/error state, drag/text edits, edits during a save, failed-save retry,
disconnect/reconnect with an unchanged or newer version, external edits during a
stroke and during a pending/in-flight save, two open copies with separate views,
bound arrows/labels, frames, undo/redo, clear, fonts, and each export format. Saving is automatic and silent; Retry saving drawing appears only after
a save failure. Confirm the latest edits with `artifacts.state.read` before closing
if persistence is important: the 200 ms debounce and best-effort close flush cannot
guarantee a reply after frame/application teardown.
