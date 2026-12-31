import { Effect } from "effect";
import { isCakeOperationImageResult } from "../../contracts/agent/cake-operation";
import { widgetMessageOf } from "../../contracts/conversations/internal-input";
import type { Attachment } from "../../contracts/conversations/session-contract";
import type { CakeSessionRuntimeAcquireOptions } from "../../services/integrations/CakeSessionRuntimes";
import type { RuntimeRecoveryInput } from "../../services/storage/RuntimeRecoveryStorage";

/**
 * A chat keeps attachments as references, and its agent opens them if it needs to. A widget's
 * message speaks about its pictures, so the agent sees those at once. It gets nothing that
 * `attachments.read` would refuse, and the chat's own queue keeps the references.
 */
export const withWidgetPictures = Effect.fn("MessagePictures.withWidgetPictures")(function* (
  input: RuntimeRecoveryInput,
  { attachmentReferenceControl }: CakeSessionRuntimeAcquireOptions["runtime"],
) {
  const shown = new Set(
    widgetMessageOf(input.internal)?.pictures.flatMap(({ reference, userOnly }) =>
      userOnly ? [] : [reference.id],
    ),
  );
  if (!attachmentReferenceControl || !shown.size) return input;
  const attachments = yield* Effect.forEach(input.attachments, (attachment) =>
    attachment.kind !== "input" || !shown.has(attachment.id)
      ? Effect.succeed(attachment)
      : Effect.tryPromise((signal) =>
          attachmentReferenceControl.read({ reference: attachment.id }, signal),
        ).pipe(
          Effect.map((content): Attachment => {
            const image = isCakeOperationImageResult(content) ? content.images[0] : undefined;
            return image
              ? {
                  kind: "image",
                  inputReference: attachment,
                  name: attachment.name,
                  mimeType: image.mimeType,
                  data: image.data,
                }
              : attachment;
          }),
          Effect.catch((cause) =>
            Effect.logWarning("Could not show a widget's picture to the agent", cause).pipe(
              Effect.as(attachment),
            ),
          ),
        ),
  );
  return { ...input, attachments };
});
