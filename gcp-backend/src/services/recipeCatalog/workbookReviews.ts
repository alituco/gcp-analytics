/** Prefer reviews in effect on the requested date. Before the first review,
 * a measurement can describe only the exact workbook lines that Ops reviewed. */
export function workbookReviewsForDate<
  T extends {
    effectiveDate: string;
    reviewedMembers?: object | null;
  },
>(reviews: readonly T[], date: string): T[] {
  return reviews
    .filter((r) => r.effectiveDate <= date || r.reviewedMembers != null)
    .sort((a, b) => {
      const futureA = a.effectiveDate > date;
      const futureB = b.effectiveDate > date;
      if (futureA !== futureB) return futureA ? 1 : -1;
      const byDate = a.effectiveDate.localeCompare(b.effectiveDate);
      return (
        (futureA ? byDate : -byDate) ||
        Number(!!b.reviewedMembers) - Number(!!a.reviewedMembers)
      );
    });
}
