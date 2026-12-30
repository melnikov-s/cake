# Interactive output

## Choose a surface

Use Markdown/media when sufficient. html.present {id,title,html,height?}: static HTML/CSS, no scripts/network/host styles. Supply colors/fonts; inspect pixels before visual claims.
widgets.present: interactive HTML (widget.language: "html") or React for libraries/components. Browser/visual acceptance required; repairs preserve language.
Before writing a widget, check `widgets.templates.list`: [Cake's own templates](widget-authoring.md#cakes-own-widget-templates) work in every chat.
Loaded skill template: use its complete widgets.instantiate call directly. No extra discovery, generation or installation.

## Static HTML

Write a fragment with inline CSS/style; no specialist (unless the user names a model), React or repository file. Supply a self-contained palette/typography: static HTML has no live host theme tokens.
Height is 120–1600 CSS px, default 240. Keep realistic readable screens; use scrolling/separate artifacts, not miniature alternatives.
Show again with artifacts.present. Static HTML has no retained artifacts.preview. Check every alternative through supported capture or supplied screenshots; otherwise say "published, visually unverified" and name the missing check.

## Interactive widgets

Give goal, audience, verified facts, bounded data and fallback to widgets.present. HTML is self-contained inline CSS/JS with no JSX/packages/bundling; React supports installed libraries and prototype manifests.
In a session run by an integration other than Pi, you write the source yourself and accept a screenshot: see widgets.present.help.
"Build it with X": add model to widgets.present, html.present or artifacts.replace, and send a brief instead of source. [Build with a model the user names](widget-authoring.md#build-with-a-model-the-user-names) says what is sent and what happens in long builds.
[Widget authoring](widget-authoring.md) covers state, links, speech and templates; [live themes](widget-theme.md) covers tokens and verification.

## Questions

interview: group independent questions with recommended defaults. The user can take as long as they need; there is no timeout. Discuss dependent follow-ups in chat. Ask one at a time only for dependent decisions or when requested.
