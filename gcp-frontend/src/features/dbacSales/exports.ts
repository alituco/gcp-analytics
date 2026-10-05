export function csvText(
  rows: (string | number | null | undefined)[][],
): string {
  return rows
    .map((row) =>
      row
        .map((value) => {
          let text = value == null ? "" : String(value);
          // Prevent spreadsheet formulas when captured names are opened in Excel.
          if (typeof value === "string" && /^[\s]*[=+\-@]/.test(text))
            text = `'${text}`;
          return `"${text.replaceAll('"', '""')}"`;
        })
        .join(","),
    )
    .join("\r\n");
}

export function downloadCsv(
  name: string,
  rows: (string | number | null | undefined)[][],
) {
  const url = URL.createObjectURL(
    new Blob(["\ufeff", csvText(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
