import { Effect } from "effect";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";

/** Both saved drafts and first transcripts establish durable session identities. The same
 * stable inbox key also deduplicates activation of a previously announced saved draft. */
export const announceUserSessionCreation = Effect.fn("ProjectSessions.announceUserSessionCreation")(
  function* (sessionId: string, projectPath: string) {
    const messageId = crypto.randomUUID();
    yield* (yield* SessionFamilyStorage).deferPassiveNotice({
      id: `created:${sessionId}`,
      recipientSessionId: projectChatSessionId(projectPath),
      text: `A new [User Session](${sessionLink(sessionId)}) was created in this project.`,
      crossSession: {
        version: 1,
        messageId,
        threadId: messageId,
        sequence: 1,
        expectsResponse: false,
        resultDelivery: "ignore",
        generatedNotice: true,
        sender: { sessionId, title: "User Session", kind: "project-session" },
      },
    });
  },
);
