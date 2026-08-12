/**
 * Daily Sales Flash PDF generator using PDFKit.
 *
 * Produces a landscape PDF with:
 *   Section 1: Corporate / Franchise / Total summary
 *   Section 2: Per-store detail (one row per store)
 *
 * Columns: Mon–Sun (metric + %vsLY) | WTD + %vsLY | PTD + %vsLY | QTD + %vsLY | YTD + %vsLY
 */
import PDFDocument from "pdfkit";
import type {
  DailyFlashObligationRow,
  DailyFlashReportData,
  DaySales,
  StoreFlashRow,
} from "../../models/report.types";

export type DailyFlashPdfValueFormat = "currency" | "integer";

export type DailyFlashPdfOptions = {
  title?: string;
  valueFormat?: DailyFlashPdfValueFormat;
  systemSummaryMode?: "full" | "total-only";
  summaryOrder?: "comp-first" | "system-first";
  systemSummaryTitle?: string;
  compSummaryTitle?: string;
  hideEmptyStoreSections?: boolean;
  storeGroupMode?: "comp-status" | "label";
  singlePage?: boolean;
  hierarchyMode?: "standard" | "dunn-reference";
};

// ── layout constants ────────────────────────────────────────────────────────

const PAGE_W = 792; // landscape letter width (11 in × 72)
const PAGE_H = 612; // landscape letter height (8.5 in × 72)
const MARGIN = 14;
const USABLE_W = PAGE_W - MARGIN * 2; // 764

// Column widths — must fit: left cols + 7×(day+pct) + 4×(period+pct) = 764
const STORE_ID_COL_W = 30;
const ENTITY_COL_W = 62;
const STORE_NAME_COL_W = 54;
const LEFT_COLS_W = STORE_ID_COL_W + ENTITY_COL_W + STORE_NAME_COL_W; // 146

const DAY_SALES_W = 32; // ×7 = 224
const DAY_PCT_W = 22; // ×7 = 154  → day pairs = 378
const PERIOD_SALES_W = 36; // ×4 = 144
const PERIOD_PCT_W = 24; // ×4 = 96 → period pairs = 240
// Total: 146 + 378 + 240 = 764

const DAY_PAIR_W = DAY_SALES_W + DAY_PCT_W; // 58

// Row heights
const HEADER_ROW_H = 11;
const DATA_ROW_H = 10;

// Fonts
const FONT_SIZE_TITLE = 10;
const FONT_SIZE_HEADER = 4.5;
const FONT_SIZE_DATA = 4.0;
const FONT_SIZE_SECTION = 6;

// Colors
const HEADER_BG = "#1a365d"; // dark navy
const HEADER_FG = "#ffffff";
const CORP_BG = "#ebf5fb"; // light blue tint for corporate row
const TOTAL_BG = "#d5f5e3"; // light green tint for total row
const ALT_ROW_BG = "#f8f9fa"; // light gray for alternating rows
const POSITIVE_COLOR = "#16a34a"; // green
const NEGATIVE_COLOR = "#dc2626"; // red

// ── public API ──────────────────────────────────────────────────────────────

export function generateDailyFlashPdf(
  data: DailyFlashReportData,
  options: DailyFlashPdfOptions = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = options.singlePage
      ? new PDFDocument({
          size: [PAGE_W, singlePageHeight(data, options)],
          margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
          bufferPages: true,
        })
      : new PDFDocument({
          size: "LETTER",
          layout: "landscape",
          margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
          bufferPages: true,
        });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    drawReport(doc, data, options);
    doc.end();
  });
}

// ── drawing logic ───────────────────────────────────────────────────────────

