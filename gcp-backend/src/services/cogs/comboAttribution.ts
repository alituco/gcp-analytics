export type WeightedComboChildInput = {
  lineId: string;
  qtySold: number;
  isMapped: boolean;
  standalonePriceCents: number | null;
};

export type PartialMappedWeightedComboAllocation = {
  childAllocations: Map<string, number>;
  coveredParentCents: number;
  parentRemainderCents: number;
};

function normalizedQty(qtySold: number): number {
  return Math.max(1, Math.trunc(qtySold));
}

function isEligibleMappedChild(child: WeightedComboChildInput): boolean {
  if (!child.isMapped) return false;
  if (
    child.standalonePriceCents === null ||
    !Number.isFinite(child.standalonePriceCents)
  ) {
    return false;
  }
  return Math.trunc(child.standalonePriceCents) > 0;
}

export function allocateLargestRemainder(input: {
  totalCents: number;
  weightedValues: Array<{ lineId: string; weightedValue: number }>;
}): Map<string, number> | null {
  const totalCents = Math.trunc(input.totalCents);
  if (!Number.isFinite(totalCents) || totalCents <= 0) return null;
  if (input.weightedValues.length === 0) return null;

  let totalWeight = 0;
  for (const entry of input.weightedValues) {
    if (!Number.isFinite(entry.weightedValue) || entry.weightedValue <= 0) {
      return null;
    }
    totalWeight += entry.weightedValue;
  }
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) return null;

  const rows = input.weightedValues.map((entry, index) => {
    const exact = (totalCents * entry.weightedValue) / totalWeight;
    const floored = Math.floor(exact);
    return {
      lineId: entry.lineId,
      index,
      allocated: floored,
      remainder: exact - floored,
    };
  });

  let allocatedSum = rows.reduce((sum, row) => sum + row.allocated, 0);
  let remaining = totalCents - allocatedSum;

  if (remaining > 0) {
    rows
      .slice()
      .sort((a, b) => {
        if (b.remainder !== a.remainder) return b.remainder - a.remainder;
        if (a.lineId !== b.lineId) return a.lineId.localeCompare(b.lineId);
        return a.index - b.index;
      })
      .slice(0, remaining)
      .forEach((winner) => {
        const target = rows.find((row) => row.lineId === winner.lineId);
        if (target) target.allocated += 1;
      });
    allocatedSum = rows.reduce((sum, row) => sum + row.allocated, 0);
    remaining = totalCents - allocatedSum;
  }

  if (remaining !== 0) return null;

  return new Map(rows.map((row) => [row.lineId, row.allocated]));
}

export function allocateMappedWeightedCombo(input: {
  parentAmountCents: number;
  children: WeightedComboChildInput[];
}): Map<string, number> | null {
  const parentAmountCents = Math.trunc(input.parentAmountCents);
  if (!Number.isFinite(parentAmountCents) || parentAmountCents <= 0)
    return null;
  if (input.children.length === 0) return null;

  for (const child of input.children) {
    if (!isEligibleMappedChild(child)) return null;
  }

  const weightedValues = input.children.map((child) => ({
    lineId: child.lineId,
    weightedValue:
      normalizedQty(child.qtySold) *
      Math.trunc(child.standalonePriceCents ?? 0),
  }));

  return allocateLargestRemainder({
    totalCents: parentAmountCents,
    weightedValues,
  });
}

export function allocatePartiallyMappedWeightedCombo(input: {
  parentAmountCents: number;
  children: WeightedComboChildInput[];
}): PartialMappedWeightedComboAllocation | null {
  const parentAmountCents = Math.trunc(input.parentAmountCents);
  if (!Number.isFinite(parentAmountCents) || parentAmountCents <= 0)
    return null;
  if (input.children.length === 0) return null;

  const totalUnits = input.children.reduce(
    (sum, child) => sum + normalizedQty(child.qtySold),
    0,
  );
  if (!Number.isFinite(totalUnits) || totalUnits <= 0) return null;

  const eligibleChildren = input.children.filter(isEligibleMappedChild);
  if (eligibleChildren.length === 0) return null;

  const coveredUnits = eligibleChildren.reduce(
    (sum, child) => sum + normalizedQty(child.qtySold),
    0,
  );
  const uncoveredUnits = Math.max(0, totalUnits - coveredUnits);

  let coveredParentCents = parentAmountCents;
  if (uncoveredUnits > 0) {
    const coverageSplit = allocateLargestRemainder({
      totalCents: parentAmountCents,
      weightedValues: [
        { lineId: "covered", weightedValue: coveredUnits },
        { lineId: "uncovered", weightedValue: uncoveredUnits },
      ],
    });
    if (!coverageSplit) return null;
    coveredParentCents = coverageSplit.get("covered") ?? 0;
  }

  if (!Number.isFinite(coveredParentCents) || coveredParentCents <= 0)
    return null;

  const childAllocations = allocateLargestRemainder({
    totalCents: coveredParentCents,
    weightedValues: eligibleChildren.map((child) => ({
      lineId: child.lineId,
      weightedValue:
        normalizedQty(child.qtySold) *
        Math.trunc(child.standalonePriceCents ?? 0),
    })),
  });
  if (!childAllocations) return null;

  const parentRemainderCents = parentAmountCents - coveredParentCents;
  if (!Number.isFinite(parentRemainderCents) || parentRemainderCents < 0) {
    return null;
  }

  return {
    childAllocations,
    coveredParentCents,
    parentRemainderCents,
  };
}
