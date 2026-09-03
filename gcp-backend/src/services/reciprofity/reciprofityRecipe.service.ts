import {
  getReciprofityIngredientDetailRecord,
  getReciprofityProductDetailRecord,
  getReciprofityRecipeGraphRecords,
  listReciprofityRecipeAuditRecords,
  listReciprofityRecipeRecords,
  RECIPROFITY_RECIPE_TAG_KEYS,
  replaceReciprofityRecipeTags,
  type ReciprofityComponentRecord,
  type ReciprofityIngredientDetailRecord,
  type ReciprofityProductDetailRecord,
  type ReciprofityProductRecord,
  type ReciprofityRecipeGraphRecords,
  type ReciprofityRecipePriceHistoryRecord,
  type ReciprofityRecipeTagKey,
} from "../../repositories/reciprofity.repo";

export const RECIPROFITY_RECIPE_GRAPH_MAX_DEPTH = 20;

export type ReciprofityProduct = Omit<ReciprofityProductRecord, "ingredientId">;

export type ReciprofityIngredient = {
  ingredientId: string;
  name: string;
  products: ReciprofityProduct[];
};

type ReciprofityComponentBase = {
  lineId: string;
  position: number;
  amountRaw: string | null;
  prep: string | null;
};

export type ReciprofityIngredientComponent = ReciprofityComponentBase & {
  componentType: "ingredient";
  ingredient: ReciprofityIngredient;
};

export type ReciprofityRecipeComponent = ReciprofityComponentBase & {
  componentType: "recipe";
  recipe: ReciprofityRecipe;
};

export type ReciprofityComponent =
  | ReciprofityIngredientComponent
  | ReciprofityRecipeComponent;

export type ReciprofityRecipe = {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
  sellsForAmount: string | null;
  yieldCostAmount: string | null;
  portionCostAmount: string | null;
  marginFraction: string | null;
  pluCode: string | null;
  allergensRaw: string | null;
  description: string | null;
  tags: ReciprofityRecipeTagKey[];
  priceHistory: ReciprofityRecipePriceHistoryRecord[];
  components: ReciprofityComponent[];
};

export type ReciprofityRecipeListResponse = {
  brandKey: string;
  total: number;
  recipes: Awaited<ReturnType<typeof listReciprofityRecipeRecords>>;
};

export type ReciprofityRecipeDetailResponse = {
  brandKey: string;
  recipe: ReciprofityRecipe;
};

export type ReciprofityIngredientDetailResponse = {
  brandKey: string;
  ingredient: ReciprofityIngredientDetailRecord;
};

export type ReciprofityProductDetailResponse = {
  brandKey: string;
  product: ReciprofityProductDetailRecord;
};

export type ReciprofityRecipeTagsResponse = {
  brandKey: string;
  recipeId: string;
  tags: ReciprofityRecipeTagKey[];
};

export type ReciprofityRecipeAuditResponse = {
  brandKey: string;
  recipeId: string;
  events: NonNullable<
    Awaited<ReturnType<typeof listReciprofityRecipeAuditRecords>>
  >;
};

export class ReciprofityRecipeDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReciprofityRecipeDataError";
  }
}

export class ReciprofityRecipeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReciprofityRecipeValidationError";
  }
}

const TAG_ORDER = new Map<ReciprofityRecipeTagKey, number>(
  RECIPROFITY_RECIPE_TAG_KEYS.map((tag, index) => [tag, index]),
);

/** Validate the replace-all public payload and return its canonical ordering. */
export function parseReciprofityRecipeTags(
  value: unknown,
): ReciprofityRecipeTagKey[] {
  if (!Array.isArray(value)) {
    throw new ReciprofityRecipeValidationError("tags must be an array");
  }
  const allowed = new Set<string>(RECIPROFITY_RECIPE_TAG_KEYS);
  const tags = value.map((tag, index) => {
    if (typeof tag !== "string" || !allowed.has(tag)) {
      throw new ReciprofityRecipeValidationError(
        `tags[${index}] is not a supported recipe tag`,
      );
    }
    return tag as ReciprofityRecipeTagKey;
  });
  if (new Set(tags).size !== tags.length) {
    throw new ReciprofityRecipeValidationError(
      "tags cannot contain duplicates",
    );
  }
  if (tags.includes("current") && tags.includes("archive_historic")) {
    throw new ReciprofityRecipeValidationError(
      "current and archive_historic cannot be assigned together",
    );
  }
  return tags.sort(
    (left, right) => (TAG_ORDER.get(left) ?? 99) - (TAG_ORDER.get(right) ?? 99),
  );
}

export async function listReciprofityRecipes(
  brandKey: string,
): Promise<ReciprofityRecipeListResponse> {
  const recipes = await listReciprofityRecipeRecords(brandKey);
  return { brandKey, total: recipes.length, recipes };
}

function addUnique<T>(map: Map<string, T>, id: string, value: T, kind: string) {
  if (map.has(id)) {
    throw new ReciprofityRecipeDataError(
      `Duplicate ${kind} ${id} in recipe graph`,
    );
  }
  map.set(id, value);
}

function sortComponents(
  components: ReciprofityComponentRecord[],
): ReciprofityComponentRecord[] {
  return components.sort(
    (left, right) =>
      left.position - right.position ||
      left.lineId.localeCompare(right.lineId, "en", { numeric: true }),
  );
}

/**
 * Convert the normalized graph records into the deliberately small nested API
 * contract. Amounts remain source text: multiplying free-form units while
 * flattening nested recipes would manufacture precision the source lacks.
 */
