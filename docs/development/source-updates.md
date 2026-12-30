# Updating Cake from its checkout

A Cake that `pnpm start` or `pnpm build:start` runs from a checkout can update itself. When the checked-out branch has commits that the running build doesn't, an **Update** button appears at the right end of the title bar, left of the button that opens the Workspace. On phones and other touch screens it is an icon next to the menu button. Its tooltip has the number of new commits, the current step or that the update failed. A click builds the latest commit and restarts Cake into it. Nothing is fetched, pulled or pushed, and uncommitted changes are not part of the build.

Only the user starts an update. No agent tool does, and agents must not click the button.

The button never appears in a packaged app, in `pnpm dev`, in the headless server, or in a window that is connected to another computer's Cake.

## The launcher

[`scripts/start-snapshot.mjs`](../../scripts/start-snapshot.mjs) stays alive for as long as Cake runs. [`superviseCake`](../../scripts/source-launcher.mjs) in it starts one build after another:

- Cake sends `cake:restart` with the next build's directory and quits. The launcher starts that build.
- The new build sends `cake:started` once recovery is done, sharing is on again and its window works. If it exits with an error before that, or needs more than two minutes, the previous build starts again and shows the reason.
- The launcher answers `cake:started` with `cake:accepted`. From then on it does not return to the previous build. It says in `acknowledges` that it will answer, because launchers from before this did not.
- A new build that exits with code 0 was quit by the user.

The two sides may be of different versions, so keep these messages and the `CAKE_SOURCE_LAUNCH` variable compatible. A change to the launcher itself takes effect the next time the user starts Cake.

## Builds

Each update is an export of one commit in `~/.cake/source-builds/<checkout>/`, with its own `node_modules` from that commit's lockfile. The checkout's `out/` and `node_modules` are never touched, and the build does not enter the validation queue. A build that has started is named in `installed.json`, which is synced to disk, and then the earlier ones are deleted. If it can't be named or the launcher didn't accept it, they stay until a later start of it. The next `pnpm start` uses it unless `out/` has the same commit, a later one or one from another branch.

`update.log` in the same directory has the output of the last step.

`out/main/source-build.json` records a build's commit. An `out/` from before it existed offers no updates.

## Name and icon

macOS takes the name in the menu bar, the Dock and Activity Monitor from the application bundle, which is the unmodified Electron in `node_modules`. [`scripts/name-electron.mjs`](../../scripts/name-electron.mjs) puts Cake's name and icon into it. It runs when dependencies are installed, which includes every update, and before `pnpm start`, `start:direct` and `dev` for dependencies from before that.

The bundle identifier, the executable and its signature stay as Electron made them. macOS ties permissions and the Keychain to these, so naming the bundle must not sign it again. A new Electron version has another executable, with or without the name.

## Restarting

- Agents' turns are recovered as after any other restart, see [restart recovery](../architecture/cake-storage.md#primary-session-restart-recovery). Background commands and terminals end. A check of the [merge queue](../agent/auto-merge.md#merge-queue) goes on, and so does its batch. Only going back to a build from before this ignores that batch: the build starts it again, and can delete the checkout in which the check still runs.
- Browser sharing comes back at the same port with the same browsers signed in. The launcher passes them on in memory, with session cookies only as hashes. Browsers that were signed out, or whose passkey was removed, during an update that failed stay signed out, and stopped sign-ins stay stopped. An ordinary restart restores sharing if it was online, but requires fresh sign-ins.
- A browser page reloads once when another build answers it.
- Going back to the previous build does not undo changes that the new one made to saved data. While `previousBuildMayReturn()` is true, the new build must keep saved data in a form that the previous build reads: it starts no [journals](../architecture/cake-storage.md#large-documents) and leaves [artifact states](../architecture/cake-storage.md#artifact-state) in the catalog. That ends once the launcher has accepted the build and `installed.json` names it. If the launcher doesn't answer, it ends after the next `pnpm start`. If the build can't be named, it ends at a later start that can name it. A migration that cannot wait makes the previous build refuse the data, and its storage stays unavailable until an update succeeds.
