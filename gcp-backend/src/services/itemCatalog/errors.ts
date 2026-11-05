export class ItemCatalogUnavailableError extends Error {
  readonly code = "catalog_unavailable";

  constructor() {
    super(
      "Item search is not ready yet. Please try again after the catalog has been loaded.",
    );
    this.name = "ItemCatalogUnavailableError";
  }
}
