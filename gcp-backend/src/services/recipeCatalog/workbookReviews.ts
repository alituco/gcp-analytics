/** A scoped review measures specific workbook entries. The last answer applies
 * throughout those entries' life. Older unscoped records retain their dates. */
export function workbookReviewsForDate<
  T extends {
    effectiveDate: string;
    recordedAt?: number;
    reviewedMembers?: object | null;
  },
>(reviews: readonly T[], date: string): T[] {
  return reviews
    .filter((r) => r.reviewedMembers != null || r.effectiveDate <= date)
    .sort((a, b) => {
      const scoped = Number(!!b.reviewedMembers) - Number(!!a.reviewedMembers);
      if (scoped) return scoped;
      if (a.reviewedMembers && a.recordedAt != null && b.recordedAt != null) {
        return b.recordedAt - a.recordedAt;
      }
      return b.effectiveDate.localeCompare(a.effectiveDate);
    });
}
