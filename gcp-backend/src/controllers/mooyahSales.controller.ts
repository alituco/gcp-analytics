import type { Request, Response } from "express";
import {
  readMooyahSales,
  SalesScopeError,
  type MooyahSalesView,
} from "../repositories/mooyahSales.repo";
import { getDailyFlashFiscalBounds } from "../repositories/fiscalPeriods.repo";
import { getDaypartProfile } from "../services/dayparts/daypartProfiles";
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
            "lookback",
            ...(view === "hourly" ? ["period", "weekday"] : []),
            ...(view === "weekly" ? ["includeRevenueCenters"] : []),
          ].includes(key),
      )
    ) {
      return response.status(400).json({
        error: "invalid_filter",
        detail: "Unsupported sales filter.",
      });
    }
    const { date, storeId, weekday } = request.query;
    const rawLookback = request.query.lookback;
    const lookback = rawLookback === undefined ? null : Number(rawLookback);
    if (
      lookback !== null &&
      (typeof rawLookback !== "string" ||
        !Number.isInteger(lookback) ||
        lookback < 1 ||
        lookback > 371)
    )
      return response.status(400).json({ error: "invalid_lookback" });
    const includeRevenueCenters = request.query.includeRevenueCenters;
    if (
      includeRevenueCenters !== undefined &&
      (includeRevenueCenters !== "1" || !lookback)
    )
      return response
        .status(400)
        .json({ error: "invalid_revenue_center_filter" });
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
      const report = await readMooyahSales(
        view,
        date ?? null,
        storeId === undefined ? null : Number(storeId),
        undefined,
        period,
        weekday === undefined ? null : Number(weekday),
        lookback,
        includeRevenueCenters === "1",
      );
      if (!lookback) return response.json(report);
      let fiscal: Partial<Record<"PTD" | "QTD" | "YTD", string>> = {};
      try {
        const bounds = await getDailyFlashFiscalBounds("mooyah", report.date);
        fiscal = {
          PTD: bounds.ptd.startDate,
          QTD: bounds.qtd.startDate,
          YTD: bounds.ytd.startDate,
        };
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            error.message.startsWith("No fiscal period found")
          )
        )
          throw error;
      }
      return response.json({
        ...report,
        fiscal,
        ...(view === "daily"
          ? { daypartProfile: getDaypartProfile("mooyah") }
          : {}),
      });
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
