import Link from "next/link";
import React, { useEffect, useMemo, useState } from "react";
import { CatalogProductLink } from "./CatalogDrawers";

import RecipeSkeleton from "./RecipeSkeleton";
import { ApiError } from "@/src/lib/api/client";

import {
  listCatalogProductMatches,
  saveCatalogProductMatchReview,
} from "./api";
import { recipeCatalogTarget } from "./brandViewerState";
import { costingNote } from "./catalogDisplay";
import {
  filterProductMatchIngredients,
  productMatchDecisionLabel,
  productMatchReviewKey as reviewKey,
  productMatchReviewSummary,
  productMatchTime,
  rebaseProductMatchReviewDrafts,
  safeProductMatchSourceUrl,
  sourceReferenceLabel,
  type ProductMatchReviewFilter,
  type ProductMatchReviewDraft as Draft,
} from "./productMatchReviewDisplay";
import styles from "./ProductMatchReview.module.css";
import type {
  CatalogProductMatch,
  CatalogProductMatchIngredient,
  CatalogProductMatchListResponse,
  CatalogProductMatchReview,
  CatalogProductMatchReviewDecision,
} from "./types";

const decisions: CatalogProductMatchReviewDecision[] = [
  "good",
  "bad",
  "unsure",
];

function savedDraft(review: CatalogProductMatchReview): Draft {
  return {
    decision: review.decision,
    notes: review.notes,
    expectedVersion: review.version,
  };
}

function draftChanged(draft: Draft, review: CatalogProductMatchReview) {
  return (
    draft.decision !== review.decision ||
    draft.notes !== review.notes ||
    draft.expectedVersion !== review.version
  );
}

function decisionClass(decision: CatalogProductMatchReviewDecision | null) {
  return decision === "good"
    ? styles.badgeGood
    : decision === "bad"
      ? styles.badgeBad
      : decision === "unsure"
        ? styles.badgeUnsure
        : "";
}

