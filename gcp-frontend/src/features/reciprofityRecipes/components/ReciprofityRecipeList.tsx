import Link from "next/link";
import React, { useMemo } from "react";

import type {
  ReciprofityRecipeSummary,
  ReciprofityRecipeTag,
} from "../api/types";
import { RecipeAllergenPills } from "./RecipeAllergens";
import { RecipeTagPills, RECIPE_TAG_META } from "./RecipeTags";
import styles from "./ReciprofityRecipeViewer.module.css";

export type RecipeSortKey = "name" | "tags" | "type" | "category" | "recipeId";
export type RecipeSortDirection = "asc" | "desc";
export type RecipeTagFilter = "all" | "untagged" | ReciprofityRecipeTag;

const TAG_FILTERS: RecipeTagFilter[] = [
  "all",
  "current",
  "archive_historic",
  "lto_summer",
  "lto_fall",
  "lto_spring",
  "lto_winter",
  "untagged",
];

function normalize(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLocaleLowerCase();
}

function compareText(left: unknown, right: unknown): number {
  return String(left ?? "").localeCompare(String(right ?? ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function sortValue(
  recipe: ReciprofityRecipeSummary,
  key: RecipeSortKey,
): string | number {
  if (key === "name") return recipe.name;
  if (key === "tags") return (recipe.tags ?? []).join("|");
  if (key === "type") return recipe.recipeType ?? "";
  if (key === "category") return recipe.category ?? "";
  return recipe.recipeId;
}

function tagFilterLabel(filter: RecipeTagFilter): string {
  if (filter === "all") return "All";
  if (filter === "untagged") return "Untagged";
  return RECIPE_TAG_META[filter].label;
}

function SortableHeading({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
}: {
  label: string;
  sortKey: RecipeSortKey;
  activeKey: RecipeSortKey;
  direction: RecipeSortDirection;
  onSort: (key: RecipeSortKey) => void;
}) {
  const active = activeKey === sortKey;
  return (
    <th
      scope="col"
      aria-sort={
        active ? (direction === "asc" ? "ascending" : "descending") : "none"
      }
    >
      <button type="button" onClick={() => onSort(sortKey)}>
        {label}
        <i
          className={
            active
              ? direction === "asc"
                ? "ri-arrow-up-s-line"
                : "ri-arrow-down-s-line"
              : "ri-expand-up-down-line"
          }
          aria-hidden="true"
        />
      </button>
    </th>
  );
}

export function ReciprofityRecipeList({
  recipes,
  total,
  query,
  category,
  tag,
  recipeType,
  sortKey,
  sortDirection,
  onQueryChange,
  onCategoryChange,
  onTagChange,
  onRecipeTypeChange,
  onSortChange,
  onSelect,
}: {
  recipes: ReciprofityRecipeSummary[];
  total: number;
  query: string;
  category: string;
  tag: RecipeTagFilter;
  recipeType: string;
  sortKey: RecipeSortKey;
  sortDirection: RecipeSortDirection;
  onQueryChange: (value: string) => void;
  onCategoryChange: (value: string) => void;
  onTagChange: (value: RecipeTagFilter) => void;
  onRecipeTypeChange: (value: string) => void;
  onSortChange: (key: RecipeSortKey) => void;
  onSelect: (recipeId: string) => void;
}) {
  const categories = useMemo(
    () =>
      [
        ...new Set(recipes.map((recipe) => recipe.category).filter(Boolean)),
      ].sort(compareText) as string[],
    [recipes],
  );
  const recipeTypes = useMemo(
    () =>
      [
        ...new Set(recipes.map((recipe) => recipe.recipeType).filter(Boolean)),
      ].sort(compareText) as string[],
    [recipes],
  );

  const visibleRecipes = useMemo(() => {
    const normalizedQuery = normalize(query);
    const filtered = recipes.filter((recipe) => {
      if (
        normalizedQuery &&
        ![
          recipe.name,
          recipe.recipeId,
          recipe.pluCode,
          recipe.category,
          recipe.recipeType,
          recipe.allergensRaw,
        ].some((value) => normalize(value).includes(normalizedQuery))
      ) {
        return false;
      }
      if (category === "__uncategorized__" && recipe.category) return false;
      if (
        category !== "all" &&
        category !== "__uncategorized__" &&
        recipe.category !== category
      ) {
        return false;
      }
      const tags = recipe.tags ?? [];
      if (tag === "untagged" && tags.length > 0) return false;
      if (tag !== "all" && tag !== "untagged" && !tags.includes(tag)) {
        return false;
      }
      return recipeType === "all" || recipe.recipeType === recipeType;
    });

    const direction = sortDirection === "asc" ? 1 : -1;
    return filtered.sort((left, right) => {
      const result = compareText(
        sortValue(left, sortKey),
        sortValue(right, sortKey),
      );
      return (result || compareText(left.recipeId, right.recipeId)) * direction;
    });
  }, [category, query, recipeType, recipes, sortDirection, sortKey, tag]);

  const hasFilters =
    query.trim() !== "" ||
    category !== "all" ||
    tag !== "all" ||
    recipeType !== "all";

  return (
    <main className={styles.listView}>
      <header className={styles.pageHeader}>
        <div>
          <h1>Recipe list</h1>
          <p>
            {visibleRecipes.length.toLocaleString()} of {total.toLocaleString()}{" "}
            recipes shown
          </p>
        </div>
        <Link href="/app/analytics" className={styles.dashboardLink}>
          <i className="ri-arrow-left-line" aria-hidden="true" />
          Dashboard
        </Link>
      </header>

      <section className={styles.filters} aria-label="Recipe filters">
        <label className={styles.search}>
          <span className={styles.srOnly}>Search recipes</span>
          <i className="ri-search-line" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search by name, recipe ID, or PLU…"
            autoComplete="off"
          />
          {query ? (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              aria-label="Clear search"
            >
              <i className="ri-close-line" aria-hidden="true" />
            </button>
          ) : null}
        </label>

        <div className={styles.filterRow}>
          <label htmlFor="recipe-category">Category</label>
          <select
            id="recipe-category"
            value={category}
            onChange={(event) => onCategoryChange(event.target.value)}
          >
            <option value="all">All categories</option>
            {categories.map((option) => (
              <option value={option} key={option}>
                {option}
              </option>
            ))}
            <option value="__uncategorized__">Uncategorized</option>
          </select>
        </div>

        <div className={styles.filterRow}>
          <span>Tag</span>
          <div className={styles.filterPills}>
            {TAG_FILTERS.map((option) => (
              <button
                type="button"
                aria-pressed={tag === option}
                className={tag === option ? styles.filterPillActive : ""}
                onClick={() => onTagChange(option)}
                key={option}
              >
                {tagFilterLabel(option)}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.filterRow}>
          <span>Type</span>
          <div className={styles.filterPills}>
            <button
              type="button"
              aria-pressed={recipeType === "all"}
              className={recipeType === "all" ? styles.filterPillActive : ""}
              onClick={() => onRecipeTypeChange("all")}
            >
              All
            </button>
            {recipeTypes.map((option) => (
              <button
                type="button"
                aria-pressed={recipeType === option}
                className={recipeType === option ? styles.filterPillActive : ""}
                onClick={() => onRecipeTypeChange(option)}
                key={option}
              >
                {option.replace(/ Recipe$/i, "")}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className={styles.recipeTableCard} aria-label="Recipes">
        {visibleRecipes.length === 0 ? (
          <div className={styles.emptyState}>
            <i className="ri-search-line" aria-hidden="true" />
            <strong>No recipes found</strong>
            <span>
              {hasFilters
                ? "Try changing or clearing a filter."
                : "No recipes are available."}
            </span>
          </div>
        ) : (
          <div className={styles.recipeTableScroll}>
            <table className={styles.recipeTable}>
              <thead>
                <tr>
                  <SortableHeading
                    label="Name"
                    sortKey="name"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSortChange}
                  />
                  <SortableHeading
                    label="Tags"
                    sortKey="tags"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSortChange}
                  />
                  <SortableHeading
                    label="Type"
                    sortKey="type"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSortChange}
                  />
                  <SortableHeading
                    label="Category"
                    sortKey="category"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSortChange}
                  />
                  <th scope="col">Allergens</th>
                  <SortableHeading
                    label="Recipe ID"
                    sortKey="recipeId"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSortChange}
                  />
                </tr>
              </thead>
              <tbody>
                {visibleRecipes.map((recipe) => (
                  <tr key={recipe.recipeId}>
                    <td data-label="Name">
                      <button
                        type="button"
                        className={styles.recipeNameButton}
                        onClick={() => onSelect(recipe.recipeId)}
                      >
                        {recipe.name}
                        <i
                          className="ri-arrow-right-s-line"
                          aria-hidden="true"
                        />
                      </button>
                    </td>
                    <td data-label="Tags">
                      <RecipeTagPills tags={recipe.tags} compact />
                    </td>
                    <td data-label="Type">
                      {recipe.recipeType?.replace(/ Recipe$/i, "") || "—"}
                    </td>
                    <td data-label="Category">{recipe.category || "—"}</td>
                    <td data-label="Allergens">
                      <RecipeAllergenPills value={recipe.allergensRaw} />
                    </td>
                    <td data-label="Recipe ID" className={styles.idCell}>
                      #{recipe.recipeId}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
