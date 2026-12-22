import { describe, expect, it } from "vitest";
import {
  readMessageSender,
  senderLabels,
  type MessageSender,
} from "../../../src/contracts/conversations/message-sender";
import { describeSharedRun } from "../../../src/contracts/conversations/shared-run";

const person = (name?: string, id?: string): MessageSender => ({
  isCurrentUser: false,
  ...(name ? { name } : null),
  ...(id ? { id } : null),
});

describe("sender names", () => {
  it("keeps ordinary names from any language", () => {
    for (const name of ["Bob Lee", "Zoë Ångström", "渡辺 麻友", "नेहा शर्मा", "Ngô Bảo Châu"])
      expect(readMessageSender(person(name))?.name).toBe(name.normalize("NFC"));
  });

  it("reduces a hostile name to one short visible line", () => {
    const name = (value: string) => readMessageSender({ isCurrentUser: false, name: value })?.name;
    expect(name("Bob\r\n\tLee\u2028!")).toBe("Bob Lee !");
    expect(name("\u202eeeL boB\u2066\u200b")).toBe("eeL boB");
    expect(name(`Z${"\u0337".repeat(500)}algo`)).toBe("Z\u0337\u0337algo");
    expect(name("  \n ")).toBeUndefined();
    expect(name("x".repeat(100_000))).toBe(`${"x".repeat(79)}…`);
    expect(name("👩‍💻".repeat(200))?.length).toBeLessThanOrEqual(80);
  });

  it("drops a sender that does not say whether it is the user", () => {
    expect(readMessageSender({ name: "Bob" })).toBeUndefined();
    expect(readMessageSender("Bob")).toBeUndefined();
    expect(readMessageSender(undefined)).toBeUndefined();
    expect(readMessageSender({ isCurrentUser: false, name: 7, id: null })).toEqual(person());
  });

  it("tells apart people who share a name, and anyone who calls themselves You", () => {
    const ada: MessageSender = { isCurrentUser: true, name: "Alex" };
    const people = [
      person("Alex", "alex@one.example"),
      person("alex"),
      person("You", "mallory@example.com"),
      person("Bob"),
      person(undefined, "carol@example.com"),
      person(),
    ];
    const label = senderLabels([ada, ...people, person("Bob")]);
    expect(people.map(label)).toEqual([
      "Alex (alex@one.example)",
      "alex (not you)",
      "You (mallory@example.com)",
      "Bob",
      "carol@example.com",
      "Someone else",
    ]);
  });
});

it("names the people whose work a stop would end", () => {
  const confirmation = "run-people";
  const [bob, carol] = [person("Bob"), person("Carol")];
  const say = (startedBy: MessageSender | undefined, ...joinedBy: MessageSender[]) =>
    describeSharedRun({ confirmation, ...(startedBy ? { startedBy } : null), joinedBy });
  expect(say(bob)).toBe("Bob started this run.");
  expect(say(person())).toBe("Someone else started this run.");
  expect(say(bob, carol)).toBe("Bob started this run. It also includes messages from Carol.");
  expect(say(undefined, person())).toBe("This run includes messages from someone else.");
  expect(say(undefined, bob, person())).toBe(
    "This run includes messages from Bob and one other person.",
  );
  expect(say(undefined, bob, carol, person("Dan"), person("Eve"), person("Fay"))).toBe(
    "This run includes messages from Bob, Carol, Dan and 2 other people.",
  );
});
