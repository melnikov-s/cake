import type { Effect } from "effect";
import type { Attachment } from "../../contracts/conversations/session-contract";
import type { CakeIpcClient, CakeIpcClientService } from "../../ipc/client/CakeIpcClient";
import type { MessageOperation } from "../persistence/outbox-storage";

type Services = Pick<
  CakeIpcClientService,
  "sessionChats" | "projectSessions" | "cakeChats" | "discussionSessions"
>;
type MethodOf<Operation extends MessageOperation> =
  Operation extends `${infer Group extends keyof Services}.${infer Name}`
    ? Name extends keyof Services[Group]
      ? Services[Group][Name]
      : never
    : never;
type CallOf<Operation extends MessageOperation> =
  MethodOf<Operation> extends (input: infer Input) => Effect.Effect<infer Result, infer Failure>
    ? { input: Input; result: Result; failure: Failure }
    : never;
export type MessageInputs = {
  [Operation in MessageOperation]: CallOf<Operation>["input"];
};
export type MessageResults = {
  [Operation in MessageOperation]: CallOf<Operation>["result"];
};

type Upload = CakeIpcClientService["attachmentUploads"];
type UploadFailure = Effect.Error<
  ReturnType<
    Upload["open" | "chunk" | "finish"] | CakeIpcClientService["filesystem"]["read-selected-file"]
  >
>;
export type MessageFailure = CallOf<MessageOperation>["failure"] | UploadFailure;

type MessageSenders = {
  readonly [Operation in MessageOperation]: (
    input: MessageInputs[Operation],
  ) => Effect.Effect<
    MessageResults[Operation],
    CallOf<Operation>["failure"] | UploadFailure,
    CakeIpcClient
  >;
};

/** How each kind of message is sent once. A file chosen on this device is uploaded first. */
export const makeMessageSenders = (
  withClient: <Success, Failure>(
    operation: (client: CakeIpcClientService) => Effect.Effect<Success, Failure>,
  ) => Effect.Effect<Success, Failure, CakeIpcClient>,
  withAttachments: <Success, Failure>(
    client: CakeIpcClientService,
    attachments: ReadonlyArray<Attachment> | undefined,
    send: (attachments: ReadonlyArray<Attachment>) => Effect.Effect<Success, Failure>,
  ) => Effect.Effect<Success, Failure | UploadFailure>,
): MessageSenders => {
  const sender =
    <
      Input extends { readonly attachments?: ReadonlyArray<Attachment> | undefined },
      Success,
      Failure,
    >(
      send: (client: CakeIpcClientService, input: Input) => Effect.Effect<Success, Failure>,
    ) =>
    (input: Input) =>
      withClient((client) =>
        input.attachments?.length
          ? withAttachments(client, input.attachments, (attachments) =>
              send(client, { ...input, attachments }),
            )
          : send(client, input),
      );
  return {
    "sessionChats.prompt": sender((client, input: MessageInputs["sessionChats.prompt"]) =>
      client.sessionChats.prompt(input),
    ),
    "sessionChats.steer": sender((client, input: MessageInputs["sessionChats.steer"]) =>
      client.sessionChats.steer(input),
    ),
    "sessionChats.followUp": sender((client, input: MessageInputs["sessionChats.followUp"]) =>
      client.sessionChats.followUp(input),
    ),
    "sessionChats.editMessage": sender((client, input: MessageInputs["sessionChats.editMessage"]) =>
      client.sessionChats.editMessage(input),
    ),
    "projectSessions.start": sender((client, input: MessageInputs["projectSessions.start"]) =>
      client.projectSessions.start(input),
    ),
    "cakeChats.start": sender((client, input: MessageInputs["cakeChats.start"]) =>
      client.cakeChats.start(input),
    ),
    "cakeChats.startSideChat": sender((client, input: MessageInputs["cakeChats.startSideChat"]) =>
      client.cakeChats.startSideChat(input),
    ),
    "discussionSessions.start": sender((client, input: MessageInputs["discussionSessions.start"]) =>
      client.discussionSessions.start(input),
    ),
  };
};
