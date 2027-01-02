import { Schema } from "effect";

/** What the Cake menu in the menu bar opens, and most of it the bottom of the left bar too. */
export const cakeMenuLabels = {
  settings: "Settings",
  artifacts: "Artifacts",
  automations: "Automations",
  "activity-history": "Activity history",
  "plan-usage": "Plan usage",
  "browser-sharing": "Browser sharing",
} as const;

export const CakeMenuDestination = Schema.Literals([
  "settings",
  "artifacts",
  "automations",
  "activity-history",
  "plan-usage",
  "browser-sharing",
]);
export type CakeMenuDestination = typeof CakeMenuDestination.Type;