export function buildReciprofityRecipeTree(input: {
  rootRecipeId: string;
  graph: ReciprofityRecipeGraphRecords;
  maxDepth?: number;
}): ReciprofityRecipe {
  const maxDepth = input.maxDepth ?? RECIPROFITY_RECIPE_GRAPH_MAX_DEPTH;
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) {
    throw new ReciprofityRecipeDataError("Invalid recipe graph depth limit");
  }

  const recipesById = new Map<
    string,
    ReciprofityRecipeGraphRecords["recipes"][number]
  >();
  for (const recipe of input.graph.recipes) {
    addUnique(recipesById, recipe.recipeId, recipe, "recipe");
  }

  const ingredientsById = new Map<
    string,
    ReciprofityRecipeGraphRecords["ingredients"][number]
  >();
  for (const ingredient of input.graph.ingredients) {
    addUnique(
      ingredientsById,
      ingredient.ingredientId,
      ingredient,
      "ingredient",
    );
  }

  const productsByIngredientId = new Map<string, ReciprofityProduct[]>();
  for (const product of input.graph.products) {
    const products = productsByIngredientId.get(product.ingredientId) ?? [];
    const publicProduct: ReciprofityProduct = {
      productId: product.productId,
      name: product.name,
      vendorName: product.vendorName,
      itemCode: product.itemCode,
      packDescription: product.packDescription,
      unitRaw: product.unitRaw,
      unitsPerPack: product.unitsPerPack,
      asPurchasedPriceAmount: product.asPurchasedPriceAmount,
      preferred: product.preferred,
      usedInRecipe: product.usedInRecipe,
    };
    products.push(publicProduct);
    productsByIngredientId.set(product.ingredientId, products);
  }

  const componentsByRecipeId = new Map<string, ReciprofityComponentRecord[]>();
  for (const component of input.graph.components) {
    const components = componentsByRecipeId.get(component.ownerRecipeId) ?? [];
    components.push(component);
    componentsByRecipeId.set(component.ownerRecipeId, components);
  }
  for (const components of componentsByRecipeId.values()) {
    sortComponents(components);
  }

  const buildRecipe = (
    recipeId: string,
    depth: number,
    ancestorRecipeIds: ReadonlySet<string>,
  ): ReciprofityRecipe => {
    const recipe = recipesById.get(recipeId);
    if (!recipe) {
      throw new ReciprofityRecipeDataError(
        `Recipe graph references missing recipe ${recipeId}`,
      );
    }
    if (ancestorRecipeIds.has(recipeId)) {
      throw new ReciprofityRecipeDataError(
        `Recipe graph contains a cycle at recipe ${recipeId}`,
      );
    }

    const nextAncestors = new Set(ancestorRecipeIds);
    nextAncestors.add(recipeId);
    const components = (componentsByRecipeId.get(recipeId) ?? []).map(
      (component): ReciprofityComponent => {
        const base = {
          lineId: component.lineId,
          position: component.position,
          amountRaw: component.amountRaw,
          prep: component.prep,
        };

        if (component.componentType === "ingredient") {
          const ingredient = ingredientsById.get(component.componentId);
          if (!ingredient) {
            throw new ReciprofityRecipeDataError(
              `Recipe graph references missing ingredient ${component.componentId}`,
            );
          }
          return {
            ...base,
            componentType: "ingredient",
            ingredient: {
              ...ingredient,
              products:
                productsByIngredientId.get(ingredient.ingredientId) ?? [],
            },
          };
        }

        if (depth >= maxDepth) {
          throw new ReciprofityRecipeDataError(
            `Recipe graph exceeds maximum depth ${maxDepth}`,
          );
        }
        return {
          ...base,
          componentType: "recipe",
          recipe: buildRecipe(component.componentId, depth + 1, nextAncestors),
        };
      },
    );

    return { ...recipe, components };
  };

  return buildRecipe(input.rootRecipeId, 0, new Set());
}

export async function getReciprofityRecipe(input: {
  brandKey: string;
  recipeId: string;
}): Promise<ReciprofityRecipeDetailResponse | null> {
  const graph = await getReciprofityRecipeGraphRecords({
    ...input,
    maxDepth: RECIPROFITY_RECIPE_GRAPH_MAX_DEPTH,
  });
  if (!graph) return null;

  return {
    brandKey: input.brandKey,
    recipe: buildReciprofityRecipeTree({
      rootRecipeId: input.recipeId,
      graph,
    }),
  };
}

export async function getReciprofityIngredient(input: {
  brandKey: string;
  ingredientId: string;
}): Promise<ReciprofityIngredientDetailResponse | null> {
  const ingredient = await getReciprofityIngredientDetailRecord(input);
  return ingredient ? { brandKey: input.brandKey, ingredient } : null;
}

export async function getReciprofityProduct(input: {
  brandKey: string;
  productId: string;
}): Promise<ReciprofityProductDetailResponse | null> {
  const product = await getReciprofityProductDetailRecord(input);
  return product ? { brandKey: input.brandKey, product } : null;
}

export async function putReciprofityRecipeTags(input: {
  brandKey: string;
  recipeId: string;
  tags: unknown;
  userId: number;
}): Promise<ReciprofityRecipeTagsResponse | null> {
  const tags = parseReciprofityRecipeTags(input.tags);
  const saved = await replaceReciprofityRecipeTags({
    brandKey: input.brandKey,
    recipeId: input.recipeId,
    tagKeys: tags,
    assignedByUserId: input.userId,
  });
  return saved
    ? { brandKey: input.brandKey, recipeId: input.recipeId, tags: saved }
    : null;
}

export async function getReciprofityRecipeAudit(input: {
  brandKey: string;
  recipeId: string;
  limit: number;
}): Promise<ReciprofityRecipeAuditResponse | null> {
  const events = await listReciprofityRecipeAuditRecords(input);
  return events
    ? { brandKey: input.brandKey, recipeId: input.recipeId, events }
    : null;
}
