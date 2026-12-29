/** Where a widget has the whole window or tab, not in a chat, which has no page padding. */
const page = 'html[data-sizing="viewport"]:not([data-presentation="inline"])';

/** Text and fields that the widget itself puts beside a board. Save messages have a role. */
const ownContent =
  ":is(h1,h2,h3,h4,h5,h6,p,ul,ol,dl,table,form,label,input,textarea,select):not([role],.excalidraw *)";

const board = `${page} body:has(#cake-widget-root .excalidraw):not(:has(#cake-widget-root ${ownContent}))`;

const root = `${board} #cake-widget-root`;
/** Every element between the widget's root and the board. */
const around = `${root} :has(.excalidraw):not(.excalidraw,.excalidraw *)`;

/**
 * Widgets reach the edges when their own CSS sets `body { padding: 0 }`. Excalidraw boards from
 * before Cake's template did that keep their saved bytes, so Cake removes the padding here, and
 * the fixed height that they had. `:where` lets an author's own layout direction win.
 */
const styles = [
  `${board}{padding:0}`,
  `:where(${root},${around}){display:flex;flex-direction:column}`,
  `${around}{flex:1 1 0!important;min-height:0;height:auto!important;max-height:none!important}`,
].join("");

export const withInlineWidgetLayout = (document: string) =>
  document.replace("</head>", () => `<style>${styles}</style></head>`);
