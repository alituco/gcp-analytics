import PDFDocument from "pdfkit";

import type {
  DunnWtdSummaryData,
  DunnWtdSummaryRow,
} from "./dunnDailyFlash.service";

const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;
const MARGIN_X = 22;
const MARGIN_TOP = 28;
const TITLE_ROW_HEIGHT = 11.5;
const HEADER_ROW_HEIGHT = 12.5;
const DATA_ROW_HEIGHT = 10.45;

const REVENUE_WIDTH = 384;
const FIRST_GAP = 20;
const TRAFFIC_WIDTH = 191;
const SECOND_GAP = 9;
const CHECK_AVERAGE_WIDTH =
  PAGE_WIDTH -
  MARGIN_X * 2 -
  REVENUE_WIDTH -
  FIRST_GAP -
  TRAFFIC_WIDTH -
  SECOND_GAP;

const REVENUE_COLUMNS = [0.35, 0.17, 0.17, 0.18, 0.13];
const METRIC_COLUMNS = [0.245, 0.245, 0.3, 0.21];

const TITLE_BACKGROUND = "#dbe6f6";
const GROUP_BACKGROUND = "#d8f0f2";
const TOTAL_BACKGROUND = "#eeeeee";
const GRID_COLOR = "#c7c7c7";
const TEXT_COLOR = "#111111";
const POSITIVE_COLOR = "#00a651";
const NEGATIVE_COLOR = "#f01919";

type MetricKind = "revenue" | "traffic" | "checkAverage";

type Cell = {
  text: string;
  color?: string;
  bold?: boolean;
  align?: "left" | "center" | "right";
};

export function generateDunnWtdSummaryPdf(
  data: DunnWtdSummaryData,
): Promise<Buffer> {
  return generateDunnComparisonSummaryPdf(data, {
    title: `Dunn Brothers WTD Summary - ${data.asOf}`,
    subject: "Week-to-date revenue, traffic, and check average",
  });
}

export function generateDunnDailyComparisonPdf(
  data: DunnWtdSummaryData,
): Promise<Buffer> {
  return generateDunnComparisonSummaryPdf(data, {
    title: `Dunn Brothers Daily Comparison - ${data.asOf}`,
    subject: "Daily revenue, traffic, and check average versus prior year",
  });
}

function generateDunnComparisonSummaryPdf(
  data: DunnWtdSummaryData,
  metadata: { title: string; subject: string },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: [PAGE_WIDTH, PAGE_HEIGHT],
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      bufferPages: true,
      info: {
        Title: metadata.title,
        Subject: metadata.subject,
      },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    drawSummary(doc, data);
    doc.end();
  });
}

function drawSummary(doc: PDFKit.PDFDocument, data: DunnWtdSummaryData): void {
  doc.save().rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT).fill("#ffffff").restore();

  const revenueX = MARGIN_X;
  const trafficX = revenueX + REVENUE_WIDTH + FIRST_GAP;
  const checkAverageX = trafficX + TRAFFIC_WIDTH + SECOND_GAP;
  let y = MARGIN_TOP;

  drawTitleRow(doc, revenueX, y, REVENUE_WIDTH, "Revenue");
  drawTitleRow(doc, trafficX, y, TRAFFIC_WIDTH, "Traffic");
  drawTitleRow(doc, checkAverageX, y, CHECK_AVERAGE_WIDTH, "Check Average");
  y += TITLE_ROW_HEIGHT;

  drawHeaderRow(doc, revenueX, y, REVENUE_WIDTH, REVENUE_COLUMNS, [
    "Location",
    data.currentPeriodLabel,
    data.priorPeriodLabel,
    "Change vs PY",
    "% vs PY",
  ]);
  drawHeaderRow(doc, trafficX, y, TRAFFIC_WIDTH, METRIC_COLUMNS, [
    data.currentPeriodLabel,
    data.priorPeriodLabel,
    "Change vs PY",
    "% vs PY",
  ]);
  drawHeaderRow(doc, checkAverageX, y, CHECK_AVERAGE_WIDTH, METRIC_COLUMNS, [
    data.currentPeriodLabel,
    data.priorPeriodLabel,
    "Change vs PY",
    "% vs PY",
  ]);
  y += HEADER_ROW_HEIGHT;

  for (const row of data.rows) {
    const revenueCells: Cell[] = [
      {
        text: row.label,
        bold: row.kind !== "store",
        align: "center",
      },
      ...metricCells(row, "revenue"),
    ];
    drawDataRow(
      doc,
      revenueX,
      y,
      REVENUE_WIDTH,
      REVENUE_COLUMNS,
      row,
      revenueCells,
    );
    drawDataRow(
      doc,
      trafficX,
      y,
      TRAFFIC_WIDTH,
      METRIC_COLUMNS,
      row,
      metricCells(row, "traffic"),
    );
    drawDataRow(
      doc,
      checkAverageX,
      y,
      CHECK_AVERAGE_WIDTH,
      METRIC_COLUMNS,
      row,
      metricCells(row, "checkAverage"),
    );
    y += DATA_ROW_HEIGHT;
  }
}

