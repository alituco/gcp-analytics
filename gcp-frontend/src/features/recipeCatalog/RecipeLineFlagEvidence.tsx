"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { recipeCatalogTarget } from "./brandViewerState";
import {
  getCatalogIngredient,
  getCatalogRecipe,
  listCatalogRecipes,
} from "./api";
import {
  type ServingGroup,
  type FlagUnit,
  type RecipeFlag,
} from "./recipeFlagsApi";
import {
  previewFlagCosts,
  type FlagCostChange,
  type FlagCostRequest,
  type FlagCostSummary,
} from "./recipeEditorApi";
import RecipeSkeleton from "./RecipeSkeleton";
import type { CatalogCostSummary, CatalogRecipe } from "./types";
import styles from "./RecipeLineFlagDialog.module.css";

export type EvidenceRecipe = {
  id: string;
  key: string;
  name: string;
  portion?: string | null;
  sourceQty?: number;
  targetId?: string | null;
};

function Resource<T>({
  load,
  children,
}: {
  load: (signal: AbortSignal) => Promise<T>;
  children: (data: T) => React.ReactNode;
}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  React.useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    load(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setError(
            e instanceof Error ? e.message : "Couldn’t load the details.",
          );
      });
    return () => controller.abort();
  }, [load]);
  return error ? (
    <p role="alert">{error}</p>
  ) : data === null ? (
    <RecipeSkeleton variant="rows" />
  ) : (
    <>{children(data)}</>
  );
}

