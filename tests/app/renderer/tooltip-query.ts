import { queryHelpers } from "@testing-library/react";

/** The elements that show exactly this text as their tooltip. */
export const withTooltip = (text: string, container: HTMLElement = document.body) =>
  queryHelpers.queryAllByAttribute("data-tooltip", container, text);
