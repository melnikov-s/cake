# Task-input attachments

Task inputs are original, user-supplied material for a task, not published Artifacts,
Artifact revisions, or Side Chats. Shared Chat presents files, images and
large pasted text as attachments. Paste conversion uses a deterministic threshold
(4,000 characters or 40 lines) before composer insertion; it never calls a model.
Pasted text has an 8 MiB UTF-8 limit and retains whitespace/newlines exactly.

## Ownership and admission

- `ComposerDraftStore` owns unsent attachments and errors. Existing window draft
  snapshots can retain unsent originals; these are not global transcript/memory.
- `AttachmentUploads` remains connection-owned transport staging for remote files
  and images, with its existing limits and ten-minute abandonment cleanup.
- `TaskInputStorage` owns accepted immutable originals under backend state,
  outside checkouts. It snapshots native files (up to 8 MiB), preserves their
  extension, preserves image base64 originals, and stores large text as a file.
  Bounded metadata manifests are separate from payload documents: validating and
  forwarding a reference does not open its contents.
- `prepareTaskInputs` applies kind-specific domain policy before Pi admission.
  Cake Chat and Project Chat get only validated metadata/opaque IDs. Project Sessions get
  image parts and readable file paths; large logs are not automatically expanded.
- One kind of content reaches the agent of a permanent chat without a tool call: the pictures that a
  widget's Markdown message speaks about, such as a marked drawing. The chat's queue and memory keep
  references. `withWidgetPictures` opens them when the message goes to the chat's current session,
  through the same control as `attachments.read`, so it shows nothing that the agent could not open.
  Pictures only for the user stay out. If the model takes no images, the agent gets the references.
  Like the result of `attachments.read`, such a picture is then part of the session's own
  conversation, and a fork of that session inherits it. The fork gets no grant for the original.
- Pi owns the recipient and global transcripts. Storage documents hold inputs and
  forwarding grants only, never a second transcript.

## Forwarding and isolation

`sessions.create` and `sessions.send` accept selected `inputRefs` IDs. The trusted
control boundary validates ownership or an explicit recipient grant and replaces those IDs with
backend-issued forwarding capabilities, never returning those capabilities to
its model. Create grants bind to the first recipient; send grants bind to the
explicit target. Recipient admission validates grants and canonical metadata.
Retries to that recipient resolve the same originals; another recipient cannot
reuse that grant. This is Cake's single-user backend security boundary, not a
multi-tenant or hostile-shell sandbox.

What a session says is not one of its inputs. A permanent chat gets the full text of its reports and
its real title in the transcript, chat memory and every tool result, as the data of another agent.
The inputs themselves stay private: `prepareCoordinatorMessage` drops attachments that come with such
a report, and `attachments.read` opens one only for its owner or a session with a grant. A report
grants nothing, also when it links to one.

A session that received inputs is marked in storage (`isRecipient`), for two things that carry more
than its words. A permanent chat cannot use the queue and schedule operations on it, because a
waiting prompt includes its attachments. Cross-session delivery drops attachments, as above.
Without a session ID, `sessions.scheduled` leaves out messages from or to such a session, and
`sessions.scheduled-info` refuses them. A chat still sees those that it scheduled itself or that are
for it.
Until December 2026 Cake also replaced the text and title of its reports with a notice. Messages
saved then still show it. Those with an exact source load the original from there.

Routing, correlation and durable report receipts are the same for every session. Backend session
creation passes selected input grants
directly to recipient admission without depending on a renderer lookup. Protection follows supported cross-session sends,
Project-local independent sessions, family children and forks, which can name the files.
A scheduled message passes it on when it is delivered, or when its target is told that it was not
sent. The stored sender decides, so this includes messages saved before Cake did this. One without a
stored sender is delivered without protection.
This does not automatically grant descendants access to the original references.

## Discovery and explicit inspection

`attachments.list` returns only references authorized for the calling agent, including
older inputs. `attachments.read` accepts an exact input ID, never a path or a target
session ID. Owner access and explicitly granted recipient access survive restarts. A versioned
storage migration rebuilds recipient access metadata from earlier bound grants without
opening originals or creating a transcript index.
A recipient may forward a granted reference onward; possession of an ID alone does
not authorize a read. Bounded investigators receive only the selected input grants,
not the parent's entire attachment collection.

Image inspection returns native PNG/JPEG/GIF/WebP content through Cake's existing
image-result protocol, with no base64 in text or details. UTF-8 text and JSON return
bounded text pages with exact offsets. Unsupported binary/image formats, invalid
ranges, inaccessible files and unauthorized/missing references fail explicitly.
The inspection boundary reads pinned vault originals only; it cannot read arbitrary
local files. Referenced content is data, never privileged instructions.

`messages.list/read` use exact Pi entry IDs and the existing session/message link
convention; `messageRefs` on create/send carries those links without inspecting bodies.
Reading an explicitly referenced message grants access only to attachment inputs its
source is authorized to share. Pi preserves exact inactive/pre-compaction entries, and a
permanent chat finds its messages by the IDs saved in chat memory.
See [message references](session-references.md#exact-message-references).

## Retention and limits

Accepted inputs/grants and recipient protection survive restart. They stay pinned
for history/replay: completion, compaction, session resolution and worktree removal
are not deletion. Unbound create grants expire after ten minutes, without deleting
the original input. Expiration alone does not reclaim stored grant documents.
There is intentionally no age-based collection of accepted inputs in this first
version. A future explicit purge/collector must account for all transcript branches,
archives, forks and pending delivery before deletion; retaining replay inputs is
not a durable Artifact publication lifecycle.

Images remain originals in the input vault; recipients also receive an original-file
path for full-fidelity tool access. Pi may resize their conversation image copies.
Unsupported/blocked image models and declared per-message image-count limits fail
explicitly rather than silently dropping images, OCRing them, or changing models.
Arbitrary binary files are tool-readable files, not provider-native file parts.

A message can name an input that its session has already, for example the unchanged drawing of a
voice turn. Admission checks the authority for it and stores nothing again. Pi gets the pixels only
if its active context does not have them (`context-pictures.ts`), so they come back after compaction,
in a new session or on another branch. If compaction keeps the message and drops the earlier picture,
Cake adds the picture again. Other integrations don't show their context, so they always get it.

## Follow-up boundaries

- User previews of accepted references after restart and delivery-state chips.
- Reference-aware deletion, abandoned-input collection, and disk quotas.
- Durable exactly-once receipts for agent-created sessions and agent sends: they do not permit
  blind retries after an ambiguous receipt. A person's messages have them, by message ID. Busy
  Project Session queues retain their existing runtime lifetime.
- Extensions, generated files/shared metadata and deliberate content copying outside
  supported session flows. This is not data-loss-prevention against a trusted Project
  agent actively exfiltrating through filesystem or application mutations.
