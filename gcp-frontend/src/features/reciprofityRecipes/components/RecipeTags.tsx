import React, { useEffect, useState } from "react";

import type { ReciprofityRecipeTag } from "../api/types";
import styles from "./ReciprofityRecipeViewer.module.css";

export const RECIPE_TAG_META: Record<
  ReciprofityRecipeTag,
  { label: string; shortLabel: string; className: string }
> = {
  current: {
    label: "Current",
    shortLabel: "Current",
    className: styles.tagCurrent,
  },
  archive_historic: {
    label: "Archive / Historic",
    shortLabel: "Historic",
    className: styles.tagHistoric,
  },
  lto_summer: {
    label: "LTO Summer",
    shortLabel: "Summer LTO",
    className: styles.tagSummer,
  },
  lto_fall: {
    label: "LTO Fall",
    shortLabel: "Fall LTO",
    className: styles.tagFall,
  },
  lto_spring: {
    label: "LTO Spring",
    shortLabel: "Spring LTO",
    className: styles.tagSpring,
  },
  lto_winter: {
    label: "LTO Winter",
    shortLabel: "Winter LTO",
    className: styles.tagWinter,
  },
};

const LIFECYCLE_TAGS: ReciprofityRecipeTag[] = ["current", "archive_historic"];
const LTO_TAGS: ReciprofityRecipeTag[] = [
  "lto_summer",
  "lto_fall",
  "lto_spring",
  "lto_winter",
];

export function RecipeTagPills({
  tags,
  compact = false,
}: {
  tags: ReciprofityRecipeTag[] | undefined;
  compact?: boolean;
}) {
  const safeTags = tags ?? [];
  if (safeTags.length === 0) {
    return <span className={styles.untagged}>Untagged</span>;
  }

  return (
    <span className={styles.tagPills}>
      {safeTags.map((tag) => {
        const meta = RECIPE_TAG_META[tag];
        if (!meta) return null;
        return (
          <span className={`${styles.tagPill} ${meta.className}`} key={tag}>
            {compact ? meta.shortLabel : meta.label}
          </span>
        );
      })}
    </span>
  );
}

function toggleTag(
  selected: ReciprofityRecipeTag[],
  tag: ReciprofityRecipeTag,
): ReciprofityRecipeTag[] {
  if (selected.includes(tag)) {
    return selected.filter((candidate) => candidate !== tag);
  }
  if (LIFECYCLE_TAGS.includes(tag)) {
    return [
      ...selected.filter((candidate) => !LIFECYCLE_TAGS.includes(candidate)),
      tag,
    ];
  }
  return [...selected, tag];
}

function TagChoice({
  tag,
  selected,
  onToggle,
}: {
  tag: ReciprofityRecipeTag;
  selected: boolean;
  onToggle: (tag: ReciprofityRecipeTag) => void;
}) {
  const meta = RECIPE_TAG_META[tag];
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={`${styles.tagChoice} ${selected ? styles.tagChoiceSelected : ""}`}
      onClick={() => onToggle(tag)}
    >
      <span className={`${styles.tagDot} ${meta.className}`} />
      {meta.label}
      {selected ? <i className="ri-check-line" aria-hidden="true" /> : null}
    </button>
  );
}

export function RecipeTagEditor({
  tags,
  onSave,
  onClose,
}: {
  tags: ReciprofityRecipeTag[];
  onSave: (tags: ReciprofityRecipeTag[]) => Promise<void>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<ReciprofityRecipeTag[]>(tags);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelected(tags);
  }, [tags]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(selected);
      onClose();
    } catch {
      setError("Tags could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={styles.tagEditor} aria-labelledby="tag-editor-title">
      <div className={styles.tagEditorHeading}>
        <div>
          <h2 id="tag-editor-title">Recipe tags</h2>
          <p>Choose one lifecycle tag and any relevant LTO seasons.</p>
        </div>
        <button
          type="button"
          className={styles.iconButton}
          onClick={onClose}
          aria-label="Close tag editor"
          disabled={saving}
        >
          <i className="ri-close-line" aria-hidden="true" />
        </button>
      </div>

      <div className={styles.tagEditorGroup}>
        <span>Lifecycle</span>
        <div className={styles.tagChoices}>
          {LIFECYCLE_TAGS.map((tag) => (
            <TagChoice
              tag={tag}
              selected={selected.includes(tag)}
              onToggle={(nextTag) =>
                setSelected((current) => toggleTag(current, nextTag))
              }
              key={tag}
            />
          ))}
        </div>
      </div>

      <div className={styles.tagEditorGroup}>
        <span>LTO season</span>
        <div className={styles.tagChoices}>
          {LTO_TAGS.map((tag) => (
            <TagChoice
              tag={tag}
              selected={selected.includes(tag)}
              onToggle={(nextTag) =>
                setSelected((current) => toggleTag(current, nextTag))
              }
              key={tag}
            />
          ))}
        </div>
      </div>

      {error ? (
        <p className={styles.tagEditorError} role="alert">
          {error}
        </p>
      ) : null}

      <div className={styles.tagEditorActions}>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={onClose}
          disabled={saving}
        >
          Cancel
        </button>
        <button
          type="button"
          className={styles.primaryButton}
          onClick={() => void save()}
          disabled={saving}
        >
          {saving ? "Saving…" : "Save tags"}
        </button>
      </div>
    </section>
  );
}
