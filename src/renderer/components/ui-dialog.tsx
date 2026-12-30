import { useRef, useState, type FormEvent } from "react";
import { useFormRecording } from "./form-recording";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Textarea } from "./ui/textarea";
import {
  Confirmation,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationDescription,
  ConfirmationTitle,
} from "./ai-elements/confirmation";
import type { ExtensionUiStore, UiRequestState } from "../stores/ExtensionUiStore";
import type { ProviderAuthNotice } from "../stores/ProviderSettingsStore";

export function UiDialog({
  request,
  extensionUi,
  signIn,
  authNotice,
  openAuthUrl,
}: {
  request: UiRequestState;
  extensionUi: ExtensionUiStore;
  signIn: boolean;
  authNotice?: ProviderAuthNotice;
  openAuthUrl?: (url: string) => void;
}) {
  const [value, setValue] = useState(
    request.kind === "confirm" ? "true" : (request.initialValue ?? ""),
  );
  const answer = useRef(value);
  answer.current = value;
  const recording = useFormRecording();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    recording.submit(() => void extensionUi.respond(answer.current));
  };
  // Sign-in asks for addresses, codes and keys; a session's extension asks for an agent.
  // The dialog opens without being asked for, so it must not start listening on its own.
  const dictation =
    signIn || request.kind === "secret" || request.kind === "manual_code"
      ? false
      : ("click" as const);
  return (
    <Confirmation role="alertdialog" aria-labelledby="ui-title" aria-describedby="ui-message">
      <form onSubmit={submit}>
        <ConfirmationTitle id="ui-title">{request.title}</ConfirmationTitle>
        <ConfirmationDescription
          id="ui-message"
          className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
        >
          {request.message}
        </ConfirmationDescription>
        {authNotice?.type === "device_code" && authNotice.verificationUri && (
          <Callout variant="info" className="mt-3 break-all">
            <p>Open the verification page on this device and enter this code:</p>
            <p className="select-text rounded bg-background/70 px-2 py-1 font-mono text-xs font-semibold text-foreground">
              {authNotice.userCode}
            </p>
            <p className="select-text font-mono text-xs text-muted-foreground">
              {authNotice.verificationUri}
            </p>
            <Button
              variant="outline"
              size="sm"
              type="button"
              className="justify-self-start"
              onClick={() => openAuthUrl?.(authNotice.verificationUri!)}
            >
              Open verification page on this device
            </Button>
          </Callout>
        )}
        {authNotice?.type === "auth_url" && authNotice.url && (
          <Callout variant="info" className="mt-3 break-all">
            <p className="break-normal">
              {authNotice.instructions ?? "Complete sign-in on this device."}
            </p>
            <p className="select-text rounded bg-background/70 px-2 py-1 font-mono text-xs text-muted-foreground">
              {authNotice.url}
            </p>
            <Button
              variant="outline"
              size="sm"
              type="button"
              className="justify-self-start"
              onClick={() => openAuthUrl?.(authNotice.url!)}
            >
              Open sign-in page on this device
            </Button>
          </Callout>
        )}
        {request.kind === "select" ? (
          <div className="mt-4">
            <Select
              aria-label={request.title}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              required
            >
              <option value="">Select…</option>
              {request.options?.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
        ) : request.multiline ? (
          <div className="mt-4">
            <Textarea
              dictation={dictation}
              data-dictation-submission-owner={recording.owner}
              aria-label={request.title}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={request.placeholder}
              autoFocus
            />
          </div>
        ) : request.kind !== "confirm" ? (
          <div className="mt-4">
            <Input
              dictation={dictation}
              data-dictation-submission-owner={recording.owner}
              aria-label={request.title}
              type={request.kind === "secret" ? "password" : "text"}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={request.placeholder}
              autoFocus
            />
          </div>
        ) : null}
        <ConfirmationActions>
          <ConfirmationAction
            variant="outline"
            onClick={() => recording.leave(() => void extensionUi.respond(undefined, true))}
          >
            Cancel
          </ConfirmationAction>
          {request.kind === "confirm" && (
            <ConfirmationAction variant="outline" onClick={() => void extensionUi.respond("false")}>
              Decline
            </ConfirmationAction>
          )}
          <ConfirmationAction type="submit">
            {request.kind === "confirm" ? "Confirm" : "Continue"}
          </ConfirmationAction>
        </ConfirmationActions>
      </form>
      {recording.confirmation}
    </Confirmation>
  );
}
