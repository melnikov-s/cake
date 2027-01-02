import { describe, expect, it } from "vitest";
import {
  canonicalPageAddress,
  pageAddress,
  parsePageAddress,
  type Place,
  signInAddress,
  signInReturn,
} from "../../../../src/contracts/application/page-address";
import { CAKE_CHAT_SESSION_ID } from "../../../../src/contracts/cake-chats/cake-chat-identity";

const hash = "a1".repeat(32);
const session = "0198f1c2-7a1b-7c3d-8e4f-001122334455";
const other = "5b0b9d1e-3c55-4f0a-9f0e-aabbccddeeff";
const handle = "10000000-0000-4000-8000-000000000001";
const projectChat = `project-chat:${hash}`;

const places: readonly (readonly [string, Place])[] = [
  ["/cake-chat", { page: "conversation", sessionId: CAKE_CHAT_SESSION_ID }],
  [`/project-chat/${hash}`, { page: "conversation", sessionId: projectChat }],
  [`/session/${session}`, { page: "conversation", sessionId: session }],
  ["/session/bc_agent-12", { page: "conversation", sessionId: "bc_agent-12" }],
  [
    `/cake-chat/side-chat/${other}`,
    {
      page: "conversation",
      sessionId: CAKE_CHAT_SESSION_ID,
      sideChats: [`${CAKE_CHAT_SESSION_ID}:side-chat:${other}`],
    },
  ],
  [
    `/project-chat/${hash}/side-chat/42`,
    { page: "conversation", sessionId: projectChat, sideChats: [`${projectChat}:side-chat:42`] },
  ],
  [
    `/session/${session}/side-chat/${other}/side-chat/${handle}/subagent/${handle}`,
    { page: "conversation", sessionId: session, sideChats: [other, handle], subagent: handle },
  ],
  [
    `/session/${session}/subagent/${handle}?panel=sessions`,
    { page: "conversation", sessionId: session, subagent: handle, panel: "sessions" },
  ],
  [
    `/project-chat/${hash}?todo=${handle}&panel=to-dos`,
    { page: "conversation", sessionId: projectChat, todo: handle, panel: "todos" },
  ],
  [`/automation-run/${session}`, { page: "automation-run", sessionId: session }],
  ["/automations", { page: "automations" }],
  [`/automations/${handle}`, { page: "automations", automationId: handle }],
  ["/automations/new", { page: "automation-form" }],
  [`/automations/${handle}/edit`, { page: "automation-form", automationId: handle }],
  [
    `/cake-chat?panel=automations&automation=${handle}`,
    {
      page: "conversation",
      sessionId: CAKE_CHAT_SESSION_ID,
      panel: "automations",
      automation: handle,
    },
  ],
  ["/settings/appearance", { page: "settings", section: "appearance" }],
  ["/usage", { page: "usage" }],
  ["/artifacts", { page: "artifacts" }],
  ["/start", { page: "start" }],
];

describe("page addresses", () => {
  it.each(places)("%s names one place, in both directions", (address, place) => {
    expect(parsePageAddress(address)).toEqual(place);
    expect(pageAddress(place)).toBe(address);
  });

  it.each([
    "",
    "/",
    "//evil.example",
    "//evil.example/cake-chat",
    "/\\evil.example",
    "https://evil.example/cake-chat",
    "javascript:alert(1)",
    "cake-chat",
    "/cake-chat/",
    "/cake-chat#x",
    "/cake-chat?",
    "/cake-chat?prompt=hello",
    "/cake-chat?panel=other",
    "/cake-chat?panel=constructor",
    "/cake-chat?panel=sessions&panel=sessions",
    "/cake-chat?panel=sessions=x",
    "/cake-chat?panel=sessions?panel=sessions",
    "/Cake-Chat",
    "/cake-chat/side-chat",
    "/cake-chat/side-chat/",
    `/cake-chat/subagent/${handle}/side-chat/${other}`,
    `/cake-chat/subagent/${handle}/subagent/${handle}`,
    "/cake-chat/subagent/not-a-handle",
    "/project-chat",
    "/project-chat/abc",
    `/project-chat/${hash.toUpperCase()}`,
    `/project-chat/${hash}0`,
    "/session",
    "/session/",
    "/session/..",
    "/session/../auth/logout",
    "/session/%2e%2e",
    "/session/a%0d%0aSet-Cookie",
    "/session/a\r\nSet-Cookie: x",
    "/session/a b",
    `/session/${CAKE_CHAT_SESSION_ID}`,
    `/session/${projectChat}`,
    `/session/${session}?todo=${handle}`,
    `/session/${"a".repeat(129)}`,
    `/session/${session}${`/side-chat/${other}`.repeat(9)}`,
    "/settings",
    "/settings/unknown",
    "/settings/models/x",
    "/settings/models?panel=sessions",
    "/automations/x",
    "/automations/new/edit",
    `/automations/${handle}/remove`,
    "/artifacts/x",
    "/start/x",
    "/rpc",
    "/auth/login",
    "/auth/logout",
    "/assets/index.js",
    "/preview/x",
    "/editor/1/x",
    "/widget-assets/module/x",
    "/unknown",
  ])("%j is no address of Cake", (address) => {
    expect(parsePageAddress(address)).toBeUndefined();
    expect(canonicalPageAddress(address)).toBeUndefined();
  });

  it("leaves out what an address cannot name, and never writes it", () => {
    const strange = "../auth/logout?x=Secret title";
    expect(pageAddress({ page: "conversation", sessionId: strange })).toBe("/start");
    expect(pageAddress({ page: "conversation", sessionId: session, sideChats: [strange] })).toBe(
      `/session/${session}`,
    );
    expect(pageAddress({ page: "conversation", sessionId: projectChat, sideChats: [other] })).toBe(
      `/project-chat/${hash}`,
    );
    expect(pageAddress({ page: "automation-run", sessionId: strange })).toBe("/automations");
  });
});

describe("the address to return to after signing in", () => {
  it("survives the way through the sign-in page", () => {
    const address = `/session/${session}/side-chat/${other}`;
    expect(signInReturn(signInAddress(address))).toBe(address);
    expect(signInReturn(signInAddress(`/project-chat/${hash}?todo=${handle}`))).toBe(
      `/project-chat/${hash}?todo=${handle}`,
    );
  });

  it.each([
    "https://evil.example/session/a",
    "//evil.example",
    "/\\evil.example",
    "/session/a\r\nSet-Cookie: x=1",
    "/auth/logout",
    "/rpc",
    "javascript:alert(1)",
    "%E0%A4%A",
    "",
  ])("never leads to %j", (target) => {
    expect(signInAddress(target)).toBe("/auth/login");
    expect(signInReturn(`/auth/login?return=${encodeURIComponent(target)}`)).toBe("/");
    expect(signInReturn(`/auth/login?return=${target}`)).toBe("/");
  });

  it("is only read from the sign-in page", () => {
    expect(signInReturn("/auth/login")).toBe("/");
    expect(signInReturn("/auth/login/x")).toBeUndefined();
    expect(signInReturn("/auth/google/callback?return=%2Fcake-chat")).toBeUndefined();
  });
});
