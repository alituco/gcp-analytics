import approved from "./approvedPurchaseConversions.v1.json";

export type PurchaseConversionContext = {
  brandKey: string;
  ingredientSourceId?: string | null;
  supplier?: string | null;
  sku?: string | null;
  purchaseGtin?: string | null;
  purchaseDescription?: string | null;
  purchaseBrand?: string | null;
  purchaseManufacturer?: string | null;
  purchaseManufacturerCode?: string | null;
  purchaseDcGtin?: string | null;
  mappingStatus?: string;
  /** The observed physical pack, never a combined product catalog label. */
  pack: string | null;
  costingPack?: string | null;
};

/** Apply reviewed item-specific conversions without changing any physical purchase. */
export function approvedPurchaseConversion(context: PurchaseConversionContext) {
  if (context.brandKey !== "mooyah" || context.costingPack || !context.pack)
    return null;
  const supplier = context.supplier?.trim().toLowerCase();
  const result = (
    costingPack: string,
    conversionReason: string,
    conversionSource: string,
    conversionApproval = "Assumption — Ops pending",
    drainedPackGallons?: number,
  ) => ({
    costingPack,
    conversionReason,
    conversionSource,
    conversionApproval,
    conversionVersion: approved.version,
    ...(drainedPackGallons && { drainedPackGallons }),
  });
  const milk = approved.chocolateMilkCaseCounts;
  if (
    context.ingredientSourceId === milk.ingredientSourceId &&
    supplier === milk.supplier.toLowerCase() &&
    ["accepted", "source_match"].includes(context.mappingStatus ?? "")
  ) {
    const product = milk.products.find((p) => p.sku === context.sku);
    const pack =
      /^\s*(\d+)(?:\.0+)?\s*[x×]\s*8(?:\.0+)?\s*(?:fl\s*)?oz\s*$/i.exec(
        context.pack,
      );
    if (product && pack && Number(pack[1]) === product.containers)
      return result(
        `${product.containers} x 1 EA`,
        `The supplier case contains ${product.containers} individual chocolate milks. One recipe each uses one container.`,
        milk.sourceRef,
        "Count from supplier pack",
      );
  }
  const recovery = approved.approvedPackRecoveries.find(
    (rule) =>
      context.ingredientSourceId === rule.ingredientSourceId &&
      supplier === rule.supplier.toLowerCase() &&
      context.sku === rule.sku &&
      context.mappingStatus === "accepted",
  );
  if (recovery) {
    const chicken =
      recovery.sku === "2390104" &&
      context.purchaseDescription?.trim().replace(/\s+/g, " ").toUpperCase() ===
        recovery.purchaseDescription &&
      /^\s*2(?:\.0+)?\s*[x×]\s*5(?:\.0+)?\s*(?:#|LB)\s*$/i.test(context.pack);
    const apple =
      recovery.sku === "5561626" &&
      context.purchaseGtin === recovery.purchaseGtin &&
      /^\s*72(?:\.0+)?\s*[x×]\s*3\.9(?:0+)?\s*OZ\s*$/i.test(context.pack);
    if (chicken || apple)
      return result(recovery.costingPack, recovery.reason, recovery.sourceRef);
  }
  const pickle = approved.pickleDrainedWeight;
  if (
    context.ingredientSourceId === pickle.ingredientSourceId &&
    /^\s*1(?:\.0+)?\s*[x×]\s*5(?:\.0+)?\s*(?:GAL|GA|GL)\s*$/i.test(context.pack)
  ) {
    const confirmed =
      supplier === pickle.confirmedSupplier.toLowerCase() &&
      context.sku === pickle.confirmedSku;
    if (
      confirmed
        ? ["accepted", "source_match"].includes(context.mappingStatus ?? "")
        : context.mappingStatus === "accepted"
    )
      return result(
        pickle.costingPack,
        confirmed ? pickle.confirmedReason : pickle.equivalentReason,
        pickle.sourceRef,
        confirmed ? "Ops confirmed for this product and pack" : undefined,
        confirmed ? undefined : Number(pickle.sourcePackGallons),
      );
  }
  // The remaining product conversions require accepted ingredient matches.
  if (context.mappingStatus !== "accepted") return null;
  const tea = approved.icedTeaBagCase;
  if (
    context.ingredientSourceId === tea.ingredientSourceId &&
    supplier === tea.supplier.toLowerCase() &&
    context.sku === tea.sku &&
    /^\s*32(?:\.0+)?\s*[x×]\s*2\.750*\s*oz\s*$/i.test(context.pack)
  )
    return result(
      tea.costingPack,
      tea.reason,
      tea.sourceRef,
      "Count from supplier pack",
    );
  const lemonade = approved.lemonadeFluidPack;
  if (
    context.ingredientSourceId === lemonade.ingredientSourceId &&
    /^\s*12(?:\.0+)?\s*[x×]\s*32(?:\.0+)?\s*OZ\s*$/i.test(context.pack) &&
    lemonade.products.some(
      (product) =>
        product.supplier.toLowerCase() === supplier &&
        product.sku === context.sku,
    )
  ) {
    if (context.purchaseGtin === lemonade.purchaseGtin)
      return result(
        lemonade.costingPack,
        lemonade.verifiedReason,
        lemonade.verifiedSource,
        "Volume from manufacturer pack",
      );
    return result(lemonade.costingPack, lemonade.reason, lemonade.sourceRef);
  }
  const vanilla = approved.vanillaDensity;
  if (
    context.ingredientSourceId === vanilla.ingredientSourceId &&
    supplier === vanilla.supplier.toLowerCase() &&
    context.sku === vanilla.sku &&
    context.purchaseGtin === vanilla.purchaseGtin &&
    /^\s*2(?:\.0+)?\s*[x×]\s*2\.5(?:0+)?\s*(?:GAL|GA|GL)\s*$/i.test(
      context.pack,
    )
  )
    return result(vanilla.costingPack, vanilla.reason, vanilla.sourceRef);
  const jalapeno = approved.jalapenoUsableWeights.find(
    (rule) =>
      context.ingredientSourceId === rule.ingredientSourceId &&
      supplier === rule.supplier.toLowerCase() &&
      context.sku === rule.sku,
  );
  if (
    jalapeno &&
    /^\s*4(?:\.0+)?\s*[x×]\s*1(?:\.0+)?\s*(?:GAL|GA|GL)\s*$/i.test(context.pack)
  )
    return result(
      jalapeno.costingPack,
      jalapeno.reason,
      jalapeno.sourceRef,
      undefined,
      1,
    );
  return null;
}

/** Preserve identity evidence separately from the provisional usable-weight conversion. */
export function approvedIdentityRecoverySources() {
  return approved.approvedIdentityRecovery.sourceRefs;
}

/** Bypass only the exact reviewed hold after positive reconciled case-price checks. */
export function approvedPackRecovery(
  context: PurchaseConversionContext & {
    status: string;
    orderUom: string;
    spend: string | null;
    cases: string | null;
    reportedCasePrice: string | null;
  },
) {
  const spend = Number(context.spend),
    cases = Number(context.cases),
    price = Number(context.reportedCasePrice);
  if (
    context.brandKey !== "mooyah" ||
    context.orderUom !== "CS" ||
    ![spend, cases, price].every(Number.isFinite) ||
    spend <= 0 ||
    cases <= 0 ||
    price <= 0 ||
    Math.abs(spend / cases - price) > 0.011
  )
    return null;
  if (
    context.status === "pack_unverified" &&
    ["1146", "1001"].includes(context.ingredientSourceId ?? "")
  )
    return approvedPurchaseConversion(context);
  const rule = approved.approvedIdentityRecovery;
  const normalized = (value: string | null | undefined) =>
    value?.trim().replace(/\s+/g, " ").toUpperCase();
  if (
    context.status !== "identity_conflict" ||
    context.ingredientSourceId !== rule.ingredientSourceId ||
    context.mappingStatus !== "accepted" ||
    normalized(context.supplier) !== rule.supplier.toUpperCase() ||
    context.sku !== rule.sku ||
    context.purchaseGtin !== rule.purchaseGtin ||
    !rule.approvedDcGtins.includes(context.purchaseDcGtin ?? "") ||
    normalized(context.purchaseDescription) !== rule.purchaseDescription ||
    normalized(context.purchaseBrand) !== rule.purchaseBrand ||
    normalized(context.purchaseManufacturer) !== rule.manufacturer ||
    context.purchaseManufacturerCode !== rule.manufacturerCode ||
    !context.pack ||
    !/^\s*4(?:\.0+)?\s*[x×]\s*1(?:\.0+)?\s*(?:GAL|GA|GL)\s*$/i.test(
      context.pack,
    )
  )
    return null;
  return approvedPurchaseConversion(context);
}

// New iTrade uploads must pass the importer's current pricing checks.
export const legacyPurchaseRecoverySourceSql =
  "(imported.parser_version NOT LIKE 'mooyah-incremental-%' OR imported.parser_version='mooyah-incremental-product-analysis-v1')";

/** Queries using this predicate supply the aliases o, product and imported. */
export function approvedPackRecoverySql() {
  return String.raw`(o.brand_key='mooyah' AND ${legacyPurchaseRecoverySourceSql} AND o.order_uom='CS' AND o.spend>0 AND o.cases>0
    AND o.reported_case_price>0 AND abs(o.spend/NULLIF(o.cases,0)-o.reported_case_price)<=0.011
    AND product.supplier='Sysco' AND product.sku=o.sku AND (
      (o.status='pack_unverified' AND (
        (o.sku='2390104' AND o.pack ~* '^\s*2(?:\.0+)?\s*[x×]\s*5(?:\.0+)?\s*(?:#|LB)\s*$'
         AND upper(regexp_replace(trim(COALESCE(o.raw_data->>'DC Product Desc','')),'\s+',' ','g'))='CHICKEN GROUND LEG MEAT FRZN'
         AND EXISTS (SELECT 1 FROM recipe_catalog.ingredient_products approved_link WHERE approved_link.brand_key=o.brand_key AND approved_link.product_id=o.product_id AND approved_link.mapping_status='accepted' AND COALESCE(approved_link.source_data->'links'->0->>'costingPack','')='' AND approved_link.source_data->'links'->0->>'ingredientSourceId'='1146'))
        OR (o.sku='5561626' AND o.pack ~* '^\s*72(?:\.0+)?\s*[x×]\s*3\.9(?:0+)?\s*OZ\s*$'
         AND COALESCE(NULLIF(o.raw_data->>'UPC',''),NULLIF(o.raw_data->>'Master UPC',''),o.raw_data->>'DC Product UPC')='10014800211372'
         AND EXISTS (SELECT 1 FROM recipe_catalog.ingredient_products approved_link WHERE approved_link.brand_key=o.brand_key AND approved_link.product_id=o.product_id AND approved_link.mapping_status='accepted' AND COALESCE(approved_link.source_data->'links'->0->>'costingPack','')='' AND approved_link.source_data->'links'->0->>'ingredientSourceId'='1001'))
      ))
      OR (o.status='identity_conflict' AND o.sku='8426330' AND o.pack ~* '^\s*4(?:\.0+)?\s*[x×]\s*1(?:\.0+)?\s*(?:GAL|GA|GL)\s*$'
        AND COALESCE(NULLIF(o.raw_data->>'UPC',''),o.raw_data->>'Master UPC')='10734730039807'
        AND o.raw_data->>'DC Product UPC'='10734730039807'
        AND upper(regexp_replace(trim(COALESCE(o.raw_data->>'DC Product Desc','')),'\s+',' ','g'))='PEPPER JALAPENO SLICES'
        AND upper(regexp_replace(trim(COALESCE(o.raw_data->>'Product Brand','')),'\s+',' ','g'))='CASA SOLANA CLASSIC (SYSCO)'
        AND upper(regexp_replace(trim(COALESCE(o.raw_data->>'DC Product MFC','')),'\s+',' ','g'))='BAY VALLEY FOODS'
        AND o.raw_data->>'DC Product MPN'='12730720211'
        AND EXISTS (SELECT 1 FROM recipe_catalog.ingredient_products approved_link WHERE approved_link.brand_key=o.brand_key AND approved_link.product_id=o.product_id AND approved_link.mapping_status='accepted' AND COALESCE(approved_link.source_data->'links'->0->>'costingPack','')='' AND approved_link.source_data->'links'->0->>'ingredientSourceId'='1089'))
    ))`;
}
