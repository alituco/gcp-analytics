export type AiCopilotChartSpec = {
  type: "bar" | "line" | "area";
  xKey: string;
  yKeys: string[];
  title: string;
};

export type AiCopilotPlan = {
  sql: string;
  chart: AiCopilotChartSpec | null;
};

export type AiCopilotSummary = {
  answer: string;
  insights: string[];
  followUps: string[];
};

export interface AiProvider {
  readonly providerName: string;
  readonly sqlModel: string;
  readonly summaryModel: string;
  generatePlan(input: {
    question: string;
    filtersSummary: string;
    allowedTables: string[];
    schemaGuide?: string;
  }): Promise<AiCopilotPlan>;
  summarizeResult(input: {
    question: string;
    filtersSummary: string;
    rowCount: number;
    rowsPreview: Array<Record<string, unknown>>;
    comparisonWindowText: string | null;
  }): Promise<AiCopilotSummary>;
}
