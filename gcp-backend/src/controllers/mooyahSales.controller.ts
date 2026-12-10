import type { Request, Response } from "express";
import {
  readMooyahSales,
  SalesScopeError,
  type MooyahSalesView,
} from "../repositories/mooyahSales.repo";
import { isBusinessDate } from "../services/accessV2/scope";

export function getMooyahSales(view: MooyahSalesView) {
  return async (request: Request, response: Response) => {
    response.set("Cache-Control", "private, no-store");
    if (
      Object.keys(request.query).some(
        (key) =>
          ![
            "date",
            "storeId",
            ...(view === "hourly" ? ["period", "weekday"] : []),
          ].includes(key),
      )
    ) {
      return response.status(400).json({
        error: "invalid_filter",
        detail: "Unsupported sales filter.",
      });
    }
    const { date, storeId, weekday } = request.query;
    const period = request.query.period ?? "DAY";
    if (period !== "DAY" && period !== "WTD" && period !== "4W")
      return response.status(400).json({ error: "invalid_period" });
    if (
      weekday !== undefined &&
      (period === "DAY" ||
        typeof weekday !== "string" ||
        !/^[0-6]$/.test(weekday))
    )
      return response.status(400).json({ error: "invalid_weekday" });
    if (date !== undefined && !isBusinessDate(date))
      return response
        .status(400)
        .json({ error: "invalid_date", detail: "Use YYYY-MM-DD." });
    if (
      storeId !== undefined &&
      (typeof storeId !== "string" ||
        !/^[1-9]\d*$/.test(storeId) ||
        !Number.isSafeInteger(Number(storeId)))
    )
      return response
        .status(400)
        .json({ error: "invalid_store", detail: "Use a positive store ID." });
    try {
      return response.json(
        await readMooyahSales(
          view,
          date ?? null,
          storeId === undefined ? null : Number(storeId),
          undefined,
          period,
          weekday === undefined ? null : Number(weekday),
        ),
      );
    } catch (error) {
      if (error instanceof SalesScopeError)
        return response.status(403).json({ error: "forbidden" });
      console.error(`[mooyah/sales/${view}]`, error);
      return response
        .status(500)
        .json({ error: "Could not load MOOYAH sales." });
    }
  };
}
