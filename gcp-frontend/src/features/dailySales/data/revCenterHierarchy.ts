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

export interface RevCenterHierarchyConfig {
  rootNodes: HierarchyNode[];
  labels: Record<string, string>;
  leafColors?: Record<string, string>;
  tooltips?: Record<string, string>;
  unmatchedLabel?: string;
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

export const RUSTY_REV_CENTER_HIERARCHY: RevCenterHierarchyConfig = {
  rootNodes: ROOT_NODES,
  labels: REV_CENTER_LABELS,
  leafColors: REV_CENTER_COLORS,
};

export const DUNN_REV_CENTER_HIERARCHY: RevCenterHierarchyConfig = {
  rootNodes: [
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
        "5",
        "3",
        "qu_web_take_out",
        "7777810",
        "7777833",
        "7777832",
        "7777834",
      ],
    },
    {
      id: "catering",
      label: "Catering",
      color: "#1e40af",
      childIds: ["6"],
    },
    {
      id: "no-data",
      label: "No Data",
      color: "#6b7280",
      childIds: ["Unknown", "2", "4", "7", "11"],
    },
  ],
  labels: {
    "1": "Dine-In",
    "3": "Drive Through",
    "5": "Take Out",
    "6": "EZCater",
    "7777810": "Plum Pickup",
    "7777832": "UberEats",
    "7777833": "DoorDash",
    "7777834": "Grubhub",
    qu_web_take_out: "Web / Take Out",
    Unknown: "No Revenue Center Data",
    "2": "No Data (Rev Center 2)",
    "4": "No Data (Rev Center 4)",
    "7": "No Data (Rev Center 7)",
    "11": "No Data (Rev Center 11)",
  },
  leafColors: {
    "1": "#10b981",
    "3": "#3b82f6",
    "5": "#2563eb",
    "6": "#1e40af",
    "7777810": "#60a5fa",
    "7777832": "#f97316",
    "7777833": "#ec4899",
    "7777834": "#14b8a6",
    qu_web_take_out: "#93c5fd",
    Unknown: "#6b7280",
    "2": "#6b7280",
    "4": "#6b7280",
    "7": "#6b7280",
    "11": "#6b7280",
  },
  tooltips: {
    qu_web_take_out: "Limited data was available on QU. Can't specify more.",
  },
};

export const MOOYAH_REV_CENTER_HIERARCHY: RevCenterHierarchyConfig = {
  rootNodes: [
    {
      id: "on-premise",
      label: "On-Premise",
      color: "#10b981",
      childIds: ["Dine In", "OLO Dine In"],
    },
    {
      id: "off-premise",
      label: "Off-Premise",
      color: "#3b82f6",
      childIds: [
        "To Go",
        "OLO Doordash Pickup",
        "OLO Pickup",
        "Drive Thru",
        "OLO UberEats Pickup",
        "OLO Drive-Thru",
        "OLO Dispatch",
        "OLO Grubhub Pickup",
        "Call In",
        "OLO Curbside",
        "OLO PostMates Pickup",
      ],
    },
    {
      id: "catering",
      label: "Catering",
      color: "#1e40af",
      childIds: ["EZCater", "Catering"],
    },
  ],
  labels: {},
  leafColors: {
    "Dine In": "#10b981",
    "OLO Dine In": "#14b8a6",
    "To Go": "#ef4444",
    "OLO Doordash Pickup": "#ec4899",
    "OLO Pickup": "#3b82f6",
    "Drive Thru": "#2563eb",
    "OLO UberEats Pickup": "#f97316",
    "OLO Drive-Thru": "#60a5fa",
    "OLO Dispatch": "#0ea5e9",
    "OLO Grubhub Pickup": "#14b8a6",
    "Call In": "#f59e0b",
    "OLO Curbside": "#06b6d4",
    "OLO PostMates Pickup": "#a855f7",
    EZCater: "#1d4ed8",
    Catering: "#60a5fa",
  },
  unmatchedLabel: "Other / Unmapped",
};

export function getHierarchyLabel(
  hierarchy: RevCenterHierarchyConfig,
  revCenterId: string,
): string {
  return hierarchy.labels[revCenterId] ?? revCenterId;
}

export function getHierarchyChildIds(
  hierarchy: RevCenterHierarchyConfig,
  rootId: string,
): string[] {
  return hierarchy.rootNodes.find((node) => node.id === rootId)?.childIds ?? [];
}

export function getHierarchyLeafColor(
  hierarchy: RevCenterHierarchyConfig,
  revCenterId: string,
): string {
  return (
    hierarchy.leafColors?.[revCenterId] ??
    hierarchy.rootNodes.find((node) => node.childIds?.includes(revCenterId))
      ?.color ??
    "#6b7280"
  );
}

export function getHierarchyTooltip(
  hierarchy: RevCenterHierarchyConfig,
  revCenterId: string,
): string | undefined {
  return hierarchy.tooltips?.[revCenterId];
}

export function getRevCenterLabel(id: string): string {
  return REV_CENTER_LABELS[id] ?? `Rev Center ${id}`;
}

/** Get the display label for a leaf rev center id */
export function getLabelForRevCenter(revCenterId: string): string {
  return getHierarchyLabel(RUSTY_REV_CENTER_HIERARCHY, revCenterId);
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
  return getHierarchyChildIds(RUSTY_REV_CENTER_HIERARCHY, rootId);
}

/** Color for a leaf rev center (falls back to parent color, then grey) */
export function getLeafColor(revCenterId: string): string {
  return getHierarchyLeafColor(RUSTY_REV_CENTER_HIERARCHY, revCenterId);
}
