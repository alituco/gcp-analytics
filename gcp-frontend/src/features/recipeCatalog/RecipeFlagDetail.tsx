import Link from "next/link";
import React, { useEffect, useState } from "react";
import { CatalogProductLink } from "./CatalogDrawers";
import { WorkbookUnitReview } from "./WorkbookUnitReview";
import {
  ingredientMeasurementPrompt,
  getWorkbookRecipe,
  portionGroupScope,
} from "./recipeFlagsApi";
import { portionEstimate, portionReviewQuestion } from "./recipeFlagSubjects";
import { recipeCatalogTarget } from "./brandViewerState";
import { RecipeFlagReview, PortionWorkbookAmount } from "./RecipeFlagReview";
import type { FlagUnit } from "./recipeFlagsApi";
import type {
  FlagSource,
  FlagWorkbookLine,
  WorkbookRecipe,
  WorkbookRecipeRow,
  RecipeFlag,
} from "./recipeFlagsApi";
import RecipeSkeleton from "./RecipeSkeleton";
import styles from "./RecipeFlags.module.css";

export const FlagLinkContext = React.createContext<Record<string, string>>({});

type RowEntity = { id: string | null; kind: FlagSource["kind"] };

type EvidenceRow = { line: FlagWorkbookLine | null; child: RowEntity };

function groupWorkbookRows(inputs: WorkbookRecipeRow[]): EvidenceRow[][] {
  const groups = new Map<string, EvidenceRow[]>();
  inputs.forEach((line, index) => {
    const key = line.cells?.length
      ? JSON.stringify([
          line.file,
          line.sheet,
          line.cells.map(({ column }) => column),
        ])
      : `missing:${index}`;
    const row = { line, child: line };
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  });
  return [...groups.values()];
}

