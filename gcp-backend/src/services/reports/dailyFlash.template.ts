/**
 * Daily Sales Flash PDF generator using PDFKit.
 *
 * Produces a landscape PDF with:
 *   Section 1: Corporate / Franchise / Total summary
 *   Section 2: Per-store detail (one row per store)
 *
 * Columns: Mon–Sun (sales + %vsLY) | WTD + %vsLY | PTD + %vsLY | QTD + %vsLY | YTD + %vsLY
 */
import PDFDocument from "pdfkit";
import type {
  DailyFlashReportData,
  SummaryFlashRow,
  StoreFlashRow,
  DaySales,
} from "../../models/report.types";

// ── layout constants ────────────────────────────────────────────────────────

const PAGE_W = 792; // landscape letter width (11 in × 72)
const PAGE_H = 612; // landscape letter height (8.5 in × 72)
const MARGIN = 14;
const USABLE_W = PAGE_W - MARGIN * 2; // 764

// Column widths — must fit: label + 7×(day+pct) + 4×(period+pct) ≤ 764
const LABEL_COL_W = 44; //  44
const DAY_SALES_W = 34; // ×7 = 238
const DAY_PCT_W = 24; // ×7 = 168  → day pairs = 406
const PERIOD_SALES_W = 38; // ×4 = 152
const PERIOD_PCT_W = 26; // ×4 = 104 → period pairs = 256
// Total: 44 + 406 + 256 = 706  (fits in 764)

const DAY_PAIR_W = DAY_SALES_W + DAY_PCT_W; // 58
const PERIOD_PAIR_W = PERIOD_SALES_W + PERIOD_PCT_W; // 64

// Row heights
const HEADER_ROW_H = 11;
const DATA_ROW_H = 10;

// Fonts
const FONT_SIZE_TITLE = 10;
const FONT_SIZE_HEADER = 4.5;
const FONT_SIZE_DATA = 4.5;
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
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "LETTER",
      layout: "landscape",
      margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
      bufferPages: true,
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    drawReport(doc, data);
    doc.end();
  });
}

// ── drawing logic ───────────────────────────────────────────────────────────

function drawReport(doc: PDFKit.PDFDocument, data: DailyFlashReportData) {
  let y = MARGIN;

  // ── Title ───────────────────────────────────────────────────────────────
  doc
    .font("Helvetica-Bold")
    .fontSize(FONT_SIZE_TITLE)
    .fillColor("#1a365d")
    .text(`Rusty Taco — Daily Sales Flash`, MARGIN, y, {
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

  // ── Section 1: Summary ──────────────────────────────────────────────────
  y = drawSectionLabel(doc, "SYSTEM SUMMARY", y);
  y = drawTableHeader(doc, data.dayHeaders, y);
  for (const row of data.summary) {
    const bg =
      row.label === "Corporate"
        ? CORP_BG
        : row.label === "Total"
          ? TOTAL_BG
          : undefined;
    const bold = row.label === "Total";
    y = drawDataRow(doc, row.label, row, y, bg, bold);
  }

  y += 8;

  // ── Section 2: Store Detail ─────────────────────────────────────────────
  y = drawSectionLabel(doc, "STORE DETAIL", y);
  y = drawTableHeader(doc, data.dayHeaders, y);

  for (let i = 0; i < data.stores.length; i++) {
    // Check if we need a new page
    if (y + DATA_ROW_H > PAGE_H - MARGIN - 10) {
      doc.addPage();
      y = MARGIN;
      y = drawSectionLabel(doc, "STORE DETAIL (continued)", y);
      y = drawTableHeader(doc, data.dayHeaders, y);
    }

    const store = data.stores[i];
    const bg = i % 2 === 1 ? ALT_ROW_BG : undefined;
    const label = store.storeId;
    y = drawDataRow(doc, label, store, y, bg, false);
  }
}

// ── table header ────────────────────────────────────────────────────────────

function drawTableHeader(
  doc: PDFKit.PDFDocument,
  dayHeaders: string[],
  y: number,
): number {
  // Background
  doc.rect(MARGIN, y, USABLE_W, HEADER_ROW_H).fill(HEADER_BG);

  doc.font("Helvetica-Bold").fontSize(FONT_SIZE_HEADER).fillColor(HEADER_FG);

  let x = MARGIN;

  // Label column
  doc.text("", x + 1, y + 2, { width: LABEL_COL_W - 2 });
  x += LABEL_COL_W;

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

// ── data row ────────────────────────────────────────────────────────────────

interface RowData {
  days: (DaySales | null)[];
  wtd: DaySales;
  ptd: DaySales;
  qtd: DaySales;
  ytd: DaySales;
}

function drawDataRow(
  doc: PDFKit.PDFDocument,
  label: string,
  row: RowData,
  y: number,
  bgColor?: string,
  bold?: boolean,
): number {
  // Background
  if (bgColor) {
    doc.rect(MARGIN, y, USABLE_W, DATA_ROW_H).fill(bgColor);
  }

  const fontName = bold ? "Helvetica-Bold" : "Helvetica";
  doc.font(fontName).fontSize(FONT_SIZE_DATA);

  let x = MARGIN;
  const textY = y + 2;

  // Label
  doc.fillColor("#1a1a1a").text(label, x + 1, textY, {
    width: LABEL_COL_W - 2,
    lineBreak: false,
  });
  x += LABEL_COL_W;

  // Day columns
  for (const cell of row.days) {
    if (cell === null) {
      // Future day — blank
      x += DAY_PAIR_W;
    } else {
      // Sales value
      doc.fillColor("#1a1a1a").text(fmtDollar(cell.sales), x + 1, textY, {
        width: DAY_SALES_W - 2,
        align: "right",
        lineBreak: false,
      });
      x += DAY_SALES_W;

      // % vs LY
      doc
        .fillColor(cell.vsLY >= 0 ? POSITIVE_COLOR : NEGATIVE_COLOR)
        .text(fmtPct(cell.vsLY), x + 1, textY, {
          width: DAY_PCT_W - 2,
          align: "right",
          lineBreak: false,
        });
      x += DAY_PCT_W;
    }
  }

  // Period columns
  for (const cell of [row.wtd, row.ptd, row.qtd, row.ytd]) {
    doc.fillColor("#1a1a1a").text(fmtDollar(cell.sales), x + 1, textY, {
      width: PERIOD_SALES_W - 2,
      align: "right",
      lineBreak: false,
    });
    x += PERIOD_SALES_W;

    doc
      .fillColor(cell.vsLY >= 0 ? POSITIVE_COLOR : NEGATIVE_COLOR)
      .text(fmtPct(cell.vsLY), x + 1, textY, {
        width: PERIOD_PCT_W - 2,
        align: "right",
        lineBreak: false,
      });
    x += PERIOD_PCT_W;
  }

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

// ── formatters ──────────────────────────────────────────────────────────────

function fmtDollar(v: number): string {
  if (v === 0) return "—";
  // Use K suffix for values ≥ 100,000 to save space
  if (Math.abs(v) >= 100000) {
    return "$" + (v / 1000).toFixed(0) + "K";
  }
  if (Math.abs(v) >= 1000) {
    return (
      "$" +
      v.toLocaleString("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      })
    );
  }
  return "$" + v.toFixed(0);
}

function fmtPct(v: number): string {
  if (v === 0) return "—";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(1)}%`;
}

function formatDate(ymd: string): string {
  const [y, m, d] = ymd.split("-");
  return `${parseInt(m)}/${parseInt(d)}/${y}`;
}
