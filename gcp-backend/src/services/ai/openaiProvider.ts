import type { AiCopilotPlan, AiCopilotSummary, AiProvider } from "./aiProvider";

type OpenAiChatMessage = {
  role: "system" | "user";
  content: string;
};

function sanitizeJsonText(value: unknown): string {
  const raw = String(value ?? "");
  // Remove null-bytes and any unpaired UTF-16 surrogate code units that can
  // produce invalid JSON payloads for strict parsers.
  let out = raw.replace(/\u0000/g, " ");
  const chars: string[] = [];
  for (let i = 0; i < out.length; i += 1) {
    const code = out.charCodeAt(i);
    // High surrogate
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = out.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        chars.push(out[i], out[i + 1]);
        i += 1;
      }
      continue;
    }
    // Low surrogate without a preceding high surrogate.
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    chars.push(out[i]);
  }
  return chars.join("");
}

function sanitizeApiKey(value: unknown): string | null {
  let key = String(value ?? "").trim();
  if (!key) return null;

  // Handle accidental quoted values in .env (single or double quotes).
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1);
  }

  // Remove hidden line breaks / whitespace from wrapped copy-pastes.
  key = key.replace(/[\r\n]/g, "").replace(/\s+/g, "");
  // Guard against common accidental paste suffixes like a trailing "/".
  if (key.startsWith("sk-")) {
    key = key.replace(/\/+$/, "");
  }
  return key.length > 0 ? key : null;
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v ?? "").trim()).filter(Boolean);
}

function parseChart(value: unknown): AiCopilotPlan["chart"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const type = String(raw.type ?? "")
    .trim()
    .toLowerCase();
  if (type !== "bar" && type !== "line" && type !== "area") return null;
  const xKey = String(raw.xKey ?? "").trim();
  const yKeys = parseStringArray(raw.yKeys);
  const title = String(raw.title ?? "").trim();
  if (!xKey || yKeys.length === 0 || !title) return null;
  return {
    type,
    xKey,
    yKeys,
    title,
  };
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export class OpenAiProvider implements AiProvider {
  readonly providerName = "openai";
  readonly sqlModel: string;
  readonly summaryModel: string;
  private readonly apiKey: string | null;
  private readonly baseUrl: string;

  constructor() {
    this.sqlModel = process.env.AI_COPILOT_SQL_MODEL ?? "gpt-5.2";
    this.summaryModel = process.env.AI_COPILOT_SUMMARY_MODEL ?? "gpt-5-mini";
    this.apiKey = sanitizeApiKey(process.env.OPENAI_API_KEY);
    this.baseUrl = String(
      process.env.OPENAI_BASE_URL ?? "https://api.openai.com",
    ).replace(/\/+$/, "");
  }

  private async chatCompletionJson(
    model: string,
    messages: OpenAiChatMessage[],
  ): Promise<Record<string, unknown>> {
    if (!this.apiKey) {
      throw new Error("OPENAI_API_KEY not configured or malformed");
    }

    const payloadObj = {
      model: sanitizeJsonText(model).trim(),
      response_format: { type: "json_object" as const },
      messages: messages.map((m) => ({
        role: m.role,
        content: sanitizeJsonText(m.content),
      })),
    };
    const payloadText = JSON.stringify(payloadObj);
    if (!payloadText || payloadText === "{}") {
      throw new Error("OpenAI payload serialization failed");
    }

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: payloadText,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `OpenAI request failed before response: ${detail}. Check OPENAI_API_KEY formatting and network access.`,
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const payloadHint =
        res.status === 400 && /parse the JSON body/i.test(text)
          ? ` payload_length=${payloadText.length}`
          : "";
      throw new Error(
        `OpenAI chat completion failed (${res.status}): ${text || res.statusText}${payloadHint}`,
      );
    }

    const payload = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string | null };
      }>;
    };
    const content = String(payload.choices?.[0]?.message?.content ?? "").trim();
    const parsed = parseJsonObject(content);
    if (!parsed) {
      throw new Error("OpenAI returned non-JSON completion content");
    }
    return parsed;
  }

  async generatePlan(input: {
    question: string;
    filtersSummary: string;
    allowedTables: string[];
    schemaGuide?: string;
  }): Promise<AiCopilotPlan> {
    const systemPrompt = [
      "You are a SQL copilot for PostgreSQL.",
      "Return only JSON with fields: sql (string), chart (object|null).",
      "chart object format: {type:'bar'|'line'|'area', xKey:string, yKeys:string[], title:string}.",
      "Use SELECT-only SQL. No DDL/DML.",
      "Use only these allowlisted tables:",
      input.allowedTables.join(", "),
      input.schemaGuide ? `Schema guide:\n${input.schemaGuide}` : "",
      "Always include filters from this context exactly:",
      input.filtersSummary,
      "Keep output table concise and ordered by importance.",
    ].join("\n");

    const userPrompt = `Question: ${input.question}`;
    const parsed = await this.chatCompletionJson(this.sqlModel, [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ]);

    const sql = String(parsed.sql ?? "").trim();
    if (!sql) throw new Error("OpenAI plan missing sql");
    return {
      sql,
      chart: parseChart(parsed.chart),
    };
  }

  async summarizeResult(input: {
    question: string;
    filtersSummary: string;
    rowCount: number;
    rowsPreview: Array<Record<string, unknown>>;
    comparisonWindowText: string | null;
  }): Promise<AiCopilotSummary> {
    const systemPrompt = [
      "You are an analytics assistant for restaurant operations.",
      "Return only JSON with keys: answer (string), insights (string[]), followUps (string[]).",
      "Keep insights concrete and short.",
      "Do not invent values not present in input.",
    ].join("\n");

    const userPrompt = JSON.stringify(
      {
        question: input.question,
        filtersSummary: input.filtersSummary,
        comparisonWindow: input.comparisonWindowText,
        rowCount: input.rowCount,
        rowsPreview: input.rowsPreview,
      },
      null,
      2,
    );

    const parsed = await this.chatCompletionJson(this.summaryModel, [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ]);

    const answer = String(parsed.answer ?? "").trim();
    const insights = parseStringArray(parsed.insights);
    const followUps = parseStringArray(parsed.followUps);

    return {
      answer:
        answer ||
        "I compared the selected data and surfaced the top drivers in the table.",
      insights:
        insights.length > 0
          ? insights
          : ["Top rows in the table explain the majority of the change."],
      followUps:
        followUps.length > 0
          ? followUps.slice(0, 6)
          : [
              "Break this down by store",
              "Show the same comparison for the prior period",
              "Show top drivers only for comp stores",
            ],
    };
  }
}
