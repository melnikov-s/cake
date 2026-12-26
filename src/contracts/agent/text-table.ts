export type Cell = string | number | boolean | undefined | null;

/** Keep exact routing strings lossless and every record on one physical line. */
export function cell(value: Cell): string {
  if (value === undefined || value === null) return "-";
  if (value === true) return "1";
  if (value === false) return "0";
  const text = String(value);
  return /[\t\r\n"\\]/.test(text) || text === "" || text === "-" ? JSON.stringify(text) : text;
}

export const row = (cells: readonly Cell[]) => cells.map(cell).join("\t");
