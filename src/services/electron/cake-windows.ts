import { session, type WebContents } from "electron";

const cakeWindows = new WeakSet<WebContents>();

/**
 * Names a window as Cake's own, for its resource use. Browser pages, editors and widget reviews
 * are web contents too; they stay out because only Cake's windows are named.
 */
export const markCakeWindow = (contents: WebContents) => void cakeWindows.add(contents);
export const isCakeWindow = (contents: WebContents) => cakeWindows.has(contents);

/**
 * Lets Cake ask a frozen window which code is running. Chromium only answers for documents that
 * allow it, and Cake's own document comes from a file, which has no headers of its own. Files that
 * open in any other web contents do not get the permission.
 */
export const allowWindowStacks = () =>
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ["file:///*"], types: ["mainFrame"] },
    ({ responseHeaders, webContents }, callback) =>
      callback(
        webContents && isCakeWindow(webContents)
          ? {
              responseHeaders: {
                ...responseHeaders,
                "Document-Policy": ["include-js-call-stacks-in-crash-reports"],
              },
            }
          : {},
      ),
  );
