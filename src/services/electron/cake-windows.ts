import type { WebContents } from "electron";

const cakeWindows = new WeakSet<WebContents>();

/**
 * Names a window as Cake's own, for its resource use. Browser pages, editors and widget reviews
 * are web contents too; they stay out because only Cake's windows are named.
 */
export const markCakeWindow = (contents: WebContents) => void cakeWindows.add(contents);
export const isCakeWindow = (contents: WebContents) => cakeWindows.has(contents);
