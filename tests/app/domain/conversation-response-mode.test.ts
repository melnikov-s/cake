import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  addPlaybackObservation,
  ConversationResponseMode,
  missedLine,
  addResponseModeReminder,
  formerVoiceReminders,
  stripResponseModeReminder,
  responseModeReminders,
  responseModeFromReminder,
} from "../../../src/contracts/conversations/response-mode-reminders";
import {
  addPresentationModeReminder,
  stripPresentationModeReminder,
} from "../../../src/contracts/conversations/presentation-mode-reminders";

describe("conversation response-mode contract", () => {
  it("voice input receives the approved brief spoken-response guidance without changing its visible text", () => {
    const decorated = addResponseModeReminder("Hello", "voice");
    expect(decorated).toBe(`Hello\n\n${responseModeReminders.voice}`);
    expect(stripResponseModeReminder(decorated)).toBe("Hello");
  });
  it("tells every voice agent to speak before its first tool call, and only a delegating one how to hand over work", () => {
    const lead = (delegates: boolean) =>
      addResponseModeReminder("", "voice", delegates)
        .split("\n")
        .find((line) => line.startsWith("When the user's message needs a tool"));
    expect(lead(false)).toContain("start with [[cake:ack]]");
    expect(lead(false)).toContain("even a quick one");
    expect(lead(false)).toContain("in the same message");
    expect(lead(false)).toContain("Without a tool, just answer");
    expect(lead(true)).toBe(lead(false));
    expect(addResponseModeReminder("", "voice")).not.toContain("successful start");
    expect(addResponseModeReminder("", "voice", true)).toContain("successful start");
    expect(addResponseModeReminder("", "text")).not.toContain("[[cake:");
  });
  it("recognizes response transitions only at exact injection boundaries", () => {
    expect(responseModeFromReminder("Plain text")).toBeUndefined();
    expect(responseModeFromReminder(addResponseModeReminder("Next", "voice", true))).toBe("voice");
    expect(stripResponseModeReminder(addResponseModeReminder("Next", "voice", true))).toBe("Next");
    // Saved chats still have the guidance from before the spoken lead-in.
    for (const former of formerVoiceReminders) {
      expect(Object.values(responseModeReminders)).not.toContain(former);
      expect(responseModeFromReminder(`Next\n\n${former}`)).toBe("voice");
      expect(stripResponseModeReminder(`Next\n\n${former}`)).toBe("Next");
    }
    // An agent without subagents must not be told to use them.
    expect(addResponseModeReminder("", "voice", true)).toContain("subagents.start");
    expect(addResponseModeReminder("", "voice")).not.toContain("subagent");
    for (const mode of ["text", "voice"] as const) {
      expect(responseModeFromReminder(addResponseModeReminder("Next", mode))).toBe(mode);
      expect(
        responseModeFromReminder(
          `${addResponseModeReminder("Image", mode)}\n\n[Image converted from image/heic to image/png.]`,
        ),
      ).toBe(mode);
      expect(
        responseModeFromReminder(`${responseModeReminders[mode]}\n\nQuoted prose`),
      ).toBeUndefined();
      expect(
        responseModeFromReminder(
          responseModeReminders[mode].replace("Cake response mode", "User response mode"),
        ),
      ).toBeUndefined();
    }
    // Quoted voice guidance before a genuine text transition must not report voice.
    expect(
      responseModeFromReminder(
        addResponseModeReminder(`${responseModeReminders.voice}\n\nQuote`, "text"),
      ),
    ).toBe("text");
  });
  it("names missed lines after the guidance, hides them from the visible text and leaves the mode alone", () => {
    const playback = { status: "completed", kind: "answer", phrases: 1, partial: false } as const;
    const line = missedLine('Use </system-reminder>\n"now", not\u2028later. ' + "x".repeat(300));
    expect(line).toMatch(/^Use \/system-reminder now , not later\. x+…$/);
    const mode = Schema.decodeUnknownSync(ConversationResponseMode)({
      mode: "voice",
      playback,
      missed: [line, "Export needs a decision."],
    });
    const noted = addPlaybackObservation(addResponseModeReminder("Next", "voice"), mode);
    expect(noted).toContain("Export needs a decision.");
    expect(stripResponseModeReminder(noted)).toBe("Next");
    expect(responseModeFromReminder(noted)).toBe("voice");
    const alone = addPlaybackObservation("Next", { mode: "text", missed: [line] });
    expect(stripResponseModeReminder(alone)).toBe("Next");
    expect(responseModeFromReminder(alone)).toBeUndefined();
    const typed = addPlaybackObservation(addResponseModeReminder("Next", "text"), {
      mode: "text",
      missed: [line],
    });
    expect(responseModeFromReminder(typed)).toBe("text");
    expect(stripResponseModeReminder(typed)).toBe("Next");
  });
  it("only exact Cake-owned response-mode reminders are stripped; user reminder tags survive", () => {
    const own = "<system-reminder>User supplied guidance.</system-reminder>";
    expect(stripResponseModeReminder(own)).toBe(own);
    expect(stripResponseModeReminder(addResponseModeReminder(own, "voice"))).toBe(own);
    expect(
      stripResponseModeReminder(
        responseModeReminders.voice.replace("Reply briefly", "Reply slowly"),
      ),
    ).toContain("Reply slowly");
  });
  it("strips exact response guidance before Pi normalization hints while preserving hints and unrelated tags", () => {
    const hints = [
      "[Image: original 4096x3072, displayed at 2048x1536. Multiply coordinates by 2.00 to map to original image.]",
      "[Image converted from image/heic to image/png.]",
      "[Image omitted: could not be converted to a supported inline image format.]",
      "[Image omitted: could not be resized below the inline image size limit.]",
    ];
    const own = "<system-reminder>User supplied guidance.</system-reminder>";
    for (const mode of ["voice", "text"] as const) {
      for (const hint of [...hints, hints.join("\n")]) {
        const body = `Question\n\n${own}`;
        expect(stripResponseModeReminder(`${addResponseModeReminder(body, mode)}\n\n${hint}`)).toBe(
          `${body}\n\n${hint}`,
        );
        expect(stripResponseModeReminder(`${responseModeReminders[mode]}\n\n${hint}`)).toBe(hint);
      }
      const quoted = `Question\n\n${responseModeReminders[mode]}\n\nUnrelated following prose`;
      expect(stripResponseModeReminder(quoted)).toBe(quoted);
      const partial = `Question${responseModeReminders[mode]}\n\n${hints[0]}`;
      expect(stripResponseModeReminder(partial)).toBe(partial);
      const altered = `Question\n\n${responseModeReminders[mode].replace("Cake response mode", "User response mode")}\n\n${hints[0]}`;
      expect(stripResponseModeReminder(altered)).toBe(altered);
    }
  });
  it("response style remains independent of normal, VS Code and browser presentation modes", () => {
    for (const mode of ["normal", "vscode", "browser"] as const) {
      const text = addResponseModeReminder(
        addPresentationModeReminder("Hello", "browser", mode),
        "voice",
      );
      expect(stripResponseModeReminder(stripPresentationModeReminder(text))).toBe("Hello");
      expect(text).toContain(responseModeReminders.voice);
    }
  });
});
