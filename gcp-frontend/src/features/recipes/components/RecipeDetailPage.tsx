import React, { Fragment } from "react";

import styles from "../../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";

export type RecipeDetailComponent = {
  id: string;
  kind: "ingredient" | "recipe";
  name: string;
  reference?: string;
  quantity: React.ReactNode;
  quantityNote?: React.ReactNode;
  onOpen?: () => void;
  products: React.ReactNode;
  cost?: React.ReactNode;
};

export type RecipeInfoRow = {
  label: string;
  value: React.ReactNode;
  available: boolean;
};

export function RecipeInfoCard({
  title,
  rows,
}: {
  title: string;
  rows: RecipeInfoRow[];
}) {
  const visibleRows = rows.filter((row) => row.available);
  if (visibleRows.length === 0) return null;

  return (
    <section className={styles.infoCard}>
      <h2>{title}</h2>
      <dl>
        {visibleRows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export type RecipeDetailPageProps = {
  recipeId: string;
  name: string;
  meta: Array<string | null | undefined>;
  tags?: React.ReactNode;
  action?: React.ReactNode;
  onBack: () => void;
  afterHeader?: React.ReactNode;
  components: RecipeDetailComponent[];
  componentHint?: string;
  pricing?: React.ReactNode;
  details?: React.ReactNode;
  footer?: React.ReactNode;
  costColumn?: {
    label: string;
    totalLabel?: string;
    total?: React.ReactNode;
  };
};

export function EntityDetailHeader({
  eyebrow,
  name,
  meta,
  tags,
  action,
}: {
  eyebrow: string;
  name: string;
  meta: Array<string | null | undefined>;
  tags?: React.ReactNode;
  action?: React.ReactNode;
}) {
  const visibleMeta = meta.filter((item): item is string => Boolean(item));
  return (
    <header className={styles.entityHeader}>
      <div className={styles.entityHeading}>
        <p>{eyebrow}</p>
        <div className={styles.entityTitleRow}>
          <h1>{name}</h1>
          {tags}
        </div>
        {visibleMeta.length > 0 ? (
          <div className={styles.entityMeta}>
            {visibleMeta.map((item, index) => (
              <Fragment key={`${item}-${index}`}>
                {index > 0 ? <span aria-hidden="true">·</span> : null}
                <span>{item}</span>
              </Fragment>
            ))}
          </div>
        ) : null}
      </div>
      {action}
    </header>
  );
}

/** Shared recipe presentation; source adapters supply data and supported actions. */
export function RecipeDetailPage({
  recipeId,
  name,
  meta,
  tags,
  action,
  onBack,
  afterHeader,
  components,
  componentHint = "Click an ingredient, sub-recipe, or product for details.",
  pricing,
  details,
  footer,
  costColumn,
}: RecipeDetailPageProps) {
  return (
    <main className={styles.detailView}>
      <button type="button" className={styles.backButton} onClick={onBack}>
        <i className="ri-arrow-left-line" aria-hidden="true" />
        Recipe list
      </button>
      <EntityDetailHeader
        eyebrow={`Recipe #${recipeId}`}
        name={name}
        meta={meta}
        tags={tags}
        action={action}
      />

      {afterHeader}

      <div className={styles.detailGrid}>
        <section className={styles.dataCard} aria-labelledby="components-title">
          <div className={styles.cardHeading}>
            <div>
              <h2 id="components-title">Ingredients</h2>
              <p>{componentHint}</p>
            </div>
            <span>
              {components.length.toLocaleString()} direct component
              {components.length === 1 ? "" : "s"}
            </span>
          </div>
          {components.length === 0 ? (
            <div className={styles.compactEmpty}>No components recorded.</div>
          ) : (
            <div className={styles.tableScroll}>
              <table className={styles.componentTable}>
                <thead>
                  <tr>
                    <th scope="col">Component</th>
                    <th scope="col">Quantity</th>
                    <th scope="col">Purchasing products</th>
                    {costColumn ? (
                      <th scope="col" className={styles.numericCell}>
                        {costColumn.label}
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {components.map((component) => {
                    const content = (
                      <>
                        {component.kind === "recipe" ? (
                          <span className={styles.subRecipeBadge}>
                            <i className="ri-stack-line" aria-hidden="true" />
                            Sub-recipe
                          </span>
                        ) : null}
                        <strong>{component.name}</strong>
                        {component.reference ? (
                          <small>{component.reference}</small>
                        ) : null}
                      </>
                    );
                    return (
                      <tr key={component.id}>
                        <td data-label="Component">
                          {component.onOpen ? (
                            <button
                              type="button"
                              className={styles.componentLink}
                              onClick={component.onOpen}
                            >
                              {content}
                            </button>
                          ) : (
                            <span className={styles.componentLink}>
                              {content}
                            </span>
                          )}
                        </td>
                        <td data-label="Quantity">
                          <strong>{component.quantity}</strong>
                          {component.quantityNote ? (
                            <small>{component.quantityNote}</small>
                          ) : null}
                        </td>
                        <td data-label="Purchasing products">
                          {component.products}
                        </td>
                        {costColumn ? (
                          <td
                            data-label={costColumn.label}
                            className={styles.numericCell}
                          >
                            {component.cost ?? "—"}
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
                {costColumn?.totalLabel ? (
                  <tfoot>
                    <tr>
                      <th colSpan={3} scope="row">
                        {costColumn.totalLabel}
                      </th>
                      <td className={styles.numericCell}>{costColumn.total}</td>
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          )}
        </section>
        <aside className={styles.infoColumn}>
          {pricing}
          {details}
        </aside>
      </div>
      {footer}
    </main>
  );
}
