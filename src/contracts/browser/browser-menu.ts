import { Schema } from "effect";

const Marked = Schema.Struct({ allProjects: Schema.Boolean, project: Schema.Boolean });

/** What a native Browser Mode menu shows. HTML menus would open behind the native page. */
export const BrowserMenu = Schema.TaggedUnion({
  /** The current page: where it is a favorite and the home page. */
  Page: { favorite: Marked, home: Marked },
  Home: { home: Marked },
  Favorite: {
    scope: Schema.Literals(["allProjects", "project"]),
    first: Schema.Boolean,
    last: Schema.Boolean,
  },
});
export type BrowserMenu = typeof BrowserMenu.Type;

export const BrowserMenuAction = Schema.Literals([
  "favorite-all-projects",
  "favorite-project",
  "home-all-projects",
  "home-project",
  "rename",
  "move-left",
  "move-right",
  "move-scope",
  "remove",
]);
export type BrowserMenuAction = typeof BrowserMenuAction.Type;

interface BrowserMenuItem {
  readonly label: string;
  readonly action: BrowserMenuAction;
  readonly checked?: boolean;
  readonly disabled?: boolean;
}

/** Groups are separated by a line. Without a project only the all-projects choices remain. */
export function browserMenuGroups(
  menu: BrowserMenu,
  projectName?: string,
): ReadonlyArray<ReadonlyArray<BrowserMenuItem>> {
  if (menu._tag === "Favorite")
    return [
      [{ label: "Rename", action: "rename" }],
      [
        { label: "Move Left", action: "move-left", disabled: menu.first },
        { label: "Move Right", action: "move-right", disabled: menu.last },
        ...(projectName === undefined
          ? []
          : [
              {
                label: `Move to ${menu.scope === "project" ? "All Projects" : projectName}`,
                action: "move-scope" as const,
              },
            ]),
      ],
      [{ label: "Remove", action: "remove" }],
    ];
  const choices = (
    label: string,
    kind: "favorite" | "home",
    marked: typeof Marked.Type,
  ): ReadonlyArray<BrowserMenuItem> => [
    {
      label: `${label} for All Projects`,
      action: `${kind}-all-projects`,
      checked: marked.allProjects,
    },
    ...(projectName === undefined
      ? []
      : [
          {
            label: `${label} for ${projectName}`,
            action: `${kind}-project` as const,
            checked: marked.project,
          },
        ]),
  ];
  const home = choices("Home Page", "home", menu.home);
  return menu._tag === "Home" ? [home] : [choices("Favorite", "favorite", menu.favorite), home];
}
