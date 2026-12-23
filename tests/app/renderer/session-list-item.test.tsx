// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SessionListItem,
  type SessionListItemProps,
} from "../../../src/renderer/components/ui/session-list-item";

afterEach(cleanup);
const props: SessionListItemProps = {
  session: {
    sessionId: "layout-session",
    title: "Review tutorial navigation and sidebar layout",
    modifiedAt: new Date(0).toISOString(),
  },
  selected: false,
  resolved: false,
  activityTime: "1 day ago",
  labels: [],
  avatarSeed: "layout",
  avatarsEnabled: false,
  onOpen: vi.fn(),
};

describe("session row metadata", () => {
  it.each([false, true])(
    "labels a draft action Delete even with historical resolved=%s",
    (resolved) => {
      const onResolve = vi.fn();
      const onOpen = vi.fn();
      render(
        <SessionListItem
          {...props}
          session={{ ...props.session, draft: true }}
          resolved={resolved}
          onResolve={onResolve}
          onOpen={onOpen}
        />,
      );
      expect(screen.queryByRole("button", { name: `Resolve ${props.session.title}` })).toBeNull();
      expect(screen.queryByRole("button", { name: `Restore ${props.session.title}` })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: `Delete ${props.session.title}` }));
      expect(onResolve).toHaveBeenCalledExactlyOnceWith(props.session.sessionId, true);
      expect(onOpen).not.toHaveBeenCalled();
    },
  );

  it("shows net contribution stats without changing navigation or status controls", () => {
    const onOpen = vi.fn();
    const onResolve = vi.fn();
    const { container, rerender } = render(
      <SessionListItem
        {...props}
        managedWorktree={{
          branch: "agent/task",
          baseBranch: "main",
          state: "active",
          contributionStats: { unavailableReason: null, additions: 120, deletions: 35 },
        }}
        activity="running"
        onOpen={onOpen}
        onResolve={onResolve}
      />,
    );
    const stats = screen.getByRole("img", { name: "Contribution: +120 −35" });
    expect(stats.querySelector("svg")).toBeNull();
    expect(stats.textContent).not.toContain("commits");
    const description = container.querySelector('[data-slot="session-description"]')!;
    expect(
      Array.from(
        description.querySelectorAll(
          'time, [data-slot="contribution-stats"], [data-slot="session-worktree"]',
        ),
      ).map((element) => (element.tagName === "TIME" ? "time" : element.getAttribute("data-slot"))),
    ).toEqual(["time", "contribution-stats", "session-worktree"]);
    expect(description.classList.contains("flex-wrap")).toBe(false);
    expect(description.classList.contains("whitespace-nowrap")).toBe(true);
    expect(screen.getByRole("img", { name: "Running" })).toBeDefined();
    fireEvent.click(screen.getByText(props.session.title));
    expect(onOpen).toHaveBeenCalledWith(props.session.sessionId);
    expect(screen.getByRole("button", { name: `Resolve ${props.session.title}` })).toBeDefined();
    expect(onResolve).not.toHaveBeenCalled();
    rerender(
      <SessionListItem
        {...props}
        managedWorktree={{
          branch: "agent/task",
          baseBranch: "main",
          state: "active",
          contributionStats: { unavailableReason: null, additions: 0, deletions: 0 },
        }}
      />,
    );
    expect(screen.queryByRole("img", { name: "Contribution: +0 −0" })).toBeNull();
    rerender(
      <SessionListItem
        {...props}
        managedWorktree={{
          branch: "agent/task",
          baseBranch: "main",
          state: "active",
          contributionStats: {
            additions: null,
            deletions: null,
            unavailableReason: "History was rewritten",
          },
        }}
      />,
    );
    expect(screen.getByRole("img", { name: "Contribution unavailable" }).title).toBe(
      "History was rewritten",
    );
  });

  it("removes the entire source and its separator without changing branch, stats or activity", () => {
    const metadata: SessionListItemProps = {
      ...props,
      activity: "unread",
      managedWorktree: {
        branch: "agent/long-branch-for-narrow-pane",
        baseBranch: "main",
        state: "active",
        contributionStats: { unavailableReason: null, additions: 120, deletions: 35 },
      },
    };
    const { container, rerender } = render(
      <SessionListItem
        {...metadata}
        source={{ kind: "project", name: "cake", avatarSeed: "cake", showAvatar: true }}
      />,
    );
    const source = container.querySelector('[data-slot="session-source"]')!;
    expect(source.textContent).toBe("cake");
    expect(source.querySelector('[data-slot="avatar"]')).not.toBeNull();
    rerender(<SessionListItem {...metadata} />);
    const description = container.querySelector('[data-slot="session-description"]')!;
    expect(container.querySelector('[data-slot="session-source"]')).toBeNull();
    expect(
      Array.from(description.children).filter((child) => child.textContent === "·"),
    ).toHaveLength(2);
    expect(description.textContent).toBe("1 day ago·+120−35·long-branch-for-narrow-pane");
    expect(screen.getByTitle("long-branch-for-narrow-pane")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Contribution: +120 −35" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Ready, unread" })).toBeTruthy();
    rerender(<SessionListItem {...props} activityTime="" />);
    expect(container.querySelector('[data-slot="session-description"]')).toBeNull();
  });

  it.each([undefined, { unavailableReason: null, additions: 0, deletions: 0 }])(
    "hides absent and empty contribution stats (%j)",
    (contributionStats) => {
      const { container } = render(
        <SessionListItem
          {...props}
          managedWorktree={{
            branch: "agent/task",
            baseBranch: "main",
            state: "active",
            contributionStats,
          }}
        />,
      );
      expect(container.querySelector('[data-slot="contribution-stats"]')).toBeNull();
    },
  );

  it.each([
    ["time only", "1 day ago", undefined, undefined, "1 day ago"],
    ["branch only", "", "feature", undefined, "feature"],
    ["source only", "", undefined, { kind: "cake-chat", name: "Cake Chat" }, "Cake Chat"],
    ["time and branch", "1 day ago", "feature", undefined, "1 day ago·feature"],
    [
      "source and branch",
      "",
      "feature",
      { kind: "cake-chat", name: "Cake Chat" },
      "feature·Cake Chat",
    ],
    [
      "source, time and branch",
      "1 day ago",
      "feature",
      { kind: "cake-chat", name: "Cake Chat" },
      "1 day ago·feature·Cake Chat",
    ],
  ] as const)(
    "formats %s without dangling separators",
    (_, activityTime, branch, source, expected) => {
      const { container } = render(
        <SessionListItem
          {...props}
          session={{ ...props.session, worktreeName: branch }}
          activityTime={activityTime}
          source={source}
        />,
      );
      expect(container.querySelector('[data-slot="session-description"]')?.textContent).toBe(
        expected,
      );
    },
  );

  it.each(["", "   "])("omits the subtitle when metadata is empty (%j)", (activityTime) => {
    const { container } = render(<SessionListItem {...props} activityTime={activityTime} />);
    expect(container.querySelector('[data-slot="session-description"]')).toBeNull();
    expect(container.querySelector("time")).toBeNull();
    expect(screen.getByTitle(props.session.title)).toBeDefined();
  });

  it("shows the integration in the metadata line, never beside the project icon", () => {
    const row = (activityTime: string) => (
      <SessionListItem
        {...props}
        activityTime={activityTime}
        integration={{ name: "Claude", icon: "robot" }}
        source={{
          kind: "project",
          name: "cake",
          avatarSeed: "cake",
          showAvatar: true,
          placement: "title",
        }}
      />
    );
    const { container, rerender } = render(row("1 day ago"));
    const mark = screen.getByRole("img", { name: "Claude" });
    const description = container.querySelector('[data-slot="session-description"]')!;
    expect(description.firstElementChild).toBe(mark);
    expect(description.textContent).toBe("1 day ago");
    const title = container.querySelector(".session-title")!;
    expect(title.querySelector('[data-slot="session-source"]')).not.toBeNull();
    expect(title.contains(mark)).toBe(false);
    // It still shows when it is the only metadata.
    rerender(row(""));
    expect(screen.getByRole("img", { name: "Claude" })).toBeTruthy();
  });

  it("retains working metadata even without a timestamp", () => {
    const { container } = render(<SessionListItem {...props} activity="running" activityTime="" />);
    expect(container.querySelector('[data-slot="session-description"]')?.textContent).toBe(
      "Working",
    );
    expect(screen.getByRole("img", { name: "Running" })).toBeDefined();
  });

  it("retains the navigation idle status without a type label or subtitle", () => {
    const { container } = render(<SessionListItem {...props} showIdleStatus activityTime="" />);
    expect(screen.getByLabelText("Idle")).toBeDefined();
    expect(container.querySelector('[data-slot="session-description"]')).toBeNull();
  });
});

