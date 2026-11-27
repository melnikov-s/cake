import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { Effect, Option } from "effect";
import type { AgentProjectRepointInput } from "../../contracts/projects/agent-projects";
import { ProjectError } from "../../contracts/projects/project-error";
import { ProjectRepoints } from "../../services/projects/ProjectRepoints";
import { ApplicationRelaunch } from "../../services/startup/ApplicationRelaunch";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { activeProjectPaths } from "./projectActivity";

const fail = (message: string) => new ProjectError({ operation: "repointProject", message });
const within = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/**
 * Validates and schedules moving a registered Project to another folder. The move itself runs
 * at the next backend start (see project-repoint-migration), when no runtime holds Project
 * state; the desktop host relaunches immediately, a headless server must be restarted.
 */
export const repoint = Effect.fn("Projects.repoint")(function* (
  input: AgentProjectRepointInput,
  options: { readonly confirmRestart: boolean },
) {
  const application = yield* ApplicationState;
  const projects = application.snapshot().projects;
  const project = projects.find((candidate) => candidate.path === input.path);
  if (!project) return yield* fail(`No registered Project has the exact path ${input.path}.`);
  if (!isAbsolute(input.newPath))
    return yield* fail(`The new folder must be an absolute path: ${input.newPath}`);
  const newPath = yield* Effect.tryPromise({
    try: async () => {
      const canonical = await realpath(resolve(input.newPath));
      return (await stat(canonical)).isDirectory() ? canonical : undefined;
    },
    catch: () => fail(`No folder exists at ${input.newPath}.`),
  });
  if (!newPath) return yield* fail(`${input.newPath} is not a folder.`);
  if (newPath === project.path) return yield* fail(`${project.name} already uses ${newPath}.`);
  const registered = projects.find((candidate) => candidate.path === newPath);
  if (registered)
    return yield* fail(`${newPath} is already registered as the Project "${registered.name}".`);
  if (within(newPath, project.path) || within(project.path, newPath))
    return yield* fail("The new folder cannot contain, or sit inside, the current folder.");
  const nested = projects.find(
    (candidate) => candidate.path !== project.path && within(candidate.path, project.path),
  );
  if (nested)
    return yield* fail(
      `Another registered Project, "${nested.name}", lives inside ${project.path}; move or remove it first.`,
    );
  const records = yield* (yield* ManagedWorktrees)
    .records()
    .pipe(Effect.mapError((cause) => fail(cause.message)));
  const managed = records.find((record) => record.worktreePath === newPath);
  if (managed)
    return yield* fail(
      `${newPath} is a Cake-managed worktree of ${managed.projectPath}, not a Project root.`,
    );
  const repoints = yield* ProjectRepoints;
  const newRepository = yield* repoints.repository(newPath);
  // Active managed worktrees land into the Project's repository, so it must stay the same one.
  const active = records.find(
    (record) => record.projectPath === project.path && (record.state ?? "active") === "active",
  );
  if (active) {
    const current = yield* repoints.repository(active.worktreePath).pipe(Effect.option);
    if (Option.isSome(current) && current.value !== newRepository)
      return yield* fail(
        `${project.name} has active managed worktrees in ${current.value}, but ${newPath} belongs to ${newRepository}. Choose a checkout of the same repository, or land or discard those worktrees first.`,
      );
  }
  const running = yield* activeProjectPaths().pipe(Effect.mapError((cause) => fail(cause.message)));
  if (running.includes(project.path))
    return yield* fail(
      `${project.name} has running work (its Project Chat, a Project Session or a private worker). Wait for it to finish or stop it, then try again.`,
    );
  yield* repoints.request({ oldPath: project.path, newPath });
  const relaunch = yield* Effect.serviceOption(ApplicationRelaunch);
  const relaunching = Option.isSome(relaunch)
    ? yield* relaunch.value.relaunch(
        options.confirmRestart
          ? {
              message: `Restart Cake to move ${project.name}?`,
              detail: `${project.name} moves to ${newPath} when Cake restarts. Restarting stops running work in every Project. Choose Later to apply it the next time Cake starts.`,
            }
          : undefined,
      )
    : false;
  return {
    path: project.path,
    newPath,
    name: project.name,
    projectChatId: projectChatSessionId(newPath),
    restart: relaunching ? ("relaunching" as const) : ("pending" as const),
  };
});