function drawReport(
  doc: PDFKit.PDFDocument,
  data: DailyFlashReportData,
  options: DailyFlashPdfOptions,
) {
  let y = MARGIN;
  const title = options.title ?? "Rusty Taco Daily Sales Report";
  const valueFormat = options.valueFormat ?? "currency";
  const summaryGap = options.systemSummaryMode === "total-only" ? 6 : 8;
  const obligationRows = data.obligationRows ?? [];
  const hasObligationRows = obligationRows.length > 0;
  const obligationReserve = hasObligationRows
    ? obligationSectionHeight(obligationRows.length) + 8
    : 10;

  // ── Title ───────────────────────────────────────────────────────────────
  doc
    .font("Helvetica-Bold")
    .fontSize(FONT_SIZE_TITLE)
    .fillColor("#1a365d")
    .text(title, MARGIN, y, {
      width: USABLE_W,
      align: "center",
    });
  y += 14;

  doc
    .font("Helvetica")
    .fontSize(7)
    .fillColor("#555555")
    .text(`${data.weekLabel}  •  As of ${formatDate(data.asOf)}`, MARGIN, y, {
      width: USABLE_W,
      align: "center",
    });
  y += 14;

  if (options.hierarchyMode === "dunn-reference") {
    y = drawDunnReferenceBody(doc, data, y, valueFormat);
    if (hasObligationRows) {
      y += 8;
      y = drawObligationSection(doc, data.dayHeaders, obligationRows, y);
    }
    return;
  }

  const systemSummaryRows =
    options.systemSummaryMode === "total-only"
      ? data.summary.filter((row) => row.label === "Total")
      : data.summary;
  const summarySections = [
    {
      key: "comp",
      title: options.compSummaryTitle ?? "COMP SUMMARY",
      rows: data.compSummary,
    },
    {
      key: "system",
      title: options.systemSummaryTitle ?? "SYSTEM SUMMARY",
      rows: systemSummaryRows,
    },
  ];
  if (options.summaryOrder === "system-first") summarySections.reverse();

  for (const section of summarySections) {
    y = drawSectionLabel(doc, section.title, y);
    y = drawSummaryHeader(doc, data.dayHeaders, y);
    for (const row of section.rows) {
      const bg =
        row.label === "Corporate" || row.label === "Company"
          ? CORP_BG
          : row.label === "Total"
            ? TOTAL_BG
            : undefined;
      const bold =
        row.label === "Total" ||
        row.label.startsWith("System ") ||
        row.label.startsWith("Comp ");
      y = drawSummaryRow(doc, row.label, row, y, valueFormat, bg, bold);
    }
    y += summaryGap;
  }

  // ── Section 2: Store Detail (split non-comp vs comp) ───────────────────
  const nonCompStores = data.stores.filter((s) => !s.comp);
  const compStores = data.stores.filter((s) => s.comp);

  const drawStoreTable = (title: string, rows: StoreFlashRow[]) => {
    if (rows.length === 0 && options.hideEmptyStoreSections) return;
    y = drawSectionLabel(doc, title, y);
    y = drawStoreHeader(doc, data.dayHeaders, y);

    if (rows.length === 0) {
      doc
        .font("Helvetica-Oblique")
        .fontSize(FONT_SIZE_DATA)
        .fillColor("#666666")
        .text("No stores in this section.", MARGIN + 2, y + 2, {
          width: USABLE_W - 4,
        });
      y += DATA_ROW_H;
      return;
    }

    for (let i = 0; i < rows.length; i += 1) {
      // Check if we need a new page
      if (
        !options.singlePage &&
        y + DATA_ROW_H > doc.page.height - MARGIN - obligationReserve
      ) {
        doc.addPage();
        y = MARGIN;
        y = drawSectionLabel(doc, `${title} (continued)`, y);
        y = drawStoreHeader(doc, data.dayHeaders, y);
      }

      const store = rows[i];
      const bg = i % 2 === 1 ? ALT_ROW_BG : undefined;
      y = drawStoreRow(doc, store, y, valueFormat, bg);
    }
  };

  if (options.storeGroupMode === "label") {
    let groupIndex = 0;
    for (const [label, rows] of groupStoresByLabel(data.stores)) {
      if (groupIndex > 0) y += 8;
      drawStoreTable(storeGroupTitle(label), rows);
      groupIndex += 1;
    }
  } else {
    drawStoreTable("STORE DETAIL - COMP STORES", compStores);
    if (nonCompStores.length > 0 || !options.hideEmptyStoreSections) {
      y += 8;
      drawStoreTable("STORE DETAIL - NON-COMP", nonCompStores);
    }
  }

  if (hasObligationRows) {
    y += 8;
    const needed = obligationSectionHeight(obligationRows.length);
    if (!options.singlePage && y + needed > doc.page.height - MARGIN) {
      doc.addPage();
      y = MARGIN;
    }
    y = drawObligationSection(doc, data.dayHeaders, obligationRows, y);
  }
}