function PurchaseEvidence({ product }: { product: CatalogProductMatch }) {
  const purchase = product.purchaseEvidence;
  const examples = purchase?.examples || [];
  if (!product.sourceRefs.length && !purchase) return null;
  return (
    <details className={styles.evidence}>
      <summary>View source evidence</summary>
      {purchase?.description && !examples.length && (
        <p className={styles.muted}>
          Purchase description: {purchase.description}
        </p>
      )}
      {examples.length > 0 && (
        <div className={styles.tableScroll}>
          <table className={styles.evidenceTable}>
            <caption className={styles.factLabel}>
              Example purchase rows
            </caption>
            <thead>
              <tr>
                <th>Date / store</th>
                <th>Purchased product</th>
                <th>Pack</th>
                <th>Manufacturer / brand</th>
              </tr>
            </thead>
            <tbody>
              {examples.map((example, index) => (
                <tr key={`${example.sourceFile}:${example.sourceRow}:${index}`}>
                  <td>
                    {example.date || "Date unavailable"}
                    {example.store && <small>{example.store}</small>}
                  </td>
                  <td>
                    {example.description || "—"}
                    <small>
                      {sourceReferenceLabel({
                        fileName: example.sourceFile,
                        ...(example.sourceRow
                          ? { row: example.sourceRow }
                          : {}),
                      })}
                    </small>
                  </td>
                  <td>{example.pack || "—"}</td>
                  <td>
                    {example.manufacturer || "—"}
                    {example.brand && <small>{example.brand}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {product.sourceRefs.length > 0 && (
        <details className={styles.allSources}>
          <summary>All source references ({product.sourceRefs.length})</summary>
          <ul className={styles.sourceList}>
            {product.sourceRefs.map((source, index) => {
              const href = safeProductMatchSourceUrl(source.url);
              return (
                <li key={`${source.fileName}:${source.row || ""}:${index}`}>
                  {href ? (
                    <a
                      className={styles.link}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {sourceReferenceLabel(source)}
                    </a>
                  ) : (
                    sourceReferenceLabel(source)
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </details>
  );
}

function ProductReviewCard({
  ingredient,
  product,
  draft,
  canReview,
  saving,
  error,
  onDraft,
  onReset,
  onSave,
}: {
  ingredient: CatalogProductMatchIngredient;
  product: CatalogProductMatch;
  draft: Draft;
  canReview: boolean;
  saving: boolean;
  error?: string;
  onDraft: (draft: Draft) => void;
  onReset: () => void;
  onSave: () => void;
}) {
  const dirty = draftChanged(draft, product.review);
  const purchase = product.purchaseEvidence;
  const notesId = `match-notes-${ingredient.ingredientId}-${product.productId}`;
  const isEquivalent = product.matchKind === "ingredient_equivalent";
  const savedDecision = product.review.decision;
  return (
    <article
      className={styles.product}
      aria-label={`${product.supplier} ${product.sku}`}
    >
      <header className={styles.productHeader}>
        <div>
          <div className={styles.supplier}>
            {product.supplier} · SKU {product.sku}
          </div>
          <h3>{product.name}</h3>
        </div>
        <span className={`${styles.badge} ${decisionClass(savedDecision)}`}>
          {savedDecision === "bad"
            ? "Wrong match · excluded"
            : productMatchDecisionLabel(savedDecision)}
        </span>
      </header>

      <div className={styles.productBody}>
        {purchase?.description && (
          <div className={styles.purchaseDescription}>
            <span className={styles.factLabel}>
              Description on purchase rows
            </span>
            {purchase.description}
          </div>
        )}
        <div className={styles.facts}>
          <div>
            <span className={styles.factLabel}>Purchase pack</span>
            <span className={styles.factValue}>
              {purchase?.pack || product.pack || "Not recorded"}
            </span>
          </div>
          {purchase?.pack && product.pack && purchase.pack !== product.pack && (
            <div>
              <span className={styles.factLabel}>Catalog pack</span>
              <span className={styles.factValue}>{product.pack}</span>
            </div>
          )}
          {purchase?.manufacturer && (
            <div>
              <span className={styles.factLabel}>Manufacturer</span>
              <span className={styles.factValue}>{purchase.manufacturer}</span>
            </div>
          )}
          {purchase?.brand && (
            <div>
              <span className={styles.factLabel}>Brand</span>
              <span className={styles.factValue}>{purchase.brand}</span>
            </div>
          )}
          <div>
            <span className={styles.factLabel}>Match basis</span>
            <span
              className={`${styles.factValue} ${isEquivalent ? styles.equivalent : ""}`}
            >
              {isEquivalent
                ? "Assumed equivalent"
                : product.mappingStatus === "source_match"
                  ? "Catalog name match"
                  : "Previously accepted match"}
            </span>
          </div>
        </div>
        <p className={styles.reason}>
          <span className={styles.factLabel}>Why it was linked</span>
          {costingNote(product.matchReason) ||
            "Linked in the existing product catalog."}
        </p>
        <PurchaseEvidence product={product} />
        <div style={{ marginTop: 14 }}>
          <CatalogProductLink
            className={styles.link}
            productId={product.productId}
          >
            Open product and price history
          </CatalogProductLink>
        </div>
      </div>

      <div className={styles.reviewForm}>
        <fieldset disabled={!canReview || saving}>
          <legend>Your review</legend>
          <div className={styles.decisionButtons}>
            {decisions.map((decision) => (
              <button
                type="button"
                key={decision}
                aria-pressed={draft.decision === decision}
                className={`${styles.decisionButton} ${
                  decision === "good"
                    ? styles.decisionGood
                    : decision === "bad"
                      ? styles.decisionBad
                      : styles.decisionUnsure
                }`}
                onClick={() => onDraft({ ...draft, decision })}
              >
                {productMatchDecisionLabel(decision)}
              </button>
            ))}
          </div>
          <label className={styles.notesLabel} htmlFor={notesId}>
            Notes (optional)
          </label>
          <textarea
            id={notesId}
            className={styles.notes}
            value={draft.notes}
            placeholder="What should we know about this match?"
            maxLength={4000}
            onChange={(event) =>
              onDraft({ ...draft, notes: event.target.value })
            }
          />
        </fieldset>
        {dirty && product.review.version > 0 && (
          <div className={styles.savedReview}>
            <span className={styles.factLabel}>Latest saved review</span>
            <strong>
              {productMatchDecisionLabel(product.review.decision)}
            </strong>
            {product.review.notes && <p>{product.review.notes}</p>}
          </div>
        )}
        {canReview && (
          <div className={styles.saveRow}>
            <button
              type="button"
              className={styles.saveButton}
              disabled={saving || !dirty || !draft.decision}
              onClick={onSave}
            >
              {saving ? "Saving…" : "Save review"}
            </button>
            {dirty && !saving && (
              <>
                <span className={styles.saveState}>Unsaved changes</span>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={onReset}
                >
                  Reset to saved review
                </button>
              </>
            )}
          </div>
        )}
        {error && (
          <p className={styles.error} role="alert" style={{ marginTop: 14 }}>
            {error}
          </p>
        )}
        {product.review.reviewedAt && (
          <p className={styles.reviewedBy}>
            Saved {productMatchTime(product.review.reviewedAt)}
            {product.review.reviewedBy
              ? ` by ${product.review.reviewedBy}`
              : ""}
          </p>
        )}
        {product.history.length > 0 && (
          <details className={styles.history}>
            <summary>Review history ({product.history.length})</summary>
            <ol>
              {[...product.history]
                .sort((a, b) => b.version - a.version)
                .map((entry) => (
                  <li key={entry.version}>
                    <strong>{productMatchDecisionLabel(entry.decision)}</strong>
                    <p className={styles.reviewedBy}>
                      {productMatchTime(entry.reviewedAt)}
                      {entry.reviewedBy ? ` · ${entry.reviewedBy}` : ""}
                    </p>
                    {entry.notes && <p>{entry.notes}</p>}
                  </li>
                ))}
            </ol>
          </details>
        )}
      </div>
    </article>
  );
}

export function ProductMatchReview({ onChanged }: { onChanged?: () => void }) {
  const [data, setData] = useState<CatalogProductMatchListResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ProductMatchReviewFilter>("unreviewed");
  const [equivalentsOnly, setEquivalentsOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    void listCatalogProductMatches()
      .then((response) => {
        if (!active) return;
        setData(response);
        if (reload > 0) {
          setDrafts((current) =>
            rebaseProductMatchReviewDrafts(current, response.ingredients),
          );
          setErrors({});
          setNotice("Refreshed. Unsaved choices and notes have been kept.");
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        setLoadError(
          error instanceof ApiError && error.status === 403
            ? "You do not have access to product matches for this brand."
            : "Product matches could not be loaded. Please try again.",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);

  const ingredients = data?.ingredients || [];
  const summary = useMemo(
    () => productMatchReviewSummary(ingredients),
    [ingredients],
  );
  const visible = useMemo(
    () =>
      filterProductMatchIngredients(
        ingredients,
        query,
        filter,
        equivalentsOnly,
        drafts,
      ),
    [ingredients, query, filter, equivalentsOnly, drafts],
  );
  const selectedIndex = Math.max(
    0,
    visible.findIndex((ingredient) => ingredient.ingredientId === selectedId),
  );
  const selected = visible[selectedIndex];
  const savingAny = Object.values(saving).some(Boolean);

  useEffect(() => {
    if (selected && selected.ingredientId !== selectedId)
      setSelectedId(selected.ingredientId);
  }, [selected, selectedId]);

  const save = async (
    ingredient: CatalogProductMatchIngredient,
    product: CatalogProductMatch,
    draft: Draft,
  ) => {
    if (!data?.canReview || !draft.decision) return;
    const key = reviewKey(ingredient.ingredientId, product.productId);
    setSaving((current) => ({ ...current, [key]: true }));
    setErrors((current) => ({ ...current, [key]: "" }));
    setNotice("");
    try {
      const saved = await saveCatalogProductMatchReview(
        ingredient.ingredientId,
        product.productId,
        {
          decision: draft.decision,
          notes: draft.notes,
          expectedVersion: draft.expectedVersion,
        },
      );
      setData((current) =>
        current
          ? {
              ...current,
              ingredients: current.ingredients.map((entry) =>
                entry.ingredientId === saved.ingredientId
                  ? {
                      ...entry,
                      products: entry.products.map((item) =>
                        item.productId === saved.productId
                          ? {
                              ...item,
                              review: saved.review,
                              history: saved.history,
                            }
                          : item,
                      ),
                    }
                  : entry,
              ),
            }
          : current,
      );
      setDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      setNotice(
        `${product.supplier} SKU ${product.sku}: ${productMatchDecisionLabel(saved.review.decision).toLowerCase()} saved.${
          saved.review.decision === "bad"
            ? " This product is excluded from ingredient costs."
            : ""
        }`,
      );
      onChanged?.();
    } catch (error: unknown) {
      setErrors((current) => ({
        ...current,
        [key]:
          error instanceof ApiError && error.status === 409
            ? "This match was changed in another tab. Refresh to see the latest review. Your unsaved notes have been kept."
            : error instanceof ApiError && error.status === 403
              ? "You have view-only access. This review was not saved."
              : "The review was not saved. Your notes have been kept; please try again.",
      }));
    } finally {
      setSaving((current) => ({ ...current, [key]: false }));
    }
  };

  return (
    <main className={styles.page} aria-busy={loading}>
      <header className={styles.header}>
        <div>
          <h1>Product matches</h1>
          <p>Check the purchased products linked to each recipe ingredient.</p>
        </div>
        <button
          type="button"
          className={styles.secondaryButton}
          disabled={loading || savingAny}
          onClick={() => setReload((value) => value + 1)}
        >
          Refresh
        </button>
      </header>

      {data && (
        <>
          <div className={styles.summary} aria-label="Review progress">
            <span>
              <strong>{summary.links}</strong> products
            </span>
            <span>
              <strong>{summary.ingredients}</strong> ingredients
            </span>
            <span>
              <strong>{summary.good}</strong> good
            </span>
            <span>
              <strong>{summary.bad}</strong> wrong
            </span>
            <span>
              <strong>{summary.unsure}</strong> unsure
            </span>
            <span>
              <strong>{summary.unreviewed}</strong> not reviewed
            </span>
          </div>
          <p className={styles.muted} style={{ marginBottom: 18 }}>
            Assumed equivalents appear first. Saving a wrong match excludes that
            product from recipe costs. Unsure matches are included in costing.
          </p>
          {!data.canReview && (
            <p className={styles.notice}>You have view-only access.</p>
          )}
          <div className={styles.controls}>
            <label className={styles.search}>
              <i className="ri-search-line" aria-hidden="true" />
              <input
                aria-label="Search product matches"
                placeholder="Search ingredient, supplier or SKU"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <select
              aria-label="Filter by review"
              value={filter}
              onChange={(event) =>
                setFilter(event.target.value as ProductMatchReviewFilter)
              }
            >
              <option value="unreviewed">
                Not reviewed ({summary.unreviewed})
              </option>
              <option value="all">All products ({summary.links})</option>
              <option value="good">Good matches ({summary.good})</option>
              <option value="bad">Wrong matches ({summary.bad})</option>
              <option value="unsure">Unsure ({summary.unsure})</option>
            </select>
            <label className={styles.equivalentFilter}>
              <input
                type="checkbox"
                checked={equivalentsOnly}
                onChange={(event) => setEquivalentsOnly(event.target.checked)}
              />
              Assumed equivalents only ({summary.equivalent})
            </label>
          </div>
        </>
      )}

      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {loadError && (
        <p className={styles.error} role="alert">
          {loadError}
        </p>
      )}
      {loading && !data && (
        <RecipeSkeleton variant="list" label="Loading product matches" />
      )}

      {data && !loading && !selected && (
        <p className={styles.empty}>
          No products match this search and review filter.
        </p>
      )}

      {selected && (
        <>
          <nav
            className={styles.navigation}
            aria-label="Ingredient review navigation"
          >
            <button
              type="button"
              disabled={selectedIndex === 0}
              onClick={() =>
                setSelectedId(visible[selectedIndex - 1].ingredientId)
              }
            >
              ← Previous
            </button>
            <select
              aria-label="Choose ingredient to review"
              value={selected.ingredientId}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {visible.map((ingredient) => (
                <option
                  key={ingredient.ingredientId}
                  value={ingredient.ingredientId}
                >
                  {ingredient.name} ({ingredient.products.length})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={selectedIndex >= visible.length - 1}
              onClick={() =>
                setSelectedId(visible[selectedIndex + 1].ingredientId)
              }
            >
              Next →
            </button>
            <span>
              Ingredient {selectedIndex + 1} of {visible.length}
            </span>
          </nav>

          <section
            className={styles.group}
            aria-label={`${selected.name} product matches`}
          >
            <aside className={styles.ingredient}>
              <span className={styles.eyebrow}>Recipe ingredient</span>
              <h2>{selected.name}</h2>
              <p className={styles.muted}>Ingredient #{selected.sourceId}</p>
              <dl>
                <div>
                  <dt>Recipe unit</dt>
                  <dd>{selected.baseUnit || "Not recorded"}</dd>
                </div>
                <div>
                  <dt>Used in</dt>
                  <dd>At least {selected.recipeCount} recipes</dd>
                </div>
                <div>
                  <dt>Products shown</dt>
                  <dd>{selected.products.length}</dd>
                </div>
              </dl>
              <Link
                className={styles.link}
                href={recipeCatalogTarget({
                  ingredientId: selected.ingredientId,
                })}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open ingredient and recipes ↗
              </Link>
            </aside>
            <div className={styles.products}>
              {selected.products.map((product) => {
                const key = reviewKey(selected.ingredientId, product.productId);
                return (
                  <ProductReviewCard
                    key={key}
                    ingredient={selected}
                    product={product}
                    draft={drafts[key] || savedDraft(product.review)}
                    canReview={Boolean(data?.canReview) && !loading}
                    saving={Boolean(saving[key])}
                    error={errors[key]}
                    onDraft={(draft) => {
                      setDrafts((current) => ({ ...current, [key]: draft }));
                      setErrors((current) => ({ ...current, [key]: "" }));
                    }}
                    onReset={() => {
                      setDrafts((current) => {
                        const next = { ...current };
                        delete next[key];
                        return next;
                      });
                      setErrors((current) => ({ ...current, [key]: "" }));
                    }}
                    onSave={() =>
                      void save(
                        selected,
                        product,
                        drafts[key] || savedDraft(product.review),
                      )
                    }
                  />
                );
              })}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
