/** What every Cake widget must satisfy, whether Pi's specialist or a session's own agent writes it. */
export const inlineWidgetLayoutRequirements =
  "Transparent outer shell; no card/banner. Responsive 320px–desktop, no overlap/horizontal page scroll. Use flex/grid, wrapping and min-width:0; absolute geometry only inside canvases. Viewport editors use height:100%, min-height:0 and flex:1 canvas; resize without remount/state loss. Outside a chat Cake pads the page by 16px: keep that for text and forms; a board, map or editor that fills its space removes it with body{padding:0} in its own CSS and insets its own text and controls. Text widgets use natural flow; avoid nested scrollbars.";

const inlineWidgetThemeRequirements =
  "Host supplies live theme before first paint, including System changes. Use semantic CSS variables: --background/foreground, --card/card-foreground, --primary/primary-foreground, --muted/muted-foreground, --border, --accent, --success, --attention, --warning, --destructive, --font-sans/mono. Use html[data-theme=light|dark], never prefers-color-scheme or frozen colors/root overrides. Cake prototypes use live tokens inside frames too; other apps keep supplied brand/data palettes selected by host theme.";

const inlineWidgetReactRequirements =
  "Default-export a React component using React and installed widget packages only; no installs/react-dom/host imports. Package assets bundle locally; @cake/assets/<package>/<directory>/ supplies runtime URLs. Prototype-ui uses its skill's modules/IDs. Widgets use @cake/artifact-sdk. Use accessible React/SVG with readable labels, keyboard/focus support and self-contained data/styles; no separate diagram artifact.";

const widgetSpeechRequirements =
  "Read-aloud: speak(text,{from}?) returns a Promise; pause/resume/stop controls it. Snapshot: status, chunk/chunks, start/end offsets, error. One speaker; unmount stops. Show errors; text remains readable. Display/request widgets have no speech.";

const widgetUpdateRequirements =
  'Save a change to part of the data with update, not the whole value: others then can change other parts meanwhile. Edits: [{op:"set",path:"/cards/0/title",value},{op:"remove",path}], JSON pointers, /- appends. Give list entries unique IDs that are never reused (crypto.randomUUID()). update rejects with error.conflict {path} if someone else changed the same place: catch it, keep what the user entered and let them choose.';

const inlineWidgetHtmlRequirements =
  "Complete HTML document with inline CSS/JS; no JSX/imports/packages/remote resources. Accessible DOM/SVG, transparent outer background, host theme variables. Artifact state: globalThis.cakeArtifact.read(), getSnapshot(), subscribe(listener), replace(value,expectedVersion), update(edits,expectedVersion,initialValue). Await hydration/read before editing; version 0 uses seed, saved null is real data. Save JSON with observed version; reread conflicts, never blindly retry. Async operations need async functions, not classic-script top-level await. Speech: globalThis.cakeSpeech. Display/request widgets have no durable state.";

export const widgetRequirements = (language: "html" | "react") =>
  `${inlineWidgetThemeRequirements} ${widgetSpeechRequirements} ${widgetUpdateRequirements} ${
    language === "html"
      ? inlineWidgetHtmlRequirements
      : `${inlineWidgetReactRequirements} useArtifactState(initialValue) returns {value, hydrated, version, save(value): Promise<State>, update(edits,expectedVersion?): Promise<State>, error}; wait for hydration before mounting an editor or saving, use value as authoritative data, and choose your own state format and save timing. useSpeech() from @cake/artifact-sdk returns the Read-aloud snapshot plus speak, pause, resume and stop.`
  }`;

export const inlineWidgetSandboxRequirements =
  "Sandbox: no parent DOM, Node/Electron/filesystem or fetch/XHR/WebSocket. Widgets use the token-bound Cake tools, state and speech bridges. Use cake.tools.call for structured Cake results; cake.session.getCurrent/subscribeCurrent follow this view; cake.composer.attach({label,itemId,data?,sessionId?}) adds an unsent item chip to a chat draft (cake.composer.targets() lists chats). Toolbar and speech: cake.view (id, surface, chat, canOpenFullscreen; openFullscreen() from a toolbar click), cake.actions.set([{id,label,icon?,disabled?,pressed?,prominent?,onSelect}]) puts buttons on Cake's toolbar; cake.dictation gives timed words and starts only from such a button; cake.chat.send({id,text,images}) sends one message per click to this view's chat; cake.chat.sendMarkdown?.({id,markdown,images,userImages}) sends Markdown that the user sees rendered, with footnotes as pop-ups and HTML comments only for the agent. cake.view.setTools([{name,description,inputSchema,outputSchema,handler}]) lets agents read this open view's live state with artifacts.call (React: useView, useActions, useDictation, useViewTools, useCake). Read the widget-sdk guide before using them. Prefer cake.events.subscribe or cake.poll.subscribe (1000–3600000ms) over setTimeout/setInterval. Host releases subscriptions when views close. Background work uses explicit artifact runtimes/schedules, not hidden views. Widgets cannot manage attachments or permissions. Display widgets have no Cake capabilities. Keep output self-contained; no remote requests.";