function drawDunnReferenceBody(
  doc: PDFKit.PDFDocument,
  data: DailyFlashReportData,
  y: number,
  valueFormat: DailyFlashPdfValueFormat,
): number {
  const summaryRows = data.summary;
  y = drawSummaryHeader(doc, data.dayHeaders, y, "");
  for (const row of summaryRows) {
    y = drawSummaryRow(
      doc,
      row.label,
      row,
      y,
      valueFormat,
      undefined,
      true,
      STORE_ID_COL_W,
    );
  }

  y += 8;
  y = drawReferenceSectionLabel(
    doc,
    summaryRows.find((row) => row.label.startsWith("Comp "))?.label ??
      "Comp Summary",
    y,
  );
  for (const row of data.compSummary) {
    y = drawSummaryRow(
      doc,
      row.label,
      row,
      y,
      valueFormat,
      undefined,
      true,
      STORE_ID_COL_W + 12,
    );
  }

  let groupIndex = 0;
  for (const [label, stores] of groupStoresByLabel(data.stores)) {
    y += groupIndex === 0 ? 12 : 8;
    y = drawReferenceSectionLabel(doc, referenceStoreGroupTitle(label), y);
    for (let index = 0; index < stores.length; index += 1) {
      const bg = index % 2 === 1 ? ALT_ROW_BG : undefined;
      y = drawReferenceStoreRow(doc, stores[index], y, valueFormat, bg);
    }
    groupIndex += 1;
  }

  return y;
}

function groupStoresByLabel(
  stores: StoreFlashRow[],
): Map<string, StoreFlashRow[]> {
  const groups = new Map<string, StoreFlashRow[]>();
  for (const store of stores) {
    const label = store.label.trim() || "Other";
    const rows = groups.get(label) ?? [];
    rows.push(store);
    groups.set(label, rows);
  }
  return groups;
}

function singlePageHeight(
  data: DailyFlashReportData,
  options: DailyFlashPdfOptions,
): number {
  const summaryGap = options.systemSummaryMode === "total-only" ? 6 : 8;
  const systemSummaryRows =
    options.systemSummaryMode === "total-only"
      ? data.summary.filter((row) => row.label === "Total")
      : data.summary;
  const tableHeight = (rowCount: number) =>
    10 + HEADER_ROW_H + Math.max(rowCount, 1) * DATA_ROW_H;
  const visibleTableHeight = (rowCount: number) =>
    rowCount === 0 && options.hideEmptyStoreSections
      ? 0
      : tableHeight(rowCount);

  if (options.hierarchyMode === "dunn-reference") {
    let height = MARGIN + 28 + HEADER_ROW_H;
    height += systemSummaryRows.length * DATA_ROW_H;
    height += 8 + 10 + data.compSummary.length * DATA_ROW_H;
    let groupIndex = 0;
    for (const rows of groupStoresByLabel(data.stores).values()) {
      height += groupIndex === 0 ? 12 : 8;
      height += 10 + rows.length * DATA_ROW_H;
      groupIndex += 1;
    }
    if ((data.obligationRows?.length ?? 0) > 0) {
      height += 8 + obligationSectionHeight(data.obligationRows!.length);
    }
    return Math.max(PAGE_H, Math.ceil(height + MARGIN + 2));
  }

  let height = MARGIN + 28;
  height += tableHeight(data.compSummary.length) + summaryGap;
  height += tableHeight(systemSummaryRows.length) + summaryGap;

  if (options.storeGroupMode === "label") {
    let groupIndex = 0;
    for (const rows of groupStoresByLabel(data.stores).values()) {
      if (groupIndex > 0) height += 8;
      height += visibleTableHeight(rows.length);
      groupIndex += 1;
    }
  } else {
    const compStoreCount = data.stores.filter((store) => store.comp).length;
    const nonCompStoreCount = data.stores.length - compStoreCount;
    height += visibleTableHeight(compStoreCount);
    if (nonCompStoreCount > 0 || !options.hideEmptyStoreSections) {
      height += 8 + visibleTableHeight(nonCompStoreCount);
    }
  }

  if ((data.obligationRows?.length ?? 0) > 0) {
    height += 8 + obligationSectionHeight(data.obligationRows!.length);
  }

  return Math.max(PAGE_H, Math.ceil(height + MARGIN + 2));
}

