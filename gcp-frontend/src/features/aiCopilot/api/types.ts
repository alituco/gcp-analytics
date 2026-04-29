export type AiCopilotFilterMode = "fiscal" | "custom" | "inferred";
export type AiCopilotFiscalPeriod = "WTD" | "PTD" | "QTD" | "YTD";

export type AiCopilotFilters = {
  storeIds: number[];
  mode: AiCopilotFilterMode;
  fiscalPeriod?: AiCopilotFiscalPeriod;
  asOf?: string;
  startDate?: string;
  endDate?: string;
};

export type AiCopilotChart = {
  type: "bar" | "line" | "area";
  xKey: string;
  yKeys: string[];
  title: string;
};

export type AiCopilotTable = {
  columns: string[];
  rows: Array<Record<string, unknown>>;
};

export type AiCopilotQueryResponse = {
  sessionId: number;
  answer: string;
  insights: string[];
  followUps?: string[];
  chart: AiCopilotChart | null;
  table: AiCopilotTable;
  sql: string;
  meta: {
    model: string;
    durationMs: number;
    rowCount: number;
    comparisonWindow?: {
      current: { start: string; end: string };
      prior: { start: string; end: string };
    };
  };
};

export type AiCopilotSessionSummary = {
  id: number;
  title: string;
  isShared: boolean;
  isOwner: boolean;
  lastQuestion: string | null;
  lastTurnAt: string | null;
  turnCount: number;
  updatedAt: string;
};

export type AiCopilotSessionTurn = {
  id: number;
  turnNo: number;
  question: string;
  answer: string;
  insights: string[];
  followUps: string[];
  chart: AiCopilotChart | null;
  table: AiCopilotTable;
  sql: string;
  createdAt: string;
};

export type AiCopilotSessionDetail = {
  id: number;
  title: string;
  isShared: boolean;
  isOwner: boolean;
  createdAt: string;
  updatedAt: string;
  turns: AiCopilotSessionTurn[];
};
