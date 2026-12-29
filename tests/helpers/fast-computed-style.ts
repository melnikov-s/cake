import { createRequire } from "node:module";

/** jsdom's own style rules. They keep what they find for an element until the page changes. */
interface StyleRules {
  propertiesWithResolvedValueImplemented: Record<string, unknown>;
  getDeclarationForElement(element: object): CSSStyleDeclaration;
  getResolvedValue(element: object, property: string): string;
}
/** The matcher that a document gets with its first computed style. */
interface DocumentInternals {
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
 * Makes `getComputedStyle` of jsdom fast with the same values. For every call jsdom runs over a
 * hundred selectors on the element and its parents, if the page has changed, and works out every
 * color. Queries by role ask for the style of each element, which took a quarter of all time in
 * window tests. Here most selectors are answered from the tag, and a value is worked out when it
 * is read. As in a browser, a style shows later changes of the page too.
 */
export function installFastComputedStyle() {
  // Testing Library asks jsdom's own window, Cake asks the global one. A worker keeps both for
  // all of its files.
  const view = document.defaultView as (Window & { cakeFastComputedStyle?: boolean }) | null;
  const internals = Object.getOwnPropertySymbols(document).find(
    ({ description }) => description === "impl",
  );
  if (!view || !internals || view.cakeFastComputedStyle) return;
  view.cakeFastComputedStyle = true;
  // SAFETY: jsdom keeps its implementation of a node under this symbol.
  const page = Reflect.get(document, internals) as DocumentInternals;
  // SAFETY: the interface has what jsdom's `getComputedStyle` itself uses of this module.
  const rules = createRequire(import.meta.url)(
    "jsdom/lib/jsdom/living/helpers/style-rules.js",
  ) as StyleRules;
  const { getComputedStyle } = view;

  const tests = new Map<string, Test>();
  let matcher: DocumentInternals["_nwsapiDontThrow"];
  const answerQuickly = () => {
    matcher = page._nwsapiDontThrow;
    if (!matcher) return;
    const { match } = matcher;
    matcher.match = (selector, element) => {
      let test = tests.get(selector);
      if (!test) tests.set(selector, (test = quickTest(selector)));
      return test(element) ?? match(selector, element);
    };
  };

  /** Colors take jsdom's whole way, as does anything about the style as a whole. */
  const colors = new Set(
    Object.keys(rules.propertiesWithResolvedValueImplemented).filter((name) => /color/.test(name)),
  );
  const inherited = new Map([
    ["visibility", "visibility"],
    ["pointer-events", "pointer-events"],
    ["pointerEvents", "pointer-events"],
  ]);
  const styleOf = (element: Element) => {
    // SAFETY: as for the document above.
    const implementation = Reflect.get(element, internals) as object;
    const own = () => rules.getDeclarationForElement(implementation);
    const whole = () => getComputedStyle.call(view, element);
    const valueOf = (name: string) =>
      inherited.has(name)
        ? rules.getResolvedValue(implementation, name)
        : (colors.has(name) ? whole() : own()).getPropertyValue(name);
    return new Proxy(own(), {
      get(_, key) {
        if (key === "getPropertyValue") return valueOf;
        const name = typeof key === "string" && inherited.get(key);
        if (name) return valueOf(name);
        const style =
          typeof key === "symbol" || /^\d+$|^cssText$|^length$|^item$|color/i.test(key)
            ? whole()
            : own();
        const value: unknown = Reflect.get(style, key);
        return typeof value === "function" ? value.bind(style) : value;
      },
    });
  };
  const styles = new WeakMap<Element, CSSStyleDeclaration>();

  const fastComputedStyle: typeof getComputedStyle = (element, pseudo) => {
    // jsdom notices no changes outside the page.
    if (pseudo || element.ownerDocument !== document || !element.isConnected)
      return getComputedStyle.call(view, element, pseudo);
    if (!matcher || matcher !== page._nwsapiDontThrow) answerQuickly();
    let style = styles.get(element);
    if (!style) styles.set(element, (style = styleOf(element)));
    return style;
  };
  view.getComputedStyle = fastComputedStyle;
  globalThis.getComputedStyle = fastComputedStyle;
}