function storeGroupTitle(label: string): string {
  const normalized = label.trim().toLowerCase();
  if (normalized === "corporate") return "CORPORATE STORES";
  if (normalized === "zone 1" || normalized === "zone_1") {
    return "ZONE 1 STORES";
  }
  if (normalized === "zone 2" || normalized === "zone_2") {
    return "ZONE 2 STORES";
  }
  return `${label.trim().toUpperCase()} STORES`;
}

function referenceStoreGroupTitle(label: string): string {
  const normalized = label.trim().toLowerCase();
  if (normalized === "corporate") return "Corporate Stores";
  if (normalized === "zone 1" || normalized === "zone_1") {
    return "Zone 1 Stores";
  }
  if (normalized === "zone 2" || normalized === "zone_2") {
    return "Zone 2 Stores";
  }
  return `${label.trim()} Stores`;
}

// ── table header ────────────────────────────────────────────────────────────

function drawSummaryHeader(
  doc: PDFKit.PDFDocument,
  dayHeaders: string[],
  y: number,
  leftLabel = "Entity",
): number {
  // Background
  doc.rect(MARGIN, y, USABLE_W, HEADER_ROW_H).fill(HEADER_BG);

  doc.font("Helvetica-Bold").fontSize(FONT_SIZE_HEADER).fillColor(HEADER_FG);

  let x = MARGIN;

  doc.text(leftLabel, x + 1, y + 2, { width: LEFT_COLS_W - 2 });
  x += LEFT_COLS_W;

  // Day columns
  for (const hdr of dayHeaders) {
    doc.text(hdr, x + 1, y + 2, { width: DAY_SALES_W - 2, align: "right" });
    x += DAY_SALES_W;
    doc.text("% LY", x + 1, y + 2, { width: DAY_PCT_W - 2, align: "right" });
    x += DAY_PCT_W;
  }

  // Period columns
  for (const label of ["WTD", "PTD", "QTD", "YTD"]) {
    doc.text(label, x + 1, y + 2, {
      width: PERIOD_SALES_W - 2,
      align: "right",
    });
    x += PERIOD_SALES_W;
    doc.text("% LY", x + 1, y + 2, {
      width: PERIOD_PCT_W - 2,
      align: "right",
    });
    x += PERIOD_PCT_W;
  }

  return y + HEADER_ROW_H;
}

function drawStoreHeader(
  doc: PDFKit.PDFDocument,
  dayHeaders: string[],
  y: number,
): number {
  // Background
  doc.rect(MARGIN, y, USABLE_W, HEADER_ROW_H).fill(HEADER_BG);

  doc.font("Helvetica-Bold").fontSize(FONT_SIZE_HEADER).fillColor(HEADER_FG);

  let x = MARGIN;
  doc.text("Store ID", x + 1, y + 2, { width: STORE_ID_COL_W - 2 });
  x += STORE_ID_COL_W;
  doc.text("Entity", x + 1, y + 2, { width: ENTITY_COL_W - 2 });
  x += ENTITY_COL_W;
  doc.text("Store Name", x + 1, y + 2, { width: STORE_NAME_COL_W - 2 });
  x += STORE_NAME_COL_W;

  for (const hdr of dayHeaders) {
    doc.text(hdr, x + 1, y + 2, { width: DAY_SALES_W - 2, align: "right" });
    x += DAY_SALES_W;
    doc.text("% LY", x + 1, y + 2, { width: DAY_PCT_W - 2, align: "right" });
    x += DAY_PCT_W;
  }

  for (const label of ["WTD", "PTD", "QTD", "YTD"]) {
    doc.text(label, x + 1, y + 2, {
      width: PERIOD_SALES_W - 2,
      align: "right",
    });
    x += PERIOD_SALES_W;
    doc.text("% LY", x + 1, y + 2, {
      width: PERIOD_PCT_W - 2,
      align: "right",
    });
    x += PERIOD_PCT_W;
  }

  return y + HEADER_ROW_H;
}

