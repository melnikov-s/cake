const PREFIX = "widget:";

/** The name of a widget wherever Cake says who started or sent something. No session has it. */
export const widgetAddress = (lineageId: string) => `${PREFIX}${lineageId}`;

/** The widget of an address, or undefined for a session or a chat. */
export const widgetOfAddress = (address: string | undefined) =>
  address?.startsWith(PREFIX) ? address.slice(PREFIX.length) : undefined;

/** A widget has no conversation that a result could go to. */
export const widgetReadsResults =
  "A widget has no chat that a result could wake. Leave out resultDelivery or pass ignore. Then wait until sessions.info says that the session is idle, and read its answer with sessions.read.";
