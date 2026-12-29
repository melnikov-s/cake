/** The page that shows static HTML: no scripts, network, forms or styles from Cake. */
export const staticHtmlDocument = (body: string, before = "") =>
  `<!doctype html><html><head>${before}<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><style>html{color-scheme:light dark;font:14px system-ui}body{margin:12px;overflow:auto}svg,img,video{max-width:100%;height:auto}</style></head><body>${body}</body></html>`;