describe("session row action track", () => {
  it("uses no trailing track for an idle destination without actions", () => {
    const { container } = render(<SessionListItem {...props} />);
    expect(container.querySelector('[data-slot="nav-trailing"]')).toBeNull();
    expect(screen.getByTitle(props.session.title)).toBeDefined();
  });

  const activeStatuses = [
    ["waiting", "Waiting for your answer"],
    ["running", "Running"],
  ] as const;

  it.each(activeStatuses)(
    "exposes %s status and leaves Resolve admission to the backend on unselected or selected rows",
    (activity, statusLabel) => {
      const onOpen = vi.fn();
      const onResolve = vi.fn();
      const { rerender } = render(
        <SessionListItem {...props} activity={activity} onOpen={onOpen} onResolve={onResolve} />,
      );
      const checkWorkingRow = () => {
        expect(
          screen.getByRole("button", { name: `Resolve ${props.session.title}` }),
        ).toBeDefined();
        expect(screen.getByRole("img", { name: statusLabel })).toBeDefined();
      };
      checkWorkingRow();
      rerender(
        <SessionListItem
          {...props}
          selected
          activity={activity}
          onOpen={onOpen}
          onResolve={onResolve}
        />,
      );
      checkWorkingRow();
      fireEvent.click(screen.getByRole("button", { name: /^Review tutorial/ }));
      expect(onOpen).toHaveBeenCalledExactlyOnceWith(props.session.sessionId);
      expect(onResolve).not.toHaveBeenCalled();

      rerender(<SessionListItem {...props} selected onResolve={onResolve} />);
      fireEvent.click(screen.getByRole("button", { name: `Resolve ${props.session.title}` }));
      expect(onResolve).toHaveBeenCalledExactlyOnceWith(props.session.sessionId, true);
      rerender(<SessionListItem {...props} selected activity={activity} onResolve={onResolve} />);
      checkWorkingRow();
    },
  );

  it.each(activeStatuses)("preserves Delete and Restore while %s", (activity) => {
    const onResolve = vi.fn();
    const { rerender } = render(
      <SessionListItem
        {...props}
        session={{ ...props.session, draft: true }}
        activity={activity}
        onResolve={onResolve}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: `Delete ${props.session.title}` }));
    expect(onResolve).toHaveBeenLastCalledWith(props.session.sessionId, true);
    rerender(<SessionListItem {...props} resolved activity={activity} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: `Restore ${props.session.title}` }));
    expect(onResolve).toHaveBeenLastCalledWith(props.session.sessionId, false);
  });

  it("keeps blocked recovery accessible and allows Resolve", () => {
    const onOpen = vi.fn();
    const onResolve = vi.fn();
    render(<SessionListItem {...props} activity="blocked" onOpen={onOpen} onResolve={onResolve} />);
    expect(screen.getByRole("img", { name: "Needs your input" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: `Resolve ${props.session.title}` }));
    expect(onResolve).toHaveBeenCalledExactlyOnceWith(props.session.sessionId, true);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it.each(["stopped", undefined] as const)("resolves an eligible %s row", (activity) => {
    const onResolve = vi.fn();
    render(<SessionListItem {...props} activity={activity} selected onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: `Resolve ${props.session.title}` }));
    expect(onResolve).toHaveBeenCalledExactlyOnceWith(props.session.sessionId, true);
  });

  it("omits the action track for an idle family child but retains disclosure and selection", () => {
    const onOpen = vi.fn();
    const onToggleFamily = vi.fn();
    const { container } = render(
      <SessionListItem
        {...props}
        session={{
          ...props.session,
          familyParentSessionId: "parent",
          familyChildSessionIds: ["grandchild"],
        }}
        onOpen={onOpen}
        onResolve={vi.fn()}
        onToggleFamily={onToggleFamily}
        familyCollapsed
      />,
    );
    expect(container.querySelector('[data-slot="nav-trailing"]')).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: `Expand children of ${props.session.title}` }),
    );
    expect(onToggleFamily).toHaveBeenCalledWith("layout-session");
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Review tutorial/ }));
    expect(onOpen).toHaveBeenCalledWith("layout-session");
  });
});
