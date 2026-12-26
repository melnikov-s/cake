## Renderer implementation standard

Before implementing renderer UI:

1. Inspect `src/renderer/components`, especially `components/ui` for primitives
   and `components/ai-elements` for conversation, Markdown, code, tool, and
   source surfaces.
2. Identify the existing primitive, product component, Store, and Model that
   own the behavior. Existing one-off implementations are migration debt, not
   precedent.
3. Follow the architecture doc's
   [renderer state ownership](../architecture/cake-architecture.md#renderer-state-ownership)
   contract for state, Model/Store organization, and every chat surface.

### Transcript readers and background activity

A visible transcript reader owns its live subscription. Keep separate readers
(for example, two panes shown side by side) independent and share one stream
when they display the same conversation. A pane replacement can keep the covered
reader mounted to preserve scroll and drafts, but it must release transcript
demand while covered. Selection, runtime activity, and a remembered side chat
are not transcript demand.

Keep runtime readiness, turn activity and settlement, pending renderer
requests, and catalog signals independent of transcript delivery. Commands and
background workflows must not keep a transcript subscription alive. A returning
reader can render its warm projection while a new subscription catches up from
Pi's authoritative history and events.

A transcript without a subscription stays in memory so that reopening it is
immediate. `src/renderer/observers/idle-transcripts.ts` limits how many stay and
how much they hold; past either limit, the ones read longest ago are unloaded and
the next reader starts as for a session never opened. Visible, running and still
observed sessions stay, and so do permanent chats. Turn outcomes, drafts and the
scroll anchor live outside the transcript and survive. If the anchor was in an
earlier page of a paginated history, the chat reopens at its end.

A Store computed that nothing observes holds its last value until it is read
again. When one keeps transcript parts, read it in
`ConversationSessionStore.forgetTranscript`, or an unloaded transcript stays in
memory.

Sessions with equal model lists share one `ModelOptionCatalog`. Do not keep
per-session copies of data that is the same for many sessions.

### Tailwind and styling

- Tailwind utilities and shared UI primitives are the sole styling mechanism for
  renderer components.
- Do not add product-specific, layout, or component-specific CSS classes to
  `src/renderer/styles.css`. Do not create component stylesheets, CSS modules,
  CSS-in-JS, or inline styles for static presentation.
- `styles.css` is strictly restricted to Tailwind directives, theme variables and
  mappings, base element rules, keyframes, third-party integration selectors (such
  as Shiki syntax tokens), and browser or Electron behavior that Tailwind cannot express.
- Dynamic geometry may use a narrowly typed React style object, preferably to
  set CSS custom properties. It must not encode static colors, spacing,
  typography, borders, shadows, or other ordinary presentation.
- Compose conditional classes with `cn()` from
  `src/renderer/lib/utils.ts`. Do not manually concatenate class strings.
- Reuse existing semantic theme tokens. A new semantic color requires light
  and dark variables plus an `@theme inline` mapping. Do not hard-code product
  colors in components.

### Components and controls

- Whenever introducing a visual or interactive pattern, it must be created as a
  shared UI component in `src/renderer/components/ui/` and added to the component
  catalog. Never build one-off, inline interactive elements or feature-local
  substitute widgets.
- Feature TSX files must **never** render raw interactive HTML elements directly
  (e.g. `<button>`, `<input>`, `<select>`, `<textarea>`). All interactive
  surfaces must compose authoritative components from `src/renderer/components/ui/`
  (`Button`, `IconButton`, `NavItem`, `DisclosureTrigger`, `ActionCard`, `Chip`,
  `Input`, `Select`, `Textarea`, `Switch`, `SegmentedControl`, `Badge`, `Card`,
  `Callout`, `Dialog`, `Popover`, `EmptyState`, etc.).
- Raw HTML interactive elements are strictly restricted to the internal
  implementation of authoritative primitives in `src/renderer/components/ui/`.
- Compose the closest existing primitive or product component before creating
  a component. Do not recreate an existing control, source viewer, syntax
  highlighter, layout primitive, or interaction under another name.
- Do not create a feature-local button, input, select, textarea, dialog,
  popover, tooltip, toggle, loading treatment, code viewer, or source viewer
  when an authoritative component exists.
- Add a component only when it has a genuinely distinct responsibility that
  cannot be expressed by composing or extending the existing component set.
- A feature source file exports exactly one named React component.
  Independently meaningful subcomponents belong in separate files. Exceptions
  are cohesive compound primitive APIs, the centralized icon catalog, and tiny
  private render helpers with no independent responsibility.

### Icons

- `src/renderer/components/ui/icons.tsx` is the sole icon authority.
- Do not define inline SVGs, SVG path data, icon wrapper components, Unicode
  glyph substitutes, or feature-local icon components. Add a missing icon to
  the shared catalog and reuse it.
- Decorative icons must be `aria-hidden`. Icon-only actions must use the shared
  `IconButton` and provide a tooltip and accessible name.
