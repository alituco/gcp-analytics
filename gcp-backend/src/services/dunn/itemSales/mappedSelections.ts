import { getXformityRule, type XformityRegistry } from "./xformityRegistry";
import type { ItemSelection } from "./types";

// A component shares receipt-level void allocation. Alternative labels of a
// single Plum product stay together, while defaults and shots have their own
// quantity rules. All components roll back up into the requested product.
export type MappedComponent = {
  index: number;
  component: number;
  itemId: string;
  names: (string | null)[];
  parentIds: string[];
  implicit: boolean;
  weight: number;
  shot: boolean;
};

export function mappedComponents(
  items: readonly ItemSelection[],
  rules?: XformityRegistry,
): MappedComponent[] {
  const components: MappedComponent[] = [];
  for (const [index, item] of items.entries()) {
    const rule = item.itemId.startsWith("xf:")
      ? getXformityRule(item.itemId, rules)
      : undefined;
    const add = (
      itemId: string,
      names: (string | null)[],
      implicit = false,
      weight = 1,
      shot = false,
    ) =>
      components.push({
        index,
        parentIds: rule?.parentIds ?? [],
        component: components.length,
        itemId,
        names,
        implicit,
        weight,
        shot,
      });
    if (!item.itemId.startsWith("xf:")) {
      if (item.buttonNames.length) add(item.itemId, item.buttonNames);
      if (item.itemId === "4128" && item.buttonNames.includes("Croissant"))
        add("4128", [null], true);
      continue;
    }
    if (!item.buttonNames.length || !rule || rule.mode === "withheld") continue;
    if (rule.mode === "portion") {
      for (const button of rule.portionButtons)
        add(button.id, [button.name], false, button.weight, button.shot);
    } else if (rule.mode === "default") {
      for (const [id, name] of rule.pairs) add(id, [name]);
    } else {
      const aliases = new Map<string, string[]>();
      for (const [id, name] of rule.pairs) {
        if (id === rule.allId) continue;
        const names = aliases.get(id) ?? [];
        if (!names.includes(name)) names.push(name);
        aliases.set(id, names);
      }
      if (rule.allId) add(rule.allId, [null]);
      for (const [id, names] of aliases) add(id, names);
    }
    for (const id of new Set(rule.defaults)) add(id, [null], true);
  }
  return components;
}