function drawTitleRow(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  title: string,
): void {
  drawCell(
    doc,
    x,
    y,
    width,
    TITLE_ROW_HEIGHT,
    {
      text: title,
      bold: true,
      align: "center",
    },
    TITLE_BACKGROUND,
    7.4,
  );
}

function drawHeaderRow(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  ratios: number[],
  labels: string[],
): void {
  let cellX = x;
  ratios.forEach((ratio, index) => {
    const cellWidth =
      index === ratios.length - 1 ? x + width - cellX : width * ratio;
    drawCell(
      doc,
      cellX,
      y,
      cellWidth,
      HEADER_ROW_HEIGHT,
      {
        text: labels[index] ?? "",
        bold: true,
        align: "center",
      },
      "#ffffff",
      6.5,
    );
    cellX += cellWidth;
  });
}

function drawDataRow(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  ratios: number[],
  row: DunnWtdSummaryRow,
  cells: Cell[],
): void {
  const background =
    row.kind === "group"
      ? GROUP_BACKGROUND
      : row.kind === "total"
        ? TOTAL_BACKGROUND
        : "#ffffff";
  let cellX = x;
  ratios.forEach((ratio, index) => {
    const cellWidth =
      index === ratios.length - 1 ? x + width - cellX : width * ratio;
    const cell = cells[index] ?? { text: "" };
    drawCell(
      doc,
      cellX,
      y,
      cellWidth,
      DATA_ROW_HEIGHT,
      resolveDataCellStyle(row, cell),
      background,
      6.55,
    );
    cellX += cellWidth;
  });
  if (row.kind === "total" && row.label === "Total Sales") {
    doc
      .save()
      .lineWidth(1.1)
      .strokeColor(TEXT_COLOR)
      .moveTo(x, y + DATA_ROW_HEIGHT)
      .lineTo(x + width, y + DATA_ROW_HEIGHT)
      .stroke()
      .restore();
  }
}

function resolveDataCellStyle(row: DunnWtdSummaryRow, cell: Cell): Cell {
  return {
    ...cell,
    align: "center",
    bold: cell.bold || row.kind === "group" || row.kind === "total",
  };
}

function drawCell(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
  height: number,
  cell: Cell,
  background: string,
  fontSize: number,
): void {
  doc
    .save()
    .lineWidth(0.45)
    .rect(x, y, width, height)
    .fillAndStroke(background, GRID_COLOR)
    .restore();

  doc
    .font(cell.bold ? "Helvetica-Bold" : "Helvetica")
    .fontSize(fontSize)
    .fillColor(cell.color ?? TEXT_COLOR)
    .text(cell.text, x + 2, y + (height - fontSize) / 2 - 0.45, {
      width: width - 4,
      height: fontSize + 1.5,
      align: cell.align ?? "right",
      ellipsis: true,
      lineBreak: false,
    });
}

function metricCells(row: DunnWtdSummaryRow, kind: MetricKind): Cell[] {
  if (!row.metrics)
    return [{ text: "" }, { text: "" }, { text: "" }, { text: "" }];
  const comparison = row.metrics[kind];
  return [
    { text: formatCurrent(comparison.current, kind) },
    { text: formatCurrent(comparison.prior, kind) },
    {
      text: formatChange(comparison.change, kind),
      color: changeColor(comparison.change),
    },
    {
      text: formatPercent(comparison.changePct),
      color: changeColor(comparison.change),
    },
  ];
}

function formatCurrent(value: number, kind: MetricKind): string {
  if (kind === "traffic") return formatInteger(value);
  return formatCurrency(value, kind === "checkAverage" ? 2 : 0);
}

function formatChange(value: number, kind: MetricKind): string {
  if (kind === "traffic") return formatInteger(value);
  return formatCurrency(value, kind === "checkAverage" ? 2 : 0);
}

function formatCurrency(value: number, decimals: number): string {
  if (Math.abs(value) < 0.0005) return "$ -";
  const amount = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return value < 0 ? `$ (${amount})` : `$ ${amount}`;
}

function formatInteger(value: number): string {
  const rounded = Math.round(value);
  if (rounded === 0) return "-";
  const amount = Math.abs(rounded).toLocaleString("en-US");
  return rounded < 0 ? `(${amount})` : amount;
}

function formatPercent(value: number | null): string {
  if (value == null) return "-";
  const normalized = Math.abs(value) < 0.0005 ? 0 : value;
  return `${normalized.toFixed(1)}%`;
}

function changeColor(value: number): string {
  if (value > 0.0005) return POSITIVE_COLOR;
  if (value < -0.0005) return NEGATIVE_COLOR;
  return TEXT_COLOR;
}

export const dunnWtdSummaryTemplateTestUtils = {
  resolveDataCellStyle,
};
