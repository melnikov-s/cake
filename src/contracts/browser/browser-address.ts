/** Opened when neither the project nor all projects have a home page. */
export const DEFAULT_BROWSER_URL = "https://www.google.com/";
export const BROWSER_ADDRESS_MAX_LENGTH = 16_384;

const loadableProtocols = new Set([
  "http:",
  "https:",
  "file:",
  "about:",
  "data:",
  "view-source:",
  "chrome:",
]);

/** The address the browser loads for typed text. `localhost:3000` is a host and port, not a scheme. */
export function normalizeBrowserAddress(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return DEFAULT_BROWSER_URL;
  const hostAndPort = /^[a-z\d.-]+:\d+(?:[/?#]|$)/i.test(trimmed);
  if (!hostAndPort && /^[a-z][a-z\d+.-]*:/i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

/** The normalized spelling, so one page has one address however it was typed. */
export function canonicalBrowserAddress(value: string): string {
  const address = normalizeBrowserAddress(value);
  return URL.canParse(address) ? new URL(address).href : address;
}

export const isBackendPreviewAddress = (address: string) => address.startsWith("backend://");

/** A service on the backend's loopback, reached through a preview from a remote desktop. */
export function parseBackendPreview(address: string): { port: number; path: string } | undefined {
  if (!isBackendPreviewAddress(address) || !URL.canParse(address)) return undefined;
  const { hostname, username, password, port, pathname, search, hash } = new URL(address);
  if (hostname !== "localhost" || username || password || !port) return undefined;
  return { port: Number(port), path: pathname.slice(1) + search + hash };
}

export const backendPreviewProblem = "Backend previews require backend://localhost:<port>/";

/** A preview's own address stops working when its tunnel closes. */
const isPreviewTunnel = ({ hostname }: URL) => /^preview-[a-f\d]{32}\.localhost$/.test(hostname);

/** Why the address bar could not open this address, or undefined when it can. */
export function browserAddressProblem(value: string): string | undefined {
  if (!value.trim()) return "Enter an address.";
  if (value.trim().length > BROWSER_ADDRESS_MAX_LENGTH) return "That address is too long.";
  const address = normalizeBrowserAddress(value);
  if (isBackendPreviewAddress(address))
    return parseBackendPreview(address) ? undefined : backendPreviewProblem;
  if (!URL.canParse(address)) return "That is not a valid address.";
  const url = new URL(address);
  if (!loadableProtocols.has(url.protocol)) return `The browser cannot open ${url.protocol} links.`;
  if (isPreviewTunnel(url)) return "This preview address is temporary. Use backend://localhost.";
  return undefined;
}

/** Like `browserAddressProblem`, for a home page. Blank clears it. */
export function browserHomeProblem(value: string): string | undefined {
  if (!value.trim()) return undefined;
  // A preview tunnel needs a browser page to exist before it can open.
  if (isBackendPreviewAddress(value.trim())) return "A backend preview cannot be a home page.";
  return browserAddressProblem(value);
}

/** Where new pages start and Home goes. Never replaces a page that is already open. */
export function browserHomeUrl(project: string | undefined, allProjects: string | undefined) {
  return project?.trim() || allProjects?.trim() || DEFAULT_BROWSER_URL;
}
