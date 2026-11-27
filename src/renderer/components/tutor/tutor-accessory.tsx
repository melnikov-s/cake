import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../../stores/RootStore";
import { WorkspaceTabStrip } from "../workspace-tab-strip";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NavItem } from "../ui/nav-item";
import { GraduationCapIcon, PlusIcon, SkillIcon } from "../ui/icons";
import { TutorSkillMap } from "./tutor-skill-map";

export const TutorAccessory = observer(function TutorAccessory() {
  const tutor = useStore(RootStore).tutorStore;
  const { state, error } = tutor.props.learning;
  return (
    <>
      <header className="@container flex h-11 shrink-0 items-center border-b border-hairline-subtle px-3.5">
        <WorkspaceTabStrip
          label="Tutor content"
          showWidgets={false}
          tabs={[
            {
              id: "library",
              label: "Library",
              icon: <GraduationCapIcon />,
              active: tutor.tab === "library",
              onSelect: () => tutor.show("library"),
            },
            {
              id: "skills",
              label: "Skill Map",
              icon: <SkillIcon />,
              active: tutor.tab === "skills",
              onSelect: () => tutor.show("skills"),
            },
          ]}
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
        {(error || tutor.error) && (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {error ?? tutor.error}
          </p>
        )}
        {tutor.tab === "library" ? (
          <>
            {tutor.creating ? (
              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void tutor.createTopic();
                }}
              >
                <Input
                  aria-label="Topic name"
                  placeholder="e.g. Linear Algebra"
                  maxLength={160}
                  value={tutor.title}
                  onChange={(event) => {
                    tutor.title = event.target.value;
                  }}
                  autoFocus
                />
                <div className="flex gap-1.5">
                  <Button type="submit" size="sm" disabled={!tutor.title.trim() || tutor.busy}>
                    Create topic
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => tutor.cancelTopic()}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                disabled={!state || tutor.busy}
                onClick={() => tutor.beginTopic()}
              >
                <PlusIcon /> New Socratic Topic
              </Button>
            )}
            <h2 className="mt-4 mb-1.5 text-xs font-medium text-muted-foreground">Topics</h2>
            {!state ? (
              <p role="status" className="text-xs text-muted-foreground">
                Opening Library…
              </p>
            ) : state.items.length ? (
              <ul className="space-y-0.5">
                {state.items.map((item) => (
                  <li key={item.id}>
                    <NavItem
                      label={item.title}
                      description={
                        item.diagnosticComplete ? "Diagnostic complete" : "Diagnostic pending"
                      }
                      icon={<GraduationCapIcon />}
                      active={state.active?.id === item.id}
                      disabled={tutor.busy}
                      wholeRowAction
                      onClick={() => {
                        if (state.active?.id !== item.id)
                          void tutor.select({ _tag: "SelectItem", itemId: item.id });
                      }}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">No topics yet.</p>
            )}
          </>
        ) : state?.active ? (
          <TutorSkillMap topic={state.active} />
        ) : (
          <p className="text-xs text-muted-foreground">Select a topic in Library.</p>
        )}
      </div>
    </>
  );
});