export function WorkbookTable({
  rows,
  prepInput = false,
  label,
  parent,
  openLinksInNewTab = false,
}: {
  rows: EvidenceRow[];
  prepInput?: boolean;
  label?: string;
  parent: RowEntity;
  openLinksInNewTab?: boolean;
}) {
  const context = React.useContext(FlagLinkContext);
  const cells = rows[0].line?.cells;
  const grouped = rows.length > 1;
  const tableName =
    label ??
    (prepInput
      ? grouped
        ? "Original prep rows"
        : "Original prep row"
      : "Original workbook row");
  return (
    <div className={styles.workbookRow}>
      {cells?.length ? (
        <div
          className={styles.tableScroll}
          role="region"
          aria-label={tableName + " columns"}
          tabIndex={0}
        >
          <table className={styles.workbookTable} aria-label={tableName}>
            <thead>
              <tr>
                {grouped && (
                  <th
                    className={styles.sheetRow}
                    scope="col"
                    aria-label="Workbook row number"
                  >
                    Row
                  </th>
                )}
                {cells.map(({ column }) => (
                  <th scope="col" key={column}>
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ line, child }, index) => (
                <tr key={`${line?.row}:${index}`}>
                  {grouped && (
                    <th className={styles.sheetRow} scope="row">
                      {line?.row || "—"}
                    </th>
                  )}
                  {line?.cells?.map(({ column, value, displayValue }) => {
                    const entity =
                      column === "Master Item Name"
                        ? parent
                        : column === "Child Item Name"
                          ? child
                          : null;
                    return (
                      <td
                        key={column}
                        aria-label={
                          value === "" ? "Blank workbook cell" : undefined
                        }
                        title={
                          displayValue != null &&
                          value != null &&
                          displayValue !== value
                            ? value
                            : undefined
                        }
                      >
                        {value === null ? (
                          <span className={styles.unavailable}>
                            Unavailable
                          </span>
                        ) : entity?.id && value ? (
                          <Link
                            className={styles.cellLink}
                            target={openLinksInNewTab ? "_blank" : undefined}
                            rel={
                              openLinksInNewTab
                                ? "noopener noreferrer"
                                : undefined
                            }
                            aria-label={
                              openLinksInNewTab
                                ? value + " (opens in a new tab)"
                                : undefined
                            }
                            href={recipeCatalogTarget(
                              entity.kind === "ingredient"
                                ? { ...context, ingredientId: entity.id }
                                : { ...context, recipeId: entity.id },
                            )}
                            shallow
                          >
                            {value}
                          </Link>
                        ) : (
                          (displayValue ?? value)
                        )}
                        {column === "Child Item Name" &&
                          value &&
                          child.kind === "prep" && (
                            <span className={styles.subRecipeLabel}>
                              Sub-recipe
                            </span>
                          )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={styles.noRow}>Original workbook row unavailable.</p>
      )}
    </div>
  );
}

function WorkbookIngredients({
  rows,
  name,
  preps,
  ancestry,
  targetId,
}: {
  rows: WorkbookRecipeRow[];
  name: string;
  preps: WorkbookRecipe["preps"];
  ancestry: string[];
  targetId: string;
}) {
  const context = React.useContext(FlagLinkContext);
  const [openRow, setOpenRow] = useState<number | null>(null);
  return (
    <table
      className={styles.ingredientTable}
      aria-label={`Workbook ingredients for ${name}`}
    >
      <thead>
        <tr>
          <th scope="col">Ingredient</th>
          <th scope="col">Quantity</th>
          <th scope="col">Unit</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => {
          const cell = (column: string) =>
            row.cells?.find((value) => value.column === column);
          const item = cell("Child Item Name")?.value;
          const quantity = cell("Quantity");
          const unit = cell("Recipe Unit");
          const prep =
            row.id && !ancestry.includes(row.id)
              ? preps.find((entry) => entry.id === row.id)
              : undefined;
          const reviewed = row.id === targetId;
          return (
            <React.Fragment key={`${row.row}:${index}`}>
              <tr className={reviewed ? styles.reviewedIngredient : undefined}>
                <th scope="row">
                  {prep ? (
                    <button
                      className={styles.prepIngredientsToggle}
                      type="button"
                      aria-expanded={openRow === index}
                      aria-label={`Ingredients for ${item ?? prep.name}`}
                      onClick={() =>
                        setOpenRow(openRow === index ? null : index)
                      }
                    >
                      <span aria-hidden="true">
                        {openRow === index ? "▾ " : "▸ "}
                      </span>
                      {item ?? prep.name}
                    </button>
                  ) : (
                    (item ?? "—")
                  )}
                  {row.kind === "prep" && (
                    <span className={styles.subRecipeLabel}>Sub-recipe</span>
                  )}
                  {reviewed && (
                    <span className="visually-hidden"> (under review)</span>
                  )}
                </th>
                <td>
                  {quantity?.displayValue ??
                    quantity?.value ??
                    row.quantity ??
                    "—"}
                </td>
                <td>{unit?.displayValue ?? unit?.value ?? row.unit ?? "—"}</td>
              </tr>
              {prep && openRow === index && (
                <tr>
                  <td colSpan={3}>
                    <WorkbookIngredients
                      rows={prep.rows}
                      name={prep.name}
                      preps={preps}
                      ancestry={[...ancestry, prep.id]}
                      targetId={targetId}
                    />
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

export function FullWorkbookRecipe({
  id,
  name,
  kind,
  ingredientsFor,
  openLinksInNewTab,
}: {
  id: string;
  name: string;
  kind: FlagSource["kind"];
  ingredientsFor?: string;
  openLinksInNewTab?: boolean;
}) {
  const [recipe, setRecipe] = useState<WorkbookRecipe | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setRecipe(null);
    setError("");
    getWorkbookRecipe(id, request.signal)
      .then((result) => {
        if (!request.signal.aborted) setRecipe(result);
      })
      .catch((cause: unknown) => {
        if (!request.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : "Couldn’t load the workbook recipe.",
          );
      });
    return () => request.abort();
  }, [id, attempt]);
  if (error)
    return (
      <div role="alert">
        <p>{error}</p>
        <button
          type="button"
          className={styles.workbookButton}
          onClick={() => {
            setError("");
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!recipe)
    return (
      <RecipeSkeleton variant="rows" rows={3} label="Loading workbook recipe" />
    );
  if (!recipe.rows.length)
    return (
      <p className={styles.noRow}>
        No original workbook rows are available for this recipe.
      </p>
    );
  if (ingredientsFor !== undefined)
    return (
      <WorkbookIngredients
        rows={recipe.rows}
        name={name}
        preps={recipe.preps}
        ancestry={[id]}
        targetId={ingredientsFor}
      />
    );
  return (
    <>
      {groupWorkbookRows(recipe.rows).map((rows, index) => (
        <WorkbookTable
          key={index}
          rows={rows}
          parent={{ id, kind }}
          label={name}
          openLinksInNewTab={openLinksInNewTab}
        />
      ))}
      {recipe.preps.map((prep) => (
        <section key={prep.id} className={styles.fullPrep}>
          <h3>
            {prep.name}
            <span className={styles.subRecipeLabel}>Sub-recipe</span>
          </h3>
          {groupWorkbookRows(prep.rows).map((rows, index) => (
            <WorkbookTable
              key={index}
              rows={rows}
              parent={{ id: prep.id, kind: "prep" }}
              label={prep.name}
              openLinksInNewTab={openLinksInNewTab}
            />
          ))}
        </section>
      ))}
    </>
  );
}

function GroupWorkbookRows({
  group,
  measurement,
  editDate,
}: {
  group: NonNullable<RecipeFlag["portionGroup"]>;
  measurement?: { quantity: number; unit: FlagUnit };
  editDate?: string;
}) {
  const context = React.useContext(FlagLinkContext);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const rows = (
    <ul className={styles.groupRecipes}>
      {group.members.map((member) => {
        const expanded = member.flagId === openRow;
        const total =
          measurement && member.sourceQuantity * measurement.quantity;
        return (
          <li key={member.flagId}>
            <div className={styles.groupRecipeRow}>
              <button
                type="button"
                className={styles.groupRecipeLink}
                aria-label={`View full workbook recipe for ${member.recipeName}`}
                aria-expanded={expanded}
                onClick={() => setOpenRow(expanded ? null : member.flagId)}
              >
                {member.recipeName}
              </button>
              <span>
                {member.workbookAmount}
                {member.viaPrep && (
                  <small className={styles.prepWorkbookAmount}>
                    {member.viaPrep.workbookAmount} in {member.viaPrep.name}
                  </small>
                )}
                {total !== undefined &&
                  Number.isFinite(total) &&
                  measurement && (
                    <>
                      {" "}
                      ={" "}
                      {total.toLocaleString("en-US", {
                        maximumSignificantDigits: 12,
                      })}{" "}
                      {measurement.unit}
                    </>
                  )}
              </span>
            </div>
            {expanded && (
              <>
                <FullWorkbookRecipe
                  key={member.recipeId}
                  id={member.recipeId}
                  name={member.recipeName}
                  kind="recipe"
                />
                {editDate && (
                  <Link
                    href={recipeCatalogTarget({
                      ...context,
                      recipeId: member.recipeId,
                      editRecipe: "edit",
                      effectiveDate: editDate,
                    })}
                  >
                    Edit this recipe
                  </Link>
                )}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
  const title = `Workbook quantities · ${portionGroupScope(group)}`;
  return (
    <details className={styles.detailCard}>
      <summary className={styles.relatedHeading}>{title}</summary>
      {rows}
    </details>
  );
}

export function RecipeFlagDetail({
  flag,
  prompt = ingredientMeasurementPrompt(flag),
  yieldLink,
  date,
  canReview,
  onSaved,
  onRefresh,
}: {
  flag: RecipeFlag;
  prompt?: ReturnType<typeof ingredientMeasurementPrompt>;
  yieldLink?: React.ReactNode;
  date: string;
  canReview: boolean;
  onSaved: () => void;
  onRefresh: () => void;
}) {
  const context = React.useContext(FlagLinkContext);
  const [openRecipe, setOpenRecipe] = useState<string | null>(null);
  const workbookId = flag.recipeSource.workbookId;
  const workbookName = flag.recipeSource.workbookName ?? flag.recipeName;
  const showFullRecipe = !!workbookId && openRecipe === workbookId;
  const isYield = flag.kind === "prep_yield";
  const isProduct = flag.kind === "product_measurement";
  const hasPrepRows = flag.prepInputs.some((row) => row.cells?.length);
  const hasWorkbookRows = isYield
    ? hasPrepRows
    : !!flag.workbookLine?.cells?.length;
  const parent = {
    id: flag.recipeSource.workbookId ?? flag.recipeSource.id,
    kind: flag.recipeSource.kind,
  };
  const target = {
    id: flag.targetSource.workbookId ?? flag.targetSource.id,
    kind: flag.targetSource.kind,
  };
  const group = flag.portionGroup;
  if (group?.mode === "workbook_unit") {
    return (
      <WorkbookUnitReview
        key={flag.id + date + flag.expectedRevision}
        {...{ flag, date, canReview, onSaved, onRefresh }}
      >
        {(measurement) => (
          <GroupWorkbookRows
            group={group}
            editDate={canReview ? date : undefined}
            measurement={measurement}
          />
        )}
      </WorkbookUnitReview>
    );
  }
  const batchGroup = group?.sourceUnit === "Batch" ? group : undefined;
  const reviewForm = canReview ? (
    <RecipeFlagReview
      key={flag.id + date + flag.expectedRevision}
      flag={flag}
      prompt={prompt}
      date={date}
      onRefresh={onRefresh}
      onSaved={onSaved}
      groupRows={
        group &&
        ((measurement) => (
          <GroupWorkbookRows
            key={flag.id}
            group={group}
            measurement={measurement}
          />
        ))
      }
    />
  ) : null;
  if (flag.purchasePortion || batchGroup) {
    return (
      <div className={styles.detail}>
        {reviewForm ?? (
          <section className={styles.detailCard}>
            <h2>{prompt?.question ?? portionReviewQuestion(flag)}</h2>
            <PortionWorkbookAmount flag={flag} />
            {!batchGroup && portionEstimate(flag) && (
              <p className={styles.context}>Current estimate {flag.estimate}</p>
            )}
            {group && <GroupWorkbookRows key={flag.id} group={group} />}
          </section>
        )}
        {yieldLink}
        {batchGroup
          ? hasPrepRows && (
              <details key={flag.id} className={styles.detailCard}>
                <summary className={styles.relatedHeading}>
                  {flag.targetName} · Prep recipe rows ({flag.prepInputs.length}
                  )
                </summary>
                {groupWorkbookRows(flag.prepInputs).map((rows, index) => (
                  <WorkbookTable
                    key={index}
                    rows={rows}
                    prepInput
                    parent={target}
                  />
                ))}
              </details>
            )
          : !group &&
            workbookId && (
              <details
                key={workbookId}
                className={styles.detailCard}
                onToggle={(event) =>
                  setOpenRecipe(event.currentTarget.open ? workbookId : null)
                }
              >
                <summary className={styles.relatedHeading}>
                  View full workbook recipe
                </summary>
                {showFullRecipe && (
                  <FullWorkbookRecipe
                    key={workbookId}
                    id={workbookId}
                    name={workbookName}
                    kind={parent.kind}
                  />
                )}
              </details>
            )}
      </div>
    );
  }
  return (
    <div className={styles.detail}>
      {reviewForm ?? (
        <section className={styles.detailCard}>
          <h2>{portionReviewQuestion(flag)}</h2>
          {portionEstimate(flag) && (
            <p className={styles.context}>Current estimate {flag.estimate}</p>
          )}
        </section>
      )}
      {yieldLink}
      <details className={styles.detailCard}>
        <summary className={styles.relatedHeading}>
          {showFullRecipe
            ? workbookName + " · Workbook recipe"
            : isYield
              ? "Original prep recipe rows"
              : "Original workbook row"}
        </summary>
        <div className={styles.evidenceHeader}>
          {workbookId && (
            <button
              type="button"
              className={styles.workbookButton}
              aria-expanded={showFullRecipe}
              aria-controls="flag-workbook-rows"
              onClick={() => setOpenRecipe(showFullRecipe ? null : workbookId)}
            >
              {showFullRecipe
                ? "Back to flagged row"
                : "View full workbook recipe"}
            </button>
          )}
        </div>
        <div id="flag-workbook-rows">
          {(showFullRecipe || hasWorkbookRows || hasPrepRows) && (
            <p className={styles.scrollHint}>
              Scroll across to see all columns.
            </p>
          )}
          {showFullRecipe ? (
            <FullWorkbookRecipe
              key={workbookId}
              id={workbookId}
              name={workbookName}
              kind={parent.kind}
            />
          ) : (
            <>
              {!isYield && (
                <WorkbookTable
                  rows={[{ line: flag.workbookLine, child: target }]}
                  parent={parent}
                />
              )}
              {flag.prepInputs.length > 0 && (
                <details className={styles.prepDisclosure} open={isYield}>
                  <summary>Prep recipe rows ({flag.prepInputs.length})</summary>
                  {groupWorkbookRows(flag.prepInputs).map((rows, index) => (
                    <WorkbookTable
                      key={index}
                      rows={rows}
                      prepInput
                      parent={target}
                    />
                  ))}
                </details>
              )}
              {isYield && flag.prepInputs.length === 0 && (
                <p className={styles.noRow}>Original prep rows unavailable.</p>
              )}
            </>
          )}
        </div>
        {(!hasWorkbookRows || parent.id !== flag.recipeId) && (
          <Link
            className={styles.recipeLink}
            href={recipeCatalogTarget({ ...context, recipeId: flag.recipeId })}
            shallow
          >
            Open current recipe · {flag.recipeName}
          </Link>
        )}
        {isProduct && flag.productId && (
          <CatalogProductLink
            className={styles.recipeLink}
            productId={flag.productId}
          >
            Supplier product · {flag.productName || "View product"}
          </CatalogProductLink>
        )}
      </details>
      {flag.relatedRecipes.length > 0 && (
        <details className={styles.detailCard}>
          <summary className={styles.relatedHeading}>
            Recipes using this {isProduct ? "product" : "prep"} (
            {flag.relatedRecipes.length})
          </summary>
          <ul className={styles.relatedLinks}>
            {flag.relatedRecipes.map((r) => (
              <li key={r.id}>
                <Link
                  className={styles.recipeLink}
                  href={recipeCatalogTarget({ ...context, recipeId: r.id })}
                  shallow
                >
                  {r.name}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
