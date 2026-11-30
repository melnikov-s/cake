import { expect, it } from "vitest";
import { messageReplyContext } from "../../../src/renderer/lib/message-reply-context";

it("previews the first meaningful words of a legacy Markdown quote", () => {
  const quote = `> replying to message: 987

---
![screenshot](cake://image)
~~~ts
function first() {}
~~~

### **Keep the original quote**
Reviewed [the earlier plan](cake://session/source).
`;
  expect(messageReplyContext("Reply to message", quote)).toEqual({
    entryId: "987",
    preview: "Keep the original quote Reviewed the earlier plan.",
  });
});

it.each(["", " \t\n  ", "![one image](cake://image)", "```ts\n1 + 2\n```"])(
  "retains the exact target when the quote has no text to preview (%j)",
  (body) => {
    expect(
      messageReplyContext("Reply to message", `> replying to message: 987\n\n${body}`),
    ).toEqual({ entryId: "987", preview: undefined });
  },
);

it("does not reinterpret an ordinary attachment or a malformed quote", () => {
  expect(
    messageReplyContext("Pasted text · 3 lines", "> replying to message: 987\n\nA quote"),
  ).toBeUndefined();
  expect(
    messageReplyContext("Reply to message", "> replying to message: 987 extra\n\nA quote"),
  ).toBeUndefined();
});
