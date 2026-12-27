# Discovery

## Route directly

projects.list/info returns projectChatId; use it directly for sends/open, even before first visit. A known address needs no source grep, hashing, AGENTS/history inspection or discovery round trip.
Results show the last 8 characters of session, to-do and subagent IDs, also in cake:// links. Commands and links take that short form or the full ID; titles do not route. If a short ID matches no item or several, the command fails before doing anything; for several, the error lists the full IDs to choose from. IDs in other formats are shown in full.
Navigation needs user permission. Send/open receipts do not prove execution or visible pixels; opening does not drain passive FYIs. Offer [title](cake://session/<id>) with the ID from the result when navigation is unavailable.

## List selectively

sessions.list: only non-resolved sessions, including idle and done-but-unresolved sessions; never resolved history. Every row includes project identity. projection:"workflow" adds launch/result/lifecycle groups. Page with nextOffset/offset.
Project callers default to their current project; Global Cake Chat defaults to all projects. Any caller can supply projectPath to target a project instead. Discover projects with projects.list. Workflow projection describes the invoking chat's non-resolved launches in that project, not every session. Use sessions.info for known historical IDs or the UI history/search surfaces for resolved history.
Listings do not read bodies or acknowledge reports. sessions.info provides title, integration, workspace, lifecycle and transcriptFile, not content; [sessions.read](session-history.md#reading-a-session) reads the conversation.
Compact listings use tab-separated rows: 1/0 booleans, - absent, JSON-quoted special cells. next=N means offset=N; attachments use after=ID. Child input rows belong to the preceding message.

## Interpret estimates

Context/cache estimates are advisory, not billing or hit/miss proof; never wake a session just for size. Tokens estimate active visible context, not lifetime history. age is model activity, not mtime; ttl can be unknown/elapsed.
Lifecycle and execution outcome are independent. Workflow labels/landing checkpoints are retained facts; Git dirty/head/readiness is not freshly verified.
[Discovery details](session-discovery-details.md) explains pagination, workflow groups and estimate sources. [Delivery](communication.md) explains receipt semantics.
