/** What jsdom keeps behind a document: its style cache and the matcher of its style rules. */
interface DocumentInternals {
  _styleCache: object | null;
  _nwsapiDontThrow?: { match(selector: string, element: Element): boolean };
}

type Test = (element: Element) => boolean | undefined;
const html = "http://www.w3.org/1999/xhtml";

/** Answers a selector from the tag or one attribute, or not at all if that does not decide it. */
export function quickTest(selector: string | undefined): Test {
  const undecided = () => undefined;
  // Rules such as `@keyframes` have no selector.
  if (selector === undefined) return undecided;
  const attribute = /^\[([a-z-]+)\]$/.exec(selector)?.[1];
  if (attribute) return (element) => element.hasAttribute(attribute);
  // Commas and spaces inside these do not separate selectors.
  if (/[\\(|]|["'][^"']*[^\w"'-][^"']*["']/.test(selector)) return undecided;
  const parts = selector.split(",").map((part) => part.trim());
  const tags = new Set<string>();
  for (const part of parts) {
    const tag = /^[a-z][\w-]*/i.exec(part.split(/[\s>+~]+/).at(-1)!)?.[0];
    if (!tag) return undecided;
    tags.add(tag.toLowerCase());
  }
  const onlyTags = parts.every((part) => /^[a-z][a-z0-9]*$/.test(part));
  return (element) => {
    if (!tags.has(element.localName.toLowerCase())) return false;
    return onlyTags && element.namespaceURI === html ? true : undefined;
  };
}

/**
 * Makes `getComputedStyle` of jsdom fast with the same results. jsdom runs over a hundred
 * selectors on an element, and again after every change of the page, and builds a new style for
 * every call. Queries by role ask for the style of each element, which took a quarter of all time
 * in window tests. Here most selectors are answered from the tag, and an unchanged page keeps its
 * styles.
 */
export function installFastComputedStyle() {
  // Testing Library asks jsdom's own window, Cake asks the global one. A worker keeps both for
  // all of its files.
  const view = document.defaultView as (Window & { cakeFastComputedStyle?: boolean }) | null;
  if (!view || view.cakeFastComputedStyle) return;
  view.cakeFastComputedStyle = true;
  const internals = Object.getOwnPropertySymbols(document).find(
    ({ description }) => description === "impl",
  );
  if (!internals) return;
  // SAFETY: jsdom keeps its implementation of a node under this symbol.
  const implementation = Reflect.get(document, internals) as DocumentInternals;
  const { getComputedStyle } = view;
  const tests = new Map<string, Test>();
  /** Per state of the page, because jsdom replaces its own cache when the page changes. */
  const styles = new WeakMap<object, WeakMap<Element, CSSStyleDeclaration>>();
  let matcher: DocumentInternals["_nwsapiDontThrow"];

  const answerQuickly = () => {
    matcher = implementation._nwsapiDontThrow;
    if (!matcher) return;
    const { match } = matcher;
    matcher.match = (selector, element) => {
      let test = tests.get(selector);
      if (!test) tests.set(selector, (test = quickTest(selector)));
      return test(element) ?? match(selector, element);
    };
  };

  const fastComputedStyle: typeof getComputedStyle = (element, pseudo) => {
    // jsdom notices no changes outside the page.
    if (pseudo || element.ownerDocument !== document || !element.isConnected)
      return getComputedStyle.call(view, element, pseudo);
    if (matcher !== implementation._nwsapiDontThrow) answerQuickly();
    const known = implementation._styleCache && styles.get(implementation._styleCache);
    const saved = known?.get(element);
    if (saved) return saved;
    const style = getComputedStyle.call(view, element);
    const cache = implementation._styleCache;
    if (cache) {
      if (!styles.has(cache)) styles.set(cache, new WeakMap());
      styles.get(cache)!.set(element, style);
    }
    return style;
  };
  view.getComputedStyle = fastComputedStyle;
  globalThis.getComputedStyle = fastComputedStyle;
}