// ── data row ────────────────────────────────────────────────────────────────

interface RowData {
  days: (DaySales | null)[];
  wtd: DaySales;
  ptd: DaySales;
  qtd: DaySales;
  ytd: DaySales;
}

function truncateToWidth(
  doc: PDFKit.PDFDocument,
  text: string,
  maxWidth: number,
): string {
  if (!text) return "";
  if (doc.widthOfString(text) <= maxWidth) return text;
  const ellipsis = "...";
  const ellipsisWidth = doc.widthOfString(ellipsis);
  if (ellipsisWidth >= maxWidth) return ellipsis;

  let out = text;
  while (out.length > 0 && doc.widthOfString(out) + ellipsisWidth > maxWidth) {
    out = out.slice(0, -1);
  }
  return out.length > 0 ? out + ellipsis : ellipsis;
}

function drawMetricCells(
  doc: PDFKit.PDFDocument,
  row: RowData,
  xStart: number,
  textY: number,
  valueFormat: DailyFlashPdfValueFormat,
): void {
  let x = xStart;

  // Day columns
  for (const cell of row.days) {
    if (cell === null) {
      // Future day — blank
      x += DAY_PAIR_W;
    } else {
      // Metric value
      doc
        .fillColor("#1a1a1a")
        .text(fmtValue(cell.sales, valueFormat), x + 1, textY, {
          width: DAY_SALES_W - 2,
          align: "right",
          lineBreak: false,
        });
      x += DAY_SALES_W;

      // % vs LY
      doc.fillColor(pctColor(cell.vsLY)).text(fmtPct(cell.vsLY), x + 1, textY, {
        width: DAY_PCT_W - 2,
        align: "right",
        lineBreak: false,
      });
      x += DAY_PCT_W;
    }
  }

  // Period columns
  for (const cell of [row.wtd, row.ptd, row.qtd, row.ytd]) {
    doc
      .fillColor("#1a1a1a")
      .text(fmtValue(cell.sales, valueFormat), x + 1, textY, {
        width: PERIOD_SALES_W - 2,
        align: "right",
        lineBreak: false,
      });
    x += PERIOD_SALES_W;

    doc.fillColor(pctColor(cell.vsLY)).text(fmtPct(cell.vsLY), x + 1, textY, {
      width: PERIOD_PCT_W - 2,
      align: "right",
      lineBreak: false,
    });
    x += PERIOD_PCT_W;
  }
}

function drawSummaryRow(
  doc: PDFKit.PDFDocument,
  label: string,
  row: RowData,
  y: number,
  valueFormat: DailyFlashPdfValueFormat,
  bgColor?: string,
  bold?: boolean,
  labelIndent = 0,
): number {
  // Background
  if (bgColor) {
    doc.rect(MARGIN, y, USABLE_W, DATA_ROW_H).fill(bgColor);
  }

  const fontName = bold ? "Helvetica-Bold" : "Helvetica";
  doc.font(fontName).fontSize(FONT_SIZE_DATA);

  let x = MARGIN;
  const textY = y + 2;

  const labelMaxWidth = LEFT_COLS_W - labelIndent - 2;
  const fittedLabel = truncateToWidth(doc, label, labelMaxWidth);
  doc.fillColor("#1a1a1a").text(fittedLabel, x + labelIndent + 1, textY, {
    width: labelMaxWidth,
    lineBreak: false,
  });
  x += LEFT_COLS_W;

  drawMetricCells(doc, row, x, textY, valueFormat);

  return y + DATA_ROW_H;
}

