import {
  searchPublishedItemCatalog,
  type ItemCatalogBrand,
  type ItemCatalogSearchResult,
} from "../../repositories/itemCatalog.repo";
import {
  ItemSalesInputError,
  validateStores,
} from "../dunn/itemSales/validation";

export async function searchItemCatalog(
  brandKey: ItemCatalogBrand,
  input: { storeIds: number[]; search?: string; ids?: string[] },
): Promise<ItemCatalogSearchResult> {
  const storeIds = validateStores(input.storeIds);
  if (
    input.search !== undefined &&
    (typeof input.search !== "string" || input.search.length > 100)
  ) {
    throw new ItemSalesInputError("Search must be at most 100 characters.");
  }
  if (
    input.ids !== undefined &&
    (!Array.isArray(input.ids) ||
      input.ids.length > 250 ||
      input.ids.some(
        (id) =>
          typeof id !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id),
      ))
  ) {
    throw new ItemSalesInputError("Paste up to 250 valid POS item IDs.");
  }
  return searchPublishedItemCatalog({
    brandKey,
    storeIds,
    search: input.search,
    ids: input.ids,
  });
}
