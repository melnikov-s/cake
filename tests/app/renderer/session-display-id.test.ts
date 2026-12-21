import { describe, expect, it } from "vitest";
import { sessionDisplayId } from "../../../src/renderer/lib/session-display-id";
import {
  resolveSessionLinkReference,
  resolveSessionReference,
  sessionReference,
} from "../../../src/contracts/project-sessions/session-reference";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";

describe("session ID presentation", () => {
  const id = "01957936-0000-7000-8000-0001f80c961e";
  const other = "01957936-0000-7000-8000-0002f80c961e";

  it("uses the same trailing hex in display and agent references without changing canonical identity", () => {
    expect(sessionDisplayId(id, [id])).toBe("f80c961e");
    expect(sessionReference(id, [id])).toBe("f80c961e");
    expect(resolveSessionReference("f80c961e", [id])).toEqual({ ok: true, sessionId: id });
    expect(resolveSessionReference(id, [])).toEqual({ ok: true, sessionId: id });
    expect(resolveSessionLinkReference("f80c961e", [id])).toEqual({ ok: true, sessionId: id });
  });

  it("gives colliding suffixes stable alternatives but never treats a display label as an authoritative identity", () => {
    const labels = [id, other].map((sessionId) => sessionDisplayId(sessionId, [id, other]));
    expect(labels).toEqual([
      sessionReference(id, [id, other]),
      sessionReference(other, [id, other]),
    ]);
    expect(new Set(labels).size).toBe(2);
    for (const label of labels) expect(label).toMatch(/^s[0-9a-z]{7}$/);
    // The label keeps its meaning after the colliding session is gone.
    expect(resolveSessionReference(labels[0]!, [id])).toEqual({ ok: true, sessionId: id });
    expect(resolveSessionLinkReference(labels[1]!, [id, other])).toEqual({
      ok: true,
      sessionId: other,
    });
    expect(resolveSessionReference("f80c961e", [id, other]).ok).toBe(false);
    expect(resolveSessionLinkReference("f80c961e", [id, other]).ok).toBe(false);
    expect(resolveSessionReference("1f80c961e", [id, other])).toEqual({
      ok: true,
      sessionId: id,
    });
  });

  it("preserves non-Project identities and Cake Chat's distinct label", () => {
    expect(sessionDisplayId("draft-1")).toBe("draft-1");
    expect(sessionDisplayId(CAKE_CHAT_SESSION_ID)).toBe("cake-chat");
  });
});