function drawReferenceStoreRow(
  doc: PDFKit.PDFDocument,
  store: StoreFlashRow,
  y: number,
  valueFormat: DailyFlashPdfValueFormat,
  bgColor?: string,
): number {
  if (bgColor) {
    doc.rect(MARGIN, y, USABLE_W, DATA_ROW_H).fill(bgColor);
  }

  const textY = y + 2;
  const storeLabel =
    `${String(store.storeIdNum).padStart(3, "0")} ${store.storeName ?? ""}`.trim();
  const storeLabelWidth = ENTITY_COL_W + STORE_NAME_COL_W - 2;

  doc.font("Helvetica").fontSize(FONT_SIZE_DATA).fillColor("#1a1a1a");
  doc.text(store.comp ? "Comp" : "", MARGIN + 1, textY, {
    width: STORE_ID_COL_W - 2,
    lineBreak: false,
  });

  doc.font("Helvetica-Bold").fontSize(FONT_SIZE_DATA);
  doc.text(
    truncateToWidth(doc, storeLabel, storeLabelWidth),
    MARGIN + STORE_ID_COL_W + 1,
    textY,
    { width: storeLabelWidth, lineBreak: false },
  );

  doc.font("Helvetica").fontSize(FONT_SIZE_DATA);
  drawMetricCells(doc, store, MARGIN + LEFT_COLS_W, textY, valueFormat);
  return y + DATA_ROW_H;
}

function drawStoreRow(
  doc: PDFKit.PDFDocument,
  store: StoreFlashRow,
  y: number,
  valueFormat: DailyFlashPdfValueFormat,
  bgColor?: string,
): number {
  if (bgColor) {
    doc.rect(MARGIN, y, USABLE_W, DATA_ROW_H).fill(bgColor);
  }

  doc.font("Helvetica").fontSize(FONT_SIZE_DATA);

  let x = MARGIN;
  const textY = y + 2;

  const storeIdText = truncateToWidth(
    doc,
    store.storeId ?? "",
    STORE_ID_COL_W - 2,
  );
  const entityText = truncateToWidth(
    doc,
    store.franchiseeName ?? "",
    ENTITY_COL_W - 2,
  );
  const storeNameText = truncateToWidth(
    doc,
    store.storeName ?? "",
    STORE_NAME_COL_W - 2,
  );

  doc.fillColor("#1a1a1a").text(storeIdText, x + 1, textY, {
    width: STORE_ID_COL_W - 2,
    lineBreak: false,
  });
  x += STORE_ID_COL_W;

  doc.fillColor("#1a1a1a").text(entityText, x + 1, textY, {
    width: ENTITY_COL_W - 2,
    lineBreak: false,
  });
  x += ENTITY_COL_W;

  doc.fillColor("#1a1a1a").text(storeNameText, x + 1, textY, {
    width: STORE_NAME_COL_W - 2,
    lineBreak: false,
  });
  x += STORE_NAME_COL_W;

  drawMetricCells(doc, store, x, textY, valueFormat);
  return y + DATA_ROW_H;
}

// ── section label ───────────────────────────────────────────────────────────

function drawSectionLabel(
  doc: PDFKit.PDFDocument,
  text: string,
  y: number,
): number {
  doc
    .font("Helvetica-Bold")
    .fontSize(FONT_SIZE_SECTION)
    .fillColor("#1a365d")
    .text(text, MARGIN, y);
  return y + 10;
}

function drawReferenceSectionLabel(
  doc: PDFKit.PDFDocument,
  text: string,
  y: number,
): number {
  doc
    .font("Helvetica-Bold")
    .fontSize(FONT_SIZE_SECTION)
    .fillColor("#1a1a1a")
    .text(text, MARGIN + STORE_ID_COL_W, y, {
      width: LEFT_COLS_W - STORE_ID_COL_W,
      lineBreak: false,
    });
  return y + 10;
}

