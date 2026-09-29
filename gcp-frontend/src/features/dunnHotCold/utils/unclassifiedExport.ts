import type { UnclassifiedItem } from "../api/types";

export const UNCLASSIFIED_HEADERS = [
  "POS item ID",
  "POS item",
  "Quantity",
  "Net sales",
];

function spreadsheetText(value: string): string {
  const singleLine = value.replace(/[\t\r\n]+/g, " ");
  // POS names are external data. Keep spreadsheet-like names as literal text.
  return /^[\s]*[=+@-]/.test(singleLine) ? `'${singleLine}` : singleLine;
}

function htmlText(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!,
  );
}

export function unclassifiedTableClipboard(
  items: readonly UnclassifiedItem[],
): {
  text: string;
  html: string;
} {
  const rows = items.map((item) => [
    spreadsheetText(item.itemId),
    spreadsheetText(item.itemName),
    String(item.quantity),
    item.netSales.toFixed(2),
  ]);
  return {
    text: [UNCLASSIFIED_HEADERS, ...rows]
      .map((row) => row.join("\t"))
      .join("\n"),
    html: `<table><thead><tr>${UNCLASSIFIED_HEADERS.map((heading) => `<th>${heading}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${htmlText(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`,
  };
}
