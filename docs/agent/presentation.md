# Presentation

## Text, images and files

app.user-selection reads highlighted Cake text.
Use Markdown/GFM, Mermaid and $ math; no raw HTML/JSX. Use $...$ and $$...$$, not backslash-parenthesis/bracket math delimiters.
Images: ![description](/absolute/path), inline; ~/ also works. Encode spaces as %20. Images linked from a managed worktree still load after cleanup deletes it. Do not copy images into the workspace merely to show them; native generated image blocks also display inline.
Other files: relative Markdown links; ranges use #L5-L10,L20-L25, diffs ?view=changes&side=before. Use absolute paths only outside the Working Directory; those open read-only.
Requested file deliverables remain files, not decorative HTML. Ordinary plans/reports stay in chat.

## Sources and existing artifacts

The system prompt lists every Cake link form. Build a link from its form and the ID in a result; message refs are links already. Any other cake:// link shows only its label. Reports: exact original ref labeled "Full agent response"; never internal reminder/private Pi ID.
Subagent links use the public parent/handle and exact original message when available. If only a public conversation ref exists, use it without inventing a message.
messages.present explicitly shows a source without rereading; source expansion is not model inspection. Incoming reports need no recap or relay: they are minimized at their place in the conversation. Side chats and Project Sessions show blocked and failed ones in full.
artifacts.present shows existing content; do not regenerate it. Presentation is not inspection.
A result with shown:false was not displayed: the call had no conversation row. Do not tell the user it is visible.
Permanent chats can present accessible cross-session references, linking as needed; Project Sessions need an effective link first. Repeated presentation adds an inline surface, not a source revision. Widgets use live lineage state even with pinned source.

## New visual output

html.present {id,title,html,height?}: static sandbox, no scripts/network/host styles. Supply colors/fonts. Publication is not visual verification; disclose missing pixel checks.
For interaction check widgets.templates.list, then use widgets.present; loaded skill templates use their complete widgets.instantiate call directly.
If the user names a model to build it, both take [model and a brief](widget-authoring.md#build-with-a-model-the-user-names).
[Interactions](interactions.md) covers surface selection, sizes and static verification; [approved designs](artifact-designs.md) covers exact preview/selected-state evidence. Keep conversation primary; no terminal-only UI directions.
