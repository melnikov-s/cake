import { tutorLevelLabels, type TutorTopic } from "../../../contracts/tutor/tutor-state";
import { Badge } from "../ui/badge";
import { cn } from "../../lib/utils";

export function TutorSkillMap({
  learning,
  inline = false,
}: {
  learning: Pick<TutorTopic, "title" | "skills" | "focusSkillId">;
  inline?: boolean;
}) {
  const { title, skills, focusSkillId } = learning;
  const now = Date.now();
  const overall = skills.length
    ? Math.round(
        (skills.reduce((total, skill) => total + skill.level, 0) / (5 * skills.length)) * 100,
      )
    : 0;
  return (
    <section
      aria-label={`${title} skill map`}
      data-slot={inline ? "tutor-inline-skill-map" : "tutor-accessory-skill-map"}
      className={cn(
        "min-w-0 w-full",
        inline && "rounded-lg border border-hairline bg-card/70 px-3.5 py-3",
      )}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h2 className="break-words text-sm font-semibold">
          {inline ? `${title} · Skill map` : title}
        </h2>
        {skills.length > 0 && <Badge size="sm">{overall}% mastery</Badge>}
      </header>
      {skills.length ? (
        <ul className="mt-2 divide-y divide-hairline-subtle">
          {skills.map((skill) => (
            <li key={skill.id} className="space-y-1.5 py-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 break-words text-xs font-medium">{skill.title}</div>
                <span
                  className="shrink-0 text-xs text-muted-foreground tabular-nums"
                  aria-label={`Mastery ${skill.level} of 5: ${tutorLevelLabels[skill.level]}`}
                >
                  {skill.level}/5
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div aria-hidden="true" className="flex w-16 gap-0.5">
                  {Array.from({ length: 5 }, (_, index) => (
                    <span
                      key={index}
                      className={cn(
                        "h-1 flex-1 rounded-full",
                        index >= skill.level
                          ? "bg-foreground/10"
                          : skill.level >= 4
                            ? "bg-success"
                            : skill.level === 1
                              ? "bg-warning"
                              : "bg-accent",
                      )}
                    />
                  ))}
                </div>
                <span className="text-xs text-muted-foreground">
                  {tutorLevelLabels[skill.level]}
                </span>
                {focusSkillId === skill.id && (
                  <Badge size="xs" variant="accent">
                    Focus
                  </Badge>
                )}
                {skill.reviewAt !== null && skill.reviewAt <= now && (
                  <Badge size="xs" variant="warning">
                    Review due
                  </Badge>
                )}
              </div>
              {skill.misconception && (
                <p className="break-words text-xs leading-relaxed text-muted-foreground">
                  {skill.misconception}
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          Complete the diagnostic to place your skills.
        </p>
      )}
    </section>
  );
}