function obligationSectionHeight(rowCount: number): number {
  return 10 + HEADER_ROW_H + rowCount * DATA_ROW_H;
}

function drawObligationSection(
  doc: PDFKit.PDFDocument,
  dayHeaders: string[],
  rows: DailyFlashObligationRow[],
  y: number,
): number {
  y = drawSectionLabel(doc, "ROYALTY / AD FUND OBLIGATION", y);
  y = drawObligationHeader(doc, dayHeaders, y);
  for (const row of rows) {
    y = drawObligationRow(doc, row, y);
  }
  return y;
}

function drawObligationHeader(
  doc: PDFKit.PDFDocument,
  dayHeaders: string[],
  y: number,
): number {
  doc.rect(MARGIN, y, USABLE_W, HEADER_ROW_H).fill(HEADER_BG);
  doc.font("Helvetica-Bold").fontSize(FONT_SIZE_HEADER).fillColor(HEADER_FG);

  let x = MARGIN;
  doc.text("Obligation", x + 1, y + 2, { width: LEFT_COLS_W - 2 });
  x += LEFT_COLS_W;

  for (const hdr of dayHeaders) {
    doc.text(hdr, x + 1, y + 2, { width: DAY_SALES_W - 2, align: "right" });
    x += DAY_PAIR_W;
  }

  doc.text("WTD", x + 1, y + 2, { width: PERIOD_SALES_W - 2, align: "right" });

  return y + HEADER_ROW_H;
}

function drawObligationRow(
  doc: PDFKit.PDFDocument,
  row: DailyFlashObligationRow,
  y: number,
): number {
  doc.font("Helvetica").fontSize(FONT_SIZE_DATA);

  let x = MARGIN;
  const textY = y + 2;

  const fittedLabel = truncateToWidth(doc, row.label, LEFT_COLS_W - 2);
  doc.fillColor("#1a1a1a").text(fittedLabel, x + 1, textY, {
    width: LEFT_COLS_W - 2,
    lineBreak: false,
  });
  x += LEFT_COLS_W;

  for (const dayAmount of row.days) {
    if (dayAmount === null) {
      x += DAY_PAIR_W;
      continue;
    }
    doc.fillColor("#1a1a1a").text(fmtDollar(dayAmount), x + 1, textY, {
      width: DAY_SALES_W - 2,
      align: "right",
      lineBreak: false,
    });
    x += DAY_PAIR_W;
  }

  doc.fillColor("#1a1a1a").text(fmtDollar(row.wtd), x + 1, textY, {
    width: PERIOD_SALES_W - 2,
    align: "right",
    lineBreak: false,
  });

  return y + DATA_ROW_H;
}

// ── formatters ──────────────────────────────────────────────────────────────

function fmtDollar(v: number): string {
  if (v === 0) return "—";
  return (
    "$" +
    v.toLocaleString("en-US", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    })
  );
}

function fmtInteger(v: number): string {
  if (v === 0) return "—";
  return Math.round(v).toLocaleString("en-US");
}

function fmtValue(v: number, valueFormat: DailyFlashPdfValueFormat): string {
  return valueFormat === "integer" ? fmtInteger(v) : fmtDollar(v);
}

function pctColor(v: number | null): string {
  if (v === null) return "#1a1a1a";
  return v >= 0 ? POSITIVE_COLOR : NEGATIVE_COLOR;
}

function fmtPct(v: number | null): string {
  if (v === null) return "";
  if (v === 0) return "—";
  const sign = v > 0 ? "+" : "";
  const abs = Math.abs(v);

  // Default to 1 decimal, but for very small non-zero values use enough
  // decimals to surface at least one non-zero digit.
  let decimals = 1;
  if (abs < 0.1) {
    decimals = 2;
    while (decimals < 4 && Number(v.toFixed(decimals)) === 0) {
      decimals += 1;
    }
  }

  return `${sign}${v.toFixed(decimals)}%`;
}

function formatDate(ymd: string): string {
  const [y, m, d] = ymd.split("-");
  return `${parseInt(m)}/${parseInt(d)}/${y}`;
}
