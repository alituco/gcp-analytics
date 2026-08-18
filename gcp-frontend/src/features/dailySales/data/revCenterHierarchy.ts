import { REV_CENTER_COLORS } from "../revCenters";

/**
 * Two-level hierarchy for the sales channel donut chart.
 *
 * Level 0 — root view: On-Premise, Off-Premise, Catering, No Data
 * Level 1 — drill-down: individual rev center group IDs within each parent
 *
 * revCenterIds are the *grouped* IDs (after the 7→2 merge in revCenters.ts)
 * that arrive in SalesChannelDatum[].
 */

export interface HierarchyNode {
  id: string;
  label: string;
  color: string;
  /** Present on root nodes — rev center group IDs that roll up into this node */
  childIds?: string[];
  /** Present on leaf nodes — the parent root id */
  parentId?: string;
}

export const ROOT_NODES: HierarchyNode[] = [
  {
    id: "on-premise",
    label: "On-Premise",
    color: "#10b981",
    childIds: ["1"],
  },
  {
    id: "off-premise",
    label: "Off-Premise",
    color: "#3b82f6",
    childIds: [
      "2",
      "5",
      "8",
      "777780",
      "777782",
      "777784",
      "777788",
      "777789",
      "777791",
      "777794",
    ],
  },
  {
    id: "catering",
    label: "Catering",
    color: "#1e40af",
    childIds: ["3", "7777851", "7777852"],
  },
  {
    id: "no-data",
    label: "No Data",
    color: "#6b7280",
    childIds: ["no-data"],
  },
];

/** Map from rev center group ID → parent root node id */
export const CHILD_TO_PARENT: Record<string, string> = {};
ROOT_NODES.forEach((node) => {
  node.childIds?.forEach((cid) => {
    CHILD_TO_PARENT[cid] = node.id;
  });
});

/** Map from rev center group ID → display label */
const REV_CENTER_LABELS: Record<string, string> = {
  "1": "Dine-In",
  "2": "TOGO",
  "3": "Catering",
  "5": "Phone To Go",
  "8": "Fundraising",
  "777780": "OLO Delivery",
  "777782": "OLO Dispatch",
  "777784": "OLO Pickup",
  "7777851": "eZCater Delivery",
  "7777852": "eZCater Pickup",
  "777788": "UberEats",
  "777789": "DoorDash",
  "777791": "Grubhub",
  "777794": "PostMates",
  "no-data": "No Data",
};

export function getRevCenterLabel(id: string): string {
  return REV_CENTER_LABELS[id] ?? `Rev Center ${id}`;
}

/** Get the display label for a leaf rev center id */
export function getLabelForRevCenter(revCenterId: string): string {
  return REV_CENTER_LABELS[revCenterId] ?? revCenterId;
}

/** Get the root node that contains this rev center group id, or null if not in hierarchy */
export function getRootNodeForRevCenter(
  revCenterId: string,
): HierarchyNode | null {
  const parentId = CHILD_TO_PARENT[revCenterId];
  return ROOT_NODES.find((n) => n.id === parentId) ?? null;
}

/** Get child rev center ids for a root node id */
export function getChildIds(rootId: string): string[] {
  return ROOT_NODES.find((n) => n.id === rootId)?.childIds ?? [];
}

/** Color for a leaf rev center (falls back to parent color, then grey) */
export function getLeafColor(revCenterId: string): string {
  return (
    REV_CENTER_COLORS[revCenterId] ??
    ROOT_NODES.find((n) => n.childIds?.includes(revCenterId))?.color ??
    "#6b7280"
  );
}
