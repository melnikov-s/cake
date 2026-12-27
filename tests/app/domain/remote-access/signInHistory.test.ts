import { expect, it } from "vitest";
import {
  recordSignInEvent,
  type SignInEvent,
  type SignInHistory,
} from "../../../../src/domain/remote-access/signInHistory";

const empty: SignInHistory = { newSignInsStopped: false, records: [], signedOut: [] };
const after = (events: ReadonlyArray<SignInEvent>) => events.reduce(recordSignInEvent, empty);
const browser = { account: "owner@gmail.com", device: "Safari on iPhone" };
const refused = (account: string, at: number): SignInEvent => ({
  type: "refused",
  id: `refused-${at}`,
  account,
  device: "Chrome on Mac",
  at,
  reason: "not-approved",
});

it("keeps the sign-ins however many strangers try", () => {
  const { records } = after([
    { type: "signed-in", id: "phone", ...browser, at: 0 },
    ...Array.from({ length: 100 }, (_, at) => refused(`stranger-${at}@gmail.com`, at + 1)),
  ]);
  expect(records.filter(({ _tag }) => _tag === "Refused")).toHaveLength(20);
  expect(records.at(-1)).toMatchObject({ _tag: "SignedIn", id: "phone" });
});

it("keeps the newest 30 sign-ins", () => {
  const { records } = after(
    Array.from({ length: 40 }, (_, at) => ({
      type: "signed-in" as const,
      id: `${at}`,
      ...browser,
      at,
    })),
  );
  expect(records.map(({ id }) => id)).toEqual(Array.from({ length: 30 }, (_, i) => `${39 - i}`));
});

it("counts repeated attempts by one account in one entry", () => {
  const { records } = after([1, 2, 3].map((at) => refused("stranger@gmail.com", at)));
  expect(records).toEqual([expect.objectContaining({ at: 3, attempts: 3 })]);
});

it("remembers an ended sign-in until it would have expired", () => {
  const end = (id: string, at: number, expires: number): SignInEvent => ({
    type: "ended",
    id,
    at,
    expires,
    reason: "signed-out",
  });
  expect(after([end("a", 1, 10), end("b", 5, 20)]).signedOut).toHaveLength(2);
  expect(after([end("a", 1, 10), end("b", 11, 20)]).signedOut).toEqual([{ id: "b", expires: 20 }]);
});