function money(value?: string | number | null) {
  if (value == null || !Number.isFinite(Number(value))) return "Pending";
  return Number(value).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

function summary(cost?: FlagCostSummary | null) {
  if (!cost) return "Pending";
  return cost.complete
    ? money(cost.total)
    : cost.knownSubtotal != null
      ? money(cost.knownSubtotal) + " + missing"
      : "Pending";
}

function selectedCosts(recipe: CatalogRecipe, locationId?: string | null) {
  const costs = recipe.currentCosts;
  const selected =
    costs?.selectedLocationId === undefined
      ? (locationId ?? null)
      : costs.selectedLocationId;
  return costs?.histories.find((h) => h.storeId === selected)?.summary;
}

export function BatchRecipeInputs({
  id,
  date,
  locationId,
  ancestors = [],
}: {
  id: string;
  date: string;
  locationId?: string | null;
  ancestors?: string[];
}) {
  const load = React.useCallback(
    (signal: AbortSignal) => getCatalogRecipe(id, locationId, signal, date),
    [id, date, locationId],
  );
  const [expanded, setExpanded] = useState<string[]>([]);
  const fullRecipe = recipeCatalogTarget({
    recipeId: id,
    asOf: date,
    ...(locationId ? { costStore: locationId } : {}),
  });
  return (
    <div className={styles.batchRecipe}>
      <div className={styles.batchHeading}>
        <h3>Ingredients for one batch</h3>
        <Link
          href={fullRecipe}
          target="_blank"
          rel="noopener noreferrer"
          prefetch={false}
        >
          Open full recipe ↗
        </Link>
      </div>
      <Resource load={load}>
        {({ recipe }) =>
          recipe.components.length ? (
            <table aria-label={`Ingredients for one batch of ${recipe.name}`}>
              <thead>
                <tr>
                  <th scope="col">Ingredient or prep</th>
                  <th scope="col">Recipe amount</th>
                </tr>
              </thead>
              <tbody>
                {recipe.components.map((line) => {
                  const child = line.recipe;
                  const canExpand =
                    child &&
                    child.recipeId !== id &&
                    !ancestors.includes(child.recipeId);
                  const open = expanded.includes(line.componentId);
                  return (
                    <React.Fragment key={line.componentId}>
                      <tr>
                        <td>
                          {canExpand ? (
                            <button
                              type="button"
                              className={styles.link}
                              aria-expanded={open}
                              onClick={() =>
                                setExpanded((old) =>
                                  old.includes(line.componentId)
                                    ? old.filter(
                                        (key) => key !== line.componentId,
                                      )
                                    : [...old, line.componentId],
                                )
                              }
                            >
                              {child.name} {open ? "▾" : "▸"}
                            </button>
                          ) : (
                            (line.ingredient?.name ??
                            child?.name ??
                            "Unnamed component")
                          )}
                        </td>
                        <td>
                          {line.quantity == null
                            ? "Amount unavailable"
                            : `${line.quantity} ${line.unit || "(unit missing)"}`}
                        </td>
                      </tr>
                      {open && canExpand && (
                        <tr>
                          <td colSpan={2}>
                            <BatchRecipeInputs
                              id={child.recipeId}
                              date={date}
                              locationId={locationId}
                              ancestors={[...ancestors, id]}
                            />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Batch cost</th>
                  <td>
                    {summary(
                      recipe.currentCosts
                        ? selectedCosts(recipe, locationId)
                        : recipe.cost,
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          ) : (
            <p>No ingredients recorded for this batch.</p>
          )
        }
      </Resource>
    </div>
  );
}

function Components({
  recipe,
  targetId,
  locationId,
}: {
  recipe: CatalogRecipe;
  targetId?: string | null;
  locationId?: string | null;
}) {
  return (
    <div>
      {recipe.components.map((c) => {
        const hist = selectedCosts(recipe, locationId)?.componentCosts.find(
          (line) => line.componentId === c.componentId,
        );
        const row = recipe.cost?.lines.find(
          (line) =>
            line.componentId === c.componentId ||
            line.sourcePosition === c.position,
        );
        const isTarget =
          !!targetId &&
          (c.ingredient?.ingredientId === targetId ||
            c.recipe?.recipeId === targetId);
        return (
          <div className={styles.kv} data-target={isTarget} key={c.componentId}>
            <span>
              {c.quantity} {c.unit} {c.ingredient?.name ?? c.recipe?.name}
            </span>
            <span>
              {recipe.currentCosts
                ? summary(hist && { ...hist, total: hist.cost })
                : money(row?.cost)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function RecipeDetail({
  id,
  date,
  targetId,
  batch,
  locationId,
}: {
  id: string;
  date: string;
  targetId?: string | null;
  batch?: boolean;
  locationId?: string | null;
}) {
  const load = React.useCallback(
    (signal: AbortSignal) => getCatalogRecipe(id, locationId, signal, date),
    [id, date, locationId],
  );
  return (
    <Resource load={load}>
      {({ recipe }) => (
        <>
          {batch && <h3>One batch of {recipe.name}</h3>}
          <Components
            recipe={recipe}
            targetId={targetId}
            locationId={locationId}
          />
          {batch && (
            <>
              <div className={styles.kv}>
                <b>Batch cost</b>
                <b>
                  {summary(
                    recipe.currentCosts
                      ? selectedCosts(recipe, locationId)
                      : recipe.cost,
                  )}
                </b>
              </div>
              <div className={styles.kv}>
                <span>Finished yield</span>
                <span>
                  {recipe.batchYieldFlOz
                    ? recipe.batchYieldFlOz + " fl oz"
                    : recipe.batchYieldOz
                      ? recipe.batchYieldOz + " oz"
                      : "Pending"}
                </span>
              </div>
            </>
          )}
        </>
      )}
    </Resource>
  );
}

function Supplier({
  flag,
  date,
  locationId,
}: {
  flag: RecipeFlag;
  date: string;
  locationId?: string | null;
}) {
  const id = flag.purchasePortion?.ingredientId ?? flag.ingredientId;
  const load = React.useCallback(
    (signal: AbortSignal) => getCatalogIngredient(id!, signal),
    [id],
  );
  if (!id) return <p>Supplier product unavailable.</p>;
  return (
    <Resource load={load}>
      {({ ingredient }) => {
        const products = (ingredient.products ?? []).filter((p) =>
          flag.productId
            ? p.productId === flag.productId
            : p.mappingStatus !== "needs_review" && p.reviewDecision !== "bad",
        );
        return (
          <>
            <h3>Supplier pack</h3>
            {products.length ? (
              products.map((p) => {
                const recent = ingredient.priceHistory
                  ?.filter(
                    (series) =>
                      series.productId === p.productId ||
                      (series.sku === p.sku && series.supplier === p.supplier),
                  )
                  .flatMap((series) => series.points)
                  .filter((point) => point.date <= date)
                  .flatMap((point) => {
                    if (!locationId)
                      return [{ date: point.date, price: point.price }];
                    const location = point.stores?.find(
                      (entry) => entry.storeId === locationId,
                    );
                    return location && Number(location.totalCases) > 0
                      ? [
                          {
                            date: point.date,
                            price: String(
                              Number(location.totalSpend) /
                                Number(location.totalCases),
                            ),
                          },
                        ]
                      : [];
                  })
                  .sort((a, b) => b.date.localeCompare(a.date))[0];
                return (
                  <section key={p.productId} className={styles.workbook}>
                    <b>{p.name}</b>
                    <div className={styles.kv}>
                      <span>Supplier · SKU</span>
                      <span>
                        {p.supplier} · {p.sku}
                      </span>
                    </div>
                    <div className={styles.kv}>
                      <span>Pack</span>
                      <span>{p.costingPack ?? p.pack ?? "Unknown"}</span>
                    </div>
                    {recent && (
                      <div className={styles.kv}>
                        <span>Case price · {recent.date}</span>
                        <span>{money(recent.price)}</span>
                      </div>
                    )}
                  </section>
                );
              })
            ) : (
              <p>No linked supplier pack.</p>
            )}
          </>
        );
      }}
    </Resource>
  );
}

type Props = {
  tab: "recipes" | "source";
  flag: RecipeFlag;
  evidence: EvidenceRecipe[];
  canExclude: boolean;
  excluded: string[];
  servingGroup?: ServingGroup;
  disabled: boolean;
  onToggle: (key: string) => void;
  clickedId: string;
  clickedName: string;
  date: string;
  value: number | null;
  unit: FlagUnit;
  scale: boolean;
  locationId?: string | null;
};

export function RecipeLineFlagEvidence({
  tab,
  flag,
  evidence,
  canExclude,
  excluded,
  disabled,
  onToggle,
  clickedId,
  date,
  value,
  unit,
  scale,
  locationId,
  servingGroup,
}: Props) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const [costs, setCosts] = useState<Map<
    string,
    CatalogCostSummary | null | undefined
  > | null>(null);
  const memberIds = servingGroup?.memberIds.filter(
    (id) => !excluded.includes(id),
  );
  const request =
    tab === "recipes" &&
    value !== null &&
    evidence.length &&
    (!memberIds || memberIds.length)
      ? JSON.stringify({
          flagId: flag.id,
          expectedRevision:
            servingGroup?.expectedRevision ?? flag.expectedRevision,
          effectiveDate: date,
          quantity: value,
          unit,
          recipeIds: [...new Set(evidence.map((row) => row.id))],
          locationId: locationId ?? undefined,
          groupId: servingGroup?.id,
          memberIds,
        } satisfies FlagCostRequest)
      : "";
  const [preview, setPreview] = useState<{
    key: string;
    rows?: Map<string, FlagCostChange>;
    failed?: boolean;
  }>();
  useEffect(() => {
    if (!request) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      previewFlagCosts(JSON.parse(request) as FlagCostRequest, ctl.signal)
        .then((result) => {
          if (!ctl.signal.aborted)
            setPreview({
              key: request,
              rows: new Map(result.recipes.map((row) => [row.id, row])),
            });
        })
        .catch(() => {
          if (!ctl.signal.aborted) setPreview({ key: request, failed: true });
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [request]);
  const needsCurrent = tab === "recipes" && !request;
  useEffect(() => {
    if (!needsCurrent) return;
    setCosts(null);
    const ctl = new AbortController();
    listCatalogRecipes(locationId, ctl.signal, date)
      .then((r) => {
        if (!ctl.signal.aborted)
          setCosts(new Map(r.recipes.map((row) => [row.recipeId, row.cost])));
      })
      .catch(() => {});
    return () => ctl.abort();
  }, [date, needsCurrent, locationId]);
  if (tab === "source") {
    const id = flag.kind === "prep_yield" ? flag.recipeId : flag.subRecipeId;
    return id ? (
      <RecipeDetail id={id} date={date} batch locationId={locationId} />
    ) : (
      <Supplier flag={flag} date={date} locationId={locationId} />
    );
  }
  const rows = [...evidence].sort(
    (a, b) => Number(b.id === clickedId) - Number(a.id === clickedId),
  );
  return (
    <>
      {canExclude && (
        <p className={styles.muted}>
          Uncheck recipes that use a different portion. They’ll stay open for
          review.
        </p>
      )}
      {request && preview?.key === request && preview.failed && (
        <p role="status">Cost preview unavailable.</p>
      )}
      {!rows.length && <p>No other recipes are linked to this measurement.</p>}
      {rows.map((r) => {
        const direct =
          r.key === flag.id ||
          servingGroup?.memberIds.includes(r.key) ||
          flag.portionGroup?.members.some(
            (m) => m.flagId === r.key && !m.viaPrep,
          );
        const change =
          preview?.key === request ? preview.rows?.get(r.id) : undefined;
        const proposed =
          direct &&
          value != null &&
          (!scale || (r.sourceQty && Number.isFinite(r.sourceQty)))
            ? value * (scale ? r.sourceQty! : 1)
            : null;
        const open = expanded.includes(r.key);
        return (
          <div
            key={r.key}
            className={styles.recipeRow}
            data-excluded={excluded.includes(r.key)}
          >
            <div className={styles.kv}>
              <strong>
                {canExclude && (
                  <input
                    type="checkbox"
                    checked={!excluded.includes(r.key)}
                    disabled={disabled}
                    aria-label={"Apply to " + r.name}
                    onChange={() => onToggle(r.key)}
                  />
                )}{" "}
                {r.name}
              </strong>
              <span>
                {request ? (
                  change ? (
                    <span aria-label="Current and proposed recipe costs">
                      {summary(change.before)} → {summary(change.after)}
                    </span>
                  ) : preview?.key === request && preview.failed ? (
                    "—"
                  ) : (
                    <RecipeSkeleton variant="line" />
                  )
                ) : (
                  costs && summary(costs.get(r.id))
                )}
              </span>
            </div>
            <div className={styles.kv}>
              <small>
                {r.portion}
                {proposed != null &&
                !excluded.includes(r.key) &&
                flag.kind === "portion"
                  ? " · " + Number(proposed.toFixed(5)) + " " + unit
                  : ""}
              </small>
              <button
                type="button"
                aria-expanded={open}
                className={styles.link}
                onClick={() =>
                  setExpanded((old) =>
                    open ? old.filter((k) => k !== r.key) : [...old, r.key],
                  )
                }
              >
                {open ? "Hide ingredients" : "Ingredients"}
              </button>
            </div>
            {open && (
              <RecipeDetail
                id={r.id}
                date={date}
                targetId={r.targetId}
                locationId={locationId}
              />
            )}
          </div>
        );
      })}
    </>
  );
}
