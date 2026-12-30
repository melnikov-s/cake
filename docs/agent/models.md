# Models

## Presets and references

models.list: presets, then turned-on integrations. models.info: one preset. Omit overrides unless requested; strings are preset names, not model IDs. Explicit model settings use provider/modelId/thinkingLevel/fastMode.
Sessions/children/workflow agents and project workers use the configured preset; Cake Chat workers use its Subagent default (inherit chat unless changed).
The sessions that a merge queue starts have [a model setting of their own](auto-merge.md#the-model-of-these-sessions).
A preset, including the default, can run on an integration instead of Pi. If that integration is off or no longer offers the model, the launch fails, names the preset and creates nothing. Report it and ask; never retry on another model or provider, which can change who gets billed.
The default is the newest unexpired temporary default, or else models.defaultPreset. "Use X for the next five hours": settings.models.get, then settings.update `models.temporaryDefaults` with the whole list, newest first: `[{"presetId":"…","until":"2026-01-31T15:00:00Z"}]`. Omit until to keep one until removed; `[]` returns to models.defaultPreset. Updating models.defaultPreset clears the list. Existing sessions keep their model.
models.reference produces message chips without launching/switching models. To launch one, pass the JSON between its `<cake-model>` tags unchanged as model. A reference alone is not launch permission.
Never rebuild it from a preset name or drop a field: edited settings would be lost, and without integration it means a Pi model with the same ID. [Model reference details](model-generation.md#model-references) covers canonical text and snapshots.

## Use an integration

Built-ins: Claude (`cake.claude`), Codex (`cake.codex`) and Antigravity (`cake.antigravity`). For the local Codex harness, use `models.list {"integration":"cake.codex"}`, not Pi’s `openai-codex` provider. Codex uses its own sign-in. It can generate images in the conversation and normally saves the originals itself. The command sandbox defaults to full access; use the model’s `sandbox` option to narrow it. Use Codex in a Project Session, not a permanent chat.

"Use Aquifer" needs no reference:

1. models.list {}: find its ID under Integrations.
2. models.list {integration}: its models, their options and its default. query, offset and limit apply.
3. sessions.create with model `{"integration":"aquifer","provider":"…","modelId":"…","thinkingLevel":"off","options":{…}}`. Omit provider and modelId for its default, options for theirs. thinkingLevel stays off; an integration's reasoning effort is one of its options.

sessions.create-child, session.create and subagents.start take the same model. So do widgets.present, html.present and artifacts.replace, to [have it build a widget](widget-authoring.md#build-with-a-model-the-user-names).
Not listed: settings.integrations.list says whether it is off, failed or missing. A refused launch creates nothing and says why. Report either; never fall back to Pi, a preset or another integration.
Options that hold credentials are never listed. Only users set them, in a preset; a reference names them in withheldOptions and the launch reads them from that preset.

## Plan usage

`models.plan-usage {}`: for each subscription plan, the share used and reset time of every limit, when it was read, or why it is unavailable. Use it to plan long work or choose between plans the user allows; it is no permission to switch models. Answers are reused for two minutes, so don't poll: to act when a plan runs out or is back, [set a trigger](delivery-details.md#time-event-or-result). unavailable means unknown, not used up. Codex's numbers come from the Codex program's own sign-in, which can be another account than Pi's: say so when you rely on them.

## Token usage

`models.token-usage {period, by?, project?, kind?, model?}`: where the user's tokens went. period is today, 7-days or 30-days. by is a list of project (default), kind and model; several make a cross table. The other fields narrow it, for example `{"period":"7-days","by":["kind"],"project":"shop"}`.

messages has what a message costs: all, byContext, averageCostParts, firstMessages and expiredCache. A message is everything from one prompt, by the user or another agent, until the next; a step is one model response, and the context of the first step decides the range. typical is the median. It follows project, kind and model, but not by. all and byContext leave out firstMessages, which start a session, and expiredCache, which had to save most of their context again after a break. notIncluded names integrations that don't report messages.

costUsd is an estimate at public API prices, not what the user paid: say so. tokensWithoutPrice counts tokens that it leaves out because nobody knows their price. missing names integrations whose sessions are not in the numbers. The scan reads every saved session of the period, so run it when the user asks, not to check your own usage (`session.usage`). The answer is reused for two minutes.

## Switch an existing session

`sessions.set-model {sessionId, model}` accepts a preset name or explicit settings. Validate the receipt: idle targets change only; active targets stop, await provider/tool termination, set the model, and receive exactly one Continue. Do not send another Continue. History and queued human input survive; no settings are edited.

Self-switch returns `accepted` so its tool result can finish before cancellation. `sessions.model-switch-status {sessionId}` reports the latest handoff stage and outcome; `continued` proves turn admission, not a successful answer. Failed configuration can leave a partial change; inspect the reported stage, do not assume rollback. Receipts are process-local; null after release/restart is not success.

Project/Automation sessions, discussion Side Chats and permanent Global/Project chats are supported. Private subagents have launcher-owned single-turn lifetimes, so cancel/relaunch through their owner rather than switch them in place. Switch requests for private subagents fail before stopping anything.

## Images and classifiers

To make an image from text, use [images.generate](model-generation.md#make-an-image-from-text), in any session. For reference images and classifiers, use Pi's codemode:

models.select-non-chat: image/classifier preference; use result.model in Pi's codemode API. Null means discover available models. Unavailable requested/preferred model: ask before billed substitution.
Read Pi's generation API when needed; do not invent auth/providers. Check stopReason/errorMessage; show native image blocks inline, never base64 prose.
Save only when requested, using original bytes and verified destination; never silently regenerate billed images.
[Generation workflow](model-generation.md): preference precedence, codemode call shape, credentials, classifier calls, original-byte saving and errors.
