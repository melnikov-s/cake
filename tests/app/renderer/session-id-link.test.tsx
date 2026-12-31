/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { widgetAddress } from "../../../src/contracts/widgets/widget-address";
import { MarkdownLinkProvider } from "../../../src/renderer/components/ai-elements/markdown";
import { SessionIdLink } from "../../../src/renderer/components/ui/session-id-link";

afterEach(cleanup);

it("links bare identity metadata with canonical destinations", async () => {
  const id = "01957936-0000-7000-8000-0001f80c961e";
  const openSession = vi.fn();
  render(
    <MarkdownLinkProvider
      actions={{
        openSession,
        openExternalUrl: vi.fn(),
        sessionIds: () => [id],
      }}
    >
      <SessionIdLink sessionId={id} />
    </MarkdownLinkProvider>,
  );
  const link = screen.getByRole("link", { name: "f80c961e" });
  expect(link.getAttribute("href")).toBe(`cake://session/${id}`);
  expect(link.getAttribute("aria-description")).toBe(`cake://session/${id}`);
  await userEvent.setup().click(link);
  expect(openSession).toHaveBeenCalledWith(id);
});

it("marks both session-link purposes accessibly without changing their destinations", () => {
  render(
    <MarkdownLinkProvider
      actions={{
        openSession: vi.fn(),
        openExternalUrl: vi.fn(),
        sessionPurpose: (id) => (id === "mine" ? "user" : "delegated"),
      }}
    >
      <SessionIdLink sessionId="mine" />
      <SessionIdLink sessionId="assigned" />
    </MarkdownLinkProvider>,
  );
  expect(screen.getByRole("img", { name: "User Session" }).closest("a")?.getAttribute("href")).toBe(
    "cake://session/mine",
  );
  expect(
    screen.getByRole("img", { name: "Delegated Session" }).closest("a")?.getAttribute("href"),
  ).toBe("cake://session/assigned");
});

it("retains a full destination when no conversation navigation provider is mounted", () => {
  const id = "01957936-0000-7000-8000-0001f80c961e";
  render(<SessionIdLink sessionId={id} />);
  expect(screen.getByRole("link", { name: "f80c961e" }).getAttribute("href")).toBe(
    `cake://session/${id}`,
  );
});

it("links a widget that started or sent something to the widget", () => {
  render(<SessionIdLink sessionId={widgetAddress("desk")} />);
  expect(screen.getByRole("link", { name: "Widget" }).getAttribute("href")).toBe(
    "cake://artifact/desk",
  );
});
