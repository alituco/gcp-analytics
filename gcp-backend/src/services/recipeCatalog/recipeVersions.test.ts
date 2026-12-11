import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Pool } from "pg";

import {
  listPurchaseReviews,
  getInvoiceReviews,
  setInvoiceWarningIgnored,
  approvePurchaseFormat,
} from "../../repositories/itradeReviews.repo";
import { ingestPurchaseUpload } from "./imports/ingestPurchaseUpload";
import { reviewedPurchaseCtes } from "../../repositories/recipeCatalogReviewedPurchases";
import { getCatalogPurchaseHistory } from "../../repositories/recipeCatalogPurchaseHistory.repo";
import { listCatalogRecipeIndex } from "../../repositories/recipeCatalog.repo";
import {
  loadRecipePriceContext,
  previewCatalogRecipeCost,
} from "../../repositories/recipeCatalogCostHistory.repo";
import {
  listRecipeFlags,
  listFlagAnswers,
  saveRecipeServingGroup,
  saveRecipePortionGroup,
} from "../../repositories/recipeFlags.repo";
import { recipeServingGroups } from "./costing/recipeServingGroups";
import { pool } from "../../config/db";
import { assertReimportAcyclic } from "./recipeDependencyGraph";
import {
  listIngredientMeasurements,
  saveIngredientMeasurement,
} from "./ingredientMeasurements";
import {
  getRecipeEditor,
  listRecipeChoices,
  parseRecipeDate,
  parseRecipeDefinition,
  saveRecipeVersion,
  type SaveRecipeInput,
  validateRecipeInput,
  verifyRecipeLines,
} from "./recipeVersions";

test("only original, unmodified quantities can use a source-specific unit", () => {
  const imported = parseRecipeDefinition({
    name: "Burger",
    kind: "menu",
    lines: [
      {
        ingredientId: randomUUID(),
        sourceComponentId: randomUUID(),
        quantity: 1,
        unit: "pump",
      },
    ],
  });
  const line = imported.lines[0];
  const revised = (patch: Partial<typeof line>) => ({
    ...imported,
    lines: [{ ...line, ...patch }],
  });
  const verify = (definition: typeof imported) =>
    verifyRecipeLines(definition, imported, new Map(), new Map());
  assert.doesNotThrow(() => verify(imported));
  assert.doesNotThrow(() => verify(revised({ quantity: 2, unit: "oz" })));
  assert.throws(() => verify(revised({ quantity: 2 })), /positive weight/);
  assert.throws(() => verify(revised({ unit: "fl oz" })), /positive weight/);
  assert.throws(
    () => verify(revised({ quantity: 0, unit: "lb" })),
    /positive weight/,
  );
  assert.throws(
    () => verify(revised({ ingredientId: randomUUID() })),
    /replacement/,
  );
  assert.throws(() => parseRecipeDate("2026-02-29"), /effective date/);
  assert.equal(parseRecipeDate("2028-02-29"), "2028-02-29");
});

test("a measured volume can resolve a mixed-unit portion while a prep with a known weight yield uses weight", () => {
  const target = randomUUID();
  const source = parseRecipeDefinition({
    name: "Fountain drink",
    kind: "menu",
    lines: [
      {
        subRecipeId: target,
        sourceComponentId: randomUUID(),
        quantity: 1,
        unit: "cup",
      },
    ],
  });
  const measured = {
    ...source,
    lines: [{ ...source.lines[0], quantity: 12, unit: "fl oz" }],
  };
  const preps = new Map([[target, null]]);
  assert.doesNotThrow(() =>
    verifyRecipeLines(measured, source, new Map(), preps, 1),
  );
  assert.throws(
    () =>
      verifyRecipeLines(
        measured,
        source,
        new Map(),
        preps,
        1,
        new Set([target]),
      ),
    /oz or lb/,
  );
  const revised = {
    ...measured,
    lines: [{ ...measured.lines[0], quantity: 10 }],
  };
  assert.doesNotThrow(() =>
    verifyRecipeLines(revised, measured, new Map(), preps),
  );
  assert.throws(
    () => verifyRecipeLines(revised, source, new Map(), preps),
    /positive weight/,
  );
});

test("an ingredient flag priced per each accepts the measured count even when the editor defaults to weight", () => {
  const ingredientId = randomUUID();
  const source = parseRecipeDefinition({
    name: "Portion",
    kind: "menu",
    lines: [
      {
        ingredientId,
        sourceComponentId: randomUUID(),
        quantity: 8,
        unit: "oz",
      },
    ],
  });
  const measured = {
    ...source,
    lines: [{ ...source.lines[0], quantity: 1, unit: "ea" }],
  };
  const ingredients = new Map([[ingredientId, null]]);
  assert.doesNotThrow(() =>
    verifyRecipeLines(measured, source, ingredients, new Map(), 1, undefined, [
      "ea",
    ]),
  );
  assert.throws(
    () =>
      verifyRecipeLines(source, source, ingredients, new Map(), 1, undefined, [
        "ea",
      ]),
    /positive measured portion in ea/,
  );
  assert.throws(
    () => verifyRecipeLines(measured, source, ingredients, new Map()),
    /positive weight/,
  );
});

test("bun changes use positive each quantities and can retain a historical weight only once", () => {
  const bun = randomUUID();
  const countOnly = new Map([[bun, "ea" as const]]);
  const previous = parseRecipeDefinition({
    name: "Burger",
    kind: "menu",
    lines: [
      {
        ingredientId: bun,
        sourceComponentId: randomUUID(),
        quantity: 1,
        unit: "ea",
      },
      { ingredientId: bun, quantity: 2.4, unit: "oz" },
    ],
  });
  const [imported, authored] = previous.lines;
  const check = (lines: typeof previous.lines) =>
    verifyRecipeLines({ ...previous, lines }, previous, countOnly, new Map());
  assert.doesNotThrow(() => check([authored, { ...imported, quantity: 0.5 }]));
  assert.doesNotThrow(() => check([{ ...authored, unit: "ea", quantity: 2 }]));
  assert.throws(() => check([authored, { ...authored }]), /positive count/);
  assert.throws(() => check([{ ...authored, quantity: 3 }]), /positive count/);
  assert.throws(
    () => check([{ ...imported, quantity: 2, unit: "lb" }]),
    /positive count/,
  );
  for (const quantity of [null, 0, -1, Infinity])
    assert.throws(() => check([{ ...imported, quantity }]), /positive count/);
  for (const ingredientId of [randomUUID(), null])
    assert.throws(
      () =>
        check([
          {
            ...authored,
            ingredientId,
            subRecipeId: ingredientId ? null : randomUUID(),
            unit: "ea",
          },
        ]),
      /positive weight/,
    );
});

test("liquids and volume-yielding preps accept positive US fl oz and preserve a historical amount once", () => {
  const sauce = randomUUID(),
    bottle = randomUUID();
  const previous = parseRecipeDefinition({
    kind: "menu",
    name: "Burger",
    lines: [
      {
        ingredientId: sauce,
        sourceComponentId: randomUUID(),
        quantity: 1,
        unit: "oz",
      },
      { subRecipeId: bottle, quantity: 1, unit: "BOTTLE" },
    ],
  });
  const [a1, prep] = previous.lines;
  const check = (lines: typeof previous.lines) =>
    verifyRecipeLines(
      { ...previous, lines },
      previous,
      new Map([[sauce, "fl oz"]]),
      new Map([[bottle, "fl oz"]]),
    );
  assert.doesNotThrow(() => check(previous.lines));
  assert.doesNotThrow(() =>
    check([
      { ...a1, unit: "fl oz" },
      { ...prep, quantity: 0.5, unit: "fl oz" },
    ]),
  );
  assert.throws(() => check([prep, prep]), /positive volume/);
  for (const unit of ["oz", "lb", "ea", "ml", null]) {
    assert.throws(
      () => check([{ ...a1, quantity: 2, unit }]),
      /positive volume/,
    );
    assert.throws(
      () => check([{ ...prep, quantity: 2, unit }]),
      /positive volume/,
    );
  }
  for (const quantity of [null, 0, -0.5, Infinity])
    assert.throws(
      () => check([{ ...a1, quantity, unit: "fl oz" }]),
      /positive volume/,
    );
});

const missingLocalPostgres =
  process.getuid?.() === 0 ||
  ["initdb", "pg_ctl"].some(
    (binary) =>
      spawnSync(binary, ["--version"], { stdio: "ignore" }).status !== 0,
  );

test("finished volume is a distinct positive prep yield and old weight-only inputs are accepted", () => {
  const recipe = {
    name: "Sauce",
    kind: "prep",
    batchYieldOz: null,
    lines: [{ ingredientId: randomUUID(), quantity: 1, unit: "fl oz" }],
  };
  assert.equal(
    parseRecipeDefinition({ ...recipe, batchYieldFlOz: 16 }).batchYieldFlOz,
    16,
  );
  assert.equal(
    parseRecipeDefinition({ ...recipe, batchYieldOz: 16 }).batchYieldFlOz,
    undefined,
  );
  for (const invalid of [
    { batchYieldFlOz: 0 },
    { batchYieldFlOz: -1 },
    { batchYieldFlOz: Infinity },
    { batchYieldFlOz: 16, batchYieldOz: 12 },
    { batchYieldFlOz: 16, kind: "menu" },
  ])
    assert.throws(() => parseRecipeDefinition({ ...recipe, ...invalid }));
});

test(
  "version history, dependency acknowledgements, future visibility and retries persist atomically",
  {
    skip: missingLocalPostgres
      ? "Requires local PostgreSQL tools and a non-root user for initdb"
      : false,
  },
  async (t) => {
    // A private Unix socket and ephemeral cluster keep this test independent of app env settings.
    const dir = mkdtempSync(path.join(tmpdir(), "recipe-ver-"));
    // macOS can supply a long TMPDIR. The Unix socket path is limited to 107 bytes.
    const socket = mkdtempSync("/tmp/recipe-pg-");
    const data = path.join(dir, "pg");
    const port = 54678;
    const ctl = (args: string[]) =>
      execFileSync("pg_ctl", ["-D", data, ...args], { stdio: "pipe" });
    const db = new Pool({
      host: socket,
      user: "recipe_test",
      database: "postgres",
      port,
    });
    let started = false;
    try {
      execFileSync(
        "initdb",
        ["-D", data, "-A", "trust", "-U", "recipe_test", "--encoding=UTF8"],
        { stdio: "pipe" },
      );
      ctl([
        "-l",
        path.join(dir, "postgres.log"),
        "-o",
        `-k ${socket} -p ${port} -c listen_addresses=''`,
        "-w",
        "start",
      ]);
      started = true;
      t.mock.method(pool, "connect", db.connect.bind(db));
      t.mock.method(pool, "query", db.query.bind(db));
      await db.query(
        "CREATE TABLE public.brands (brand_key text PRIMARY KEY); INSERT INTO public.brands VALUES ('mooyah'); CREATE TABLE public.users (id integer PRIMARY KEY,email text); INSERT INTO users VALUES (1,'ops@example.test')",
      );
      // The roster migration reads Plum's existing sales audit and store directory.
      await db.query(`
        CREATE TABLE public.stores (brand_key text,store_key text,display_name text,comp boolean DEFAULT false);
        CREATE TABLE public.plum_ingestion_runs (
          id bigint PRIMARY KEY,brand_key text,finished_at timestamptz,rows_attempted integer,
          upserted_rows jsonb,failed_rows jsonb);
        INSERT INTO public.stores(brand_key,store_key,display_name) VALUES ('mooyah','0101','Fixture West'),('mooyah','102','Fixture East');
        INSERT INTO public.plum_ingestion_runs VALUES
          (1,'mooyah',now(),2,'[{"storeKey":"101","businessDate":"2026-01-01","source":"plum_pos"}]',
            '[{"storeKey":"102","reason":"2026-01-01:missing_row"}]'),
          (2,'mooyah',now(),2,'[{"storeKey":"101","businessDate":"2026-01-02","source":"plum_pos"}]','[]');
      `);
      for (const migration of [
        "0057_recipe_catalog.sql",
        "0059_recipe_catalog_products.sql",
        "0060_recipe_catalog_costs.sql",
        "0061_recipe_catalog_purchase_history.sql",
        "0062_recipe_catalog_product_reviews.sql",
        "0072_recipe_versions.sql",
        "0073_recipe_ingredient_measurements.sql",
        "0074_recipe_volume_yield.sql",
        "0075_recipe_portion_confirmations.sql",
        "0076_recipe_purchase_portions.sql",
        "0077_recipe_unit_conversions.sql",
        "0078_prep_batch_measurements.sql",
        "0079_prep_batch_review_members.sql",
        "0080_recipe_conversion_review_members.sql",
        "0082_recipe_purchase_uploads.sql",
        "0088_recipe_alternative_ingredient.sql",
        "0089_recipe_workbook_ounce_review.sql",
        "0090_itrade_format_reviews.sql",
        "0091_plum_recipe_store_roster.sql",
        "0092_itrade_ignored_invoice_warnings.sql",
        "0095_mooyah_plum_franchisees.sql",
        "0098_mooyah_dsr_store_inclusion.sql",
      ]) {
        await db.query(
          readFileSync(
            path.resolve(__dirname, "../../migrations", migration),
            "utf8",
          ),
        );
      }
      const roster = await db.query(
        "SELECT run_id::int,stores FROM public.plum_discovered_store_rosters WHERE brand_key='mooyah'",
      );
      assert.deepEqual(roster.rows, [
        {
          run_id: 1,
          stores: [
            { storeKey: "101", storeName: "Fixture West" },
            { storeKey: "102", storeName: "Fixture East" },
          ],
        },
      ]);
      // A completed audit refreshes the roster; an incomplete later run preserves it.
      await db.query(`INSERT INTO public.plum_ingestion_runs
        SELECT 3, brand_key,now(),rows_attempted,upserted_rows,failed_rows FROM public.plum_ingestion_runs WHERE id=1;
        UPDATE public.plum_ingestion_runs SET id=4 WHERE id=2;`);
      assert.equal(
        (
          await db.query(
            "SELECT run_id::int FROM public.plum_discovered_store_rosters WHERE brand_key='mooyah'",
          )
        ).rows[0].run_id,
        3,
      );
      await db.query(`UPDATE public.stores SET store_key='101' WHERE store_key='0101';
        INSERT INTO public.mooyah_plum_franchisees(store_key,groups,observed_at) VALUES
          ('101','[{"id":"1","name":"Test"}]',now()),('102','[{"id":"1","name":"Test"}]',now());`);
      const imp = randomUUID(),
        ingredient = randomUUID(),
        prep = randomUUID(),
        parent = randomUUID(),
        menu = randomUUID(),
        drink = randomUUID();
      await db.query(
        `INSERT INTO recipe_catalog.imports(id,brand_key,source_system,content_sha256,status,source_files,source_snapshot,counts,completed_at)
      VALUES ($1,'mooyah','mooyah_workbook',$2,'active','[]','{}','{}',now())`,
        [imp, "a".repeat(64)],
      );
      await db.query(
        `INSERT INTO recipe_catalog.ingredients(id,brand_key,name,source_import_id,source_data)
      VALUES ($1,'mooyah','ingredient',$2,'{}')`,
        [ingredient, imp],
      );
      for (const [id, name, kind, source] of [
        [prep, "base", "prep", "2030"],
        [parent, "mix", "prep", "201"],
        [menu, "burger", "menu", "312"],
        [drink, "drink", "menu", "112"],
      ]) {
        await db.query(
          `INSERT INTO recipe_catalog.recipes(id,brand_key,name,kind,source_import_id,source_data)
        VALUES ($1,'mooyah',$2,$3,$4,'{}')`,
          [id, name, kind, imp],
        );
        await db.query(
          `INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,recipe_id,external_id,last_import_id,source_data)
        VALUES ($1,'mooyah','mooyah_workbook','recipe',$2,$3,$4,'{}')`,
          [randomUUID(), id, source, imp],
        );
      }
      for (const [owner, ing, child] of [
        [prep, ingredient, null],
        [parent, null, prep],
        [menu, null, parent],
        [drink, ingredient, null],
      ]) {
        await db.query(
          `INSERT INTO recipe_catalog.recipe_components
        (id,brand_key,recipe_id,position,source_ordinal,ingredient_id,sub_recipe_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
        VALUES ($1,'mooyah',$2,1,1,$3,$4,1,'1',$6,$5,'{}')`,
          [
            randomUUID(),
            owner,
            ing,
            child,
            imp,
            owner === prep ? "fl oz" : "each",
          ],
        );
      }
      const date = "2026-11-24";
      const nextEdit = async (recipeId: string, asOf: string) => {
        const { recipes } = await listCatalogRecipeIndex(
          "mooyah",
          undefined,
          true,
          asOf,
        );
        const recipe = recipes.find((entry) => entry.recipeId === recipeId);
        assert.ok(recipe);
        return recipe.nextEffectiveDate;
      };
      await t.test(
        "a workbook volume suggestion allows an explicit weight or volume yield",
        async () => {
          const tea = randomUUID();
          await db.query(
            `INSERT INTO recipe_catalog.recipes(id,brand_key,name,kind,source_import_id,source_data)
           VALUES ($1,'mooyah','UNSWEET TEA','prep',$2,'{}')`,
            [tea, imp],
          );
          await db.query(
            `INSERT INTO recipe_catalog.recipe_components
           (id,brand_key,recipe_id,position,source_ordinal,ingredient_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
           VALUES ($1,'mooyah',$2,1,1,$3,1,'1','oz',$4,'{}')`,
            [randomUUID(), tea, ingredient, imp],
          );
          await db.query(
            `INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,recipe_id,external_id,last_import_id,source_data)
           VALUES ($1,'mooyah','mooyah_workbook','recipe',$2,'2034',$3,'{}')`,
            [randomUUID(), tea, imp],
          );
          const choice = async () =>
            (await listRecipeChoices(date)).preps.find(
              (item) => item.id === tea,
            )!;
          assert.equal((await choice()).yieldUnit, "fl oz");
          const imported = (await getRecipeEditor(tea, date))!;
          const input: SaveRecipeInput = {
            actorId: 1,
            acknowledgedImpactIds: [],
            expectedRevision: imported.revision,
            recipeId: tea,
            effectiveDate: date,
            definition: { ...imported.definition, batchYieldOz: 32 },
          };
          await validateRecipeInput(input);
          const weight = await saveRecipeVersion(input);
          assert.equal((await choice()).batchWeightOz, 32);
          assert.equal((await choice()).portionUnit, null);
          const volume = {
            ...imported.definition,
            batchYieldOz: null,
            batchYieldFlOz: 384,
          };
          await saveRecipeVersion({
            ...input,
            expectedRevision: weight.revision,
            definition: volume,
          });
          const historical = (await getRecipeEditor(tea, "2025-06-01"))!;
          assert.equal(historical.definition.batchYieldOz, null);
          assert.equal(historical.definition.batchYieldFlOz, 384);
          assert.equal((await choice()).portionUnit, "fl oz");
        },
      );
      await t.test(
        "a measured shake ingredient prices this menu serving against its dated raw purchase pack",
        async (measurementTests) => {
          const mix = randomUUID(),
            shake = randomUUID(),
            shakePrep = randomUUID();
          for (const [id, name, kind, external] of [
            [shake, "Big Moo Shake", "menu", "147"],
            [shakePrep, "Shake prep", "prep", "2040"],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.recipes(id,brand_key,kind,name,source_import_id,source_data)
            VALUES($1,'mooyah',$2,$3,$4,'{}')`,
              [id, kind, name, imp],
            );
            await db.query(
              `INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,recipe_id,external_id,last_import_id,source_data)
            VALUES($1,'mooyah','mooyah_workbook','recipe',$2,$3,$4,'{}')`,
              [randomUUID(), id, external, imp],
            );
          }
          await db.query(
            `INSERT INTO recipe_catalog.ingredients(id,brand_key,name,source_import_id,source_data)
          VALUES($1,'mooyah','Vanilla Shake Mix',$2,'{}')`,
            [mix, imp],
          );
          await db.query(
            `INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,ingredient_id,external_id,last_import_id,source_data)
          VALUES($1,'mooyah','mooyah_workbook','ingredient',$2,'1052',$3,'{}')`,
            [randomUUID(), mix, imp],
          );
          for (const [owner, ingredient, child, qty, unit] of [
            [shake, null, shakePrep, 1, "20 OZ SHAKE"],
            [shakePrep, mix, null, 10, "oz"],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.recipe_components
            (id,brand_key,recipe_id,position,source_ordinal,ingredient_id,sub_recipe_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
            VALUES($1,'mooyah',$2,1,1,$3,$4,$5,$5::numeric::text,$6,$7,'{}')`,
              [randomUUID(), owner, ingredient, child, qty, unit, imp],
            );
          }
          const product = randomUUID(),
            purchases = randomUUID();
          await db.query(
            `INSERT INTO recipe_catalog.products(id,brand_key,supplier,sku,name,pack,source_data)
          VALUES($1,'mooyah','supplier','001','Vanilla','2 x 2.5 GAL','{}')`,
            [product],
          );
          await db.query(
            `INSERT INTO recipe_catalog.ingredient_products(brand_key,ingredient_id,product_id,mapping_status,source_data)
          VALUES('mooyah',$1,$2,'accepted','{"links":[{"costingPack":"1 x 40 LB","conversionReason":"Assumption - density"}]}')`,
            [mix, product],
          );
          await db.query(
            `INSERT INTO recipe_catalog.purchase_imports(id,brand_key,source_file,source_sha256,catalog_sha256,parser_version,year,source_start,source_end,row_count,counts,status)
          VALUES($1,'mooyah','test',repeat('a',64),repeat('b',64),'test',2026,'2026-01-01','2026-11-01',1,'{}','active')`,
            [purchases],
          );
          await db.query(
            `INSERT INTO recipe_catalog.purchase_observations
          (id,brand_key,import_id,source_row,purchase_date,product_id,dc,sku,store_id,pack,pack_key,order_uom,spend,cases,status,raw_data)
          VALUES($1,'mooyah',$2,1,'2026-01-01',$3,'DC','001','101','2 x 2.5 GAL','pack','CS',64,1,'eligible','{}')`,
            [randomUUID(), purchases, product],
          );
          await measurementTests.test(
            "the menu line and its sole prep ingredient resolve with one dated conversion",
            async () => {
              const day = "2026-11-30";
              const [menuLine, prepInput] = await Promise.all(
                [shake, shakePrep].map(
                  async (recipeId) =>
                    (await getRecipeEditor(recipeId, day))!.definition.lines[0]
                      .sourceComponentId!,
                ),
              );
              const id = `portion_group:${mix}:oz:fl oz`;
              const group = (await listRecipeFlags("mooyah", day)).find(
                (f) => f.id === id,
              )!;
              assert.deepEqual(
                group
                  .portionGroup!.members.map((member) => member.flagId)
                  .sort(),
                [
                  `portion:${shake}:${menuLine}`,
                  `portion:${shakePrep}:${prepInput}`,
                ].sort(),
              );
              const editor = (await getRecipeEditor(shake, day))!;
              await assert.rejects(
                saveRecipeVersion({
                  recipeId: shake,
                  definition: editor.definition,
                  expectedRevision: editor.revision,
                  effectiveDate: day,
                  actorId: 1,
                  acknowledgedImpactIds: [],
                  confirmPurchasePortion: {
                    position: 1,
                    ingredientId: mix,
                    quantity: 7.5,
                    unit: "fl oz",
                  },
                }),
                /Refresh|Reload/,
              );
              await saveRecipePortionGroup(
                group.id,
                day,
                group.expectedRevision,
                0.75,
                1,
              );
              const after = await listRecipeFlags("mooyah", day);
              assert.ok(
                !after.some((f) => f.purchasePortion?.ingredientId === mix),
              );
              // Measuring the ingredient prices the prep. The menu's portion of that prep is still unknown.
              const portionFlag = after.find(
                (f) => f.id === `portion:${shake}:${menuLine}`,
              )!;
              assert.equal(portionFlag.status, "missing");
              assert.equal(portionFlag.estimate, null);
              const context = (await loadRecipePriceContext(
                "mooyah",
                shake,
                undefined,
                undefined,
                { kind: "measurements", date: day },
              ))!;
              const parent = context.rows.find((r) => r.id === shake)!;
              const measured = context.rows.find((r) => r.id === shakePrep)!
                .components[0];
              assert.equal(parent.components[0].purchasePortion, undefined);
              assert.equal(measured.purchasePortion?.quantity, 7.5);
              assert.deepEqual(
                Object.keys(measured.sharedConversion!.reviewedMembers!),
                [`portion:${shakePrep}:${prepInput}`],
              );
              const preview = await previewCatalogRecipeCost(
                "mooyah",
                editor.definition,
                day,
                shake,
                editor.definition.lines,
              );
              assert.equal(preview.total, null);
              assert.deepEqual(preview.lines[0].portionReview, {
                recipeId: shake,
                componentId: menuLine,
              });
              const prepEditor = (await getRecipeEditor(shakePrep, day))!;
              const prepCost = await previewCatalogRecipeCost(
                "mooyah",
                prepEditor.definition,
                day,
                shakePrep,
                prepEditor.definition.lines,
              );
              assert.equal(prepCost.total, 0.75);
              assert.ok(
                !(await listRecipeFlags("mooyah", date)).some(
                  (f) => f.id === id,
                ),
              );
            },
          );
          // Use fresh workbook lines for the independent individual-portion scenario.
          for (const id of [shake, shakePrep]) {
            await db.query(
              "UPDATE recipe_catalog.recipe_components SET id=$1 WHERE recipe_id=$2",
              [randomUUID(), id],
            );
          }
          // A separate addition of the same mix leaves the menu's individual
          // serving ambiguous. Exercise its override without sharing it with the prep.
          await db.query(
            `INSERT INTO recipe_catalog.recipe_components
               (id,brand_key,recipe_id,position,source_ordinal,ingredient_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
             VALUES($1,'mooyah',$2,2,2,$3,1,'1','oz',$4,'{}')`,
            [randomUUID(), shake, mix, imp],
          );
          const original = (await getRecipeEditor(shake, date))!;
          const confirm = {
            recipeId: shake,
            definition: original.definition,
            expectedRevision: original.revision,
            acknowledgedImpactIds: [],
            requestId: randomUUID(),
            actorId: 1,
            effectiveDate: date,
            confirmPurchasePortion: {
              position: 1,
              ingredientId: mix,
              quantity: 8,
              unit: "fl oz" as const,
            },
          };
          await assert.rejects(
            saveRecipeVersion({
              ...confirm,
              confirmPurchasePortion: {
                ...confirm.confirmPurchasePortion,
                unit: "oz",
              },
            }),
            /purchase unit has changed/,
          );
          await assert.rejects(
            saveRecipeVersion({
              ...confirm,
              confirmPurchasePortion: {
                ...confirm.confirmPurchasePortion,
                ingredientId: ingredient,
              },
            }),
            /purchase unit has changed/,
          );
          const saved = await saveRecipeVersion(confirm);
          assert.deepEqual(await saveRecipeVersion(confirm), saved);
          const check = async (id: string, when: string) => {
            const editor = (await getRecipeEditor(id, when))!;
            const inherited = await validateRecipeInput({
              recipeId: id,
              definition: editor.definition,
              effectiveDate: when,
            });
            const preview = await previewCatalogRecipeCost(
              "mooyah",
              editor.definition,
              when,
              id,
              inherited,
            );
            return { editor, preview, line: editor.definition.lines[0] };
          };
          const onDate = await check(shake, date);
          assert.equal(onDate.line.subRecipeId, shakePrep);
          assert.deepEqual(onDate.line.purchasePortion, {
            ingredientId: mix,
            quantity: 8,
            unit: "fl oz",
          });
          // The measured 8 fl oz costs $0.80. The separate 1 oz line still lacks a confirmed conversion.
          assert.equal(onDate.preview.lines[0].cost, 0.8);
          assert.equal(onDate.preview.knownSubtotal, 0.8);
          assert.equal(onDate.preview.total, null);
          assert.equal(onDate.preview.pendingCount, 1);
          assert.equal(onDate.preview.lines[1].portionReview?.recipeId, shake);
          const before = (await check(shake, "2026-11-23")).preview;
          assert.equal(before.knownSubtotal, null);
          assert.equal(before.pendingCount, 2);
          assert.equal((await check(shakePrep, date)).preview.total, null);
          const context = await loadRecipePriceContext(
            "mooyah",
            shake,
            undefined,
            undefined,
            { kind: "measurements", date },
          );
          const actual = context!.rows.find((r) => r.id === shake)!
            .components[0];
          assert.deepEqual(actual.purchasePortion, onDate.line.purchasePortion);
          const stale = { ...confirm, requestId: randomUUID() };
          await assert.rejects(saveRecipeVersion(stale), /has changed/);
          const rename = await saveRecipeVersion({
            ...confirm,
            confirmPurchasePortion: undefined,
            requestId: randomUUID(),
            expectedRevision: saved.revision,
            definition: { ...original.definition, name: "Renamed shake" },
          });
          assert.deepEqual(
            (await check(shake, date)).line.purchasePortion,
            onDate.line.purchasePortion,
          );
          const copy = await saveRecipeVersion({
            ...confirm,
            recipeId: undefined,
            duplicateFromRecipeId: shake,
            expectedRevision: null,
            confirmPurchasePortion: undefined,
            requestId: randomUUID(),
            definition: onDate.editor.definition,
          });
          assert.equal(
            (await check(copy.recipeId, date)).line.purchasePortion,
            undefined,
          );
          await saveRecipeVersion({
            ...confirm,
            confirmPurchasePortion: undefined,
            requestId: randomUUID(),
            expectedRevision: rename.revision,
            definition: {
              ...original.definition,
              lines: [
                { ...original.definition.lines[0], quantity: 2, unit: "oz" },
              ],
            },
          });
          assert.equal(
            (await check(shake, date)).line.purchasePortion,
            undefined,
          );

          await measurementTests.test(
            "shared conversions revalidate the group, serialize simultaneous saves and leave workbook rows intact",
            async () => {
              await db.query(
                `INSERT INTO recipe_catalog.recipe_components
              (id,brand_key,recipe_id,position,source_ordinal,ingredient_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
              VALUES ($1,'mooyah',$2,2,2,$3,5,'5','oz',$4,'{}')`,
                [randomUUID(), drink, mix, imp],
              );
              const shared = async (day: string) =>
                (await listRecipeFlags("mooyah", day)).find(
                  (f) => f.portionGroup && f.ingredientId === mix,
                );
              const effective = "2026-11-25";
              const flag = (await shared(effective))!;
              assert.deepEqual(
                flag.portionGroup!.members.map((m) => m.recipeId).sort(),
                [shakePrep, drink, copy.recipeId].sort(),
              );
              const save = (qty: number, revision = flag.expectedRevision) =>
                saveRecipePortionGroup(flag.id, effective, revision, qty, 1);
              await assert.rejects(save(1, "stale"), /affected recipes/);
              const values = [1.1, 1.2];
              const results = await Promise.allSettled(
                values.map((v) => save(v)),
              );
              const succeeded = results.findIndex(
                (r) => r.status === "fulfilled",
              );
              assert.notEqual(succeeded, -1);
              assert.equal(
                results.filter((r) => r.status === "fulfilled").length,
                1,
              );
              assert.deepEqual(await save(values[succeeded]), { saved: true });
              assert.equal(await shared(effective), undefined);
              assert.equal(await shared(date), undefined);
              const before = (await getRecipeEditor(drink, effective))!
                .definition.lines[1];
              assert.equal(before.unit, "oz");
              assert.equal(before.quantity, 5);
              const context = (await loadRecipePriceContext(
                "mooyah",
                drink,
                undefined,
                undefined,
                { kind: "measurements", date: effective },
              ))!;
              assert.equal(
                context.rows.find((r) => r.id === drink)?.components[1]
                  .purchasePortion?.quantity,
                values[succeeded] * 5,
              );
            },
          );
        },
      );
      await t.test(
        "confirming lemonade workbook units keeps the original rows and handles refills in costing",
        async () => {
          const concentrate = randomUUID();
          const [fountain, tractor, unrelated] = [
            {
              name: "Fountain Lemonade",
              kind: "menu",
              source: "734",
              amount: 1.88,
            },
            {
              name: "TRACTOR - LEMONADE",
              kind: "prep",
              source: "2058",
              amount: 32,
            },
            {
              name: "Other lemonade",
              kind: "menu",
              source: "other-lemonade",
              amount: 1.88,
            },
          ].map((r) => ({ ...r, id: randomUUID(), line: randomUUID() }));
          await db.query(
            "INSERT INTO recipe_catalog.ingredients(id,brand_key,name,source_import_id,source_data) VALUES($1,'mooyah','Drink Lemonade Conc',$2,'{}')",
            [concentrate, imp],
          );
          await db.query(
            "INSERT INTO recipe_catalog.source_mappings(id,brand_key,entity_kind,source_system,external_id,ingredient_id,last_import_id,source_data) VALUES($1,'mooyah','ingredient','mooyah_workbook','1042',$2,$3,'{}')",
            [randomUUID(), concentrate, imp],
          );
          for (const r of [fountain, tractor, unrelated]) {
            await db.query(
              "INSERT INTO recipe_catalog.recipes(id,brand_key,name,kind,source_import_id,source_data) VALUES($1,'mooyah',$2,$3,$4,'{}')",
              [r.id, r.name, r.kind, imp],
            );
            await db.query(
              "INSERT INTO recipe_catalog.source_mappings(id,brand_key,entity_kind,source_system,external_id,recipe_id,last_import_id,source_data) VALUES($1,'mooyah','recipe','mooyah_workbook',$2,$3,$4,'{}')",
              [randomUUID(), r.source, r.id, imp],
            );
            await db.query(
              `INSERT INTO recipe_catalog.recipe_components(id,brand_key,recipe_id,position,source_ordinal,ingredient_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
              VALUES($1,'mooyah',$2,1,1,$3,$4,$4::numeric::text,'oz',$5,'{}')`,
              [r.line, r.id, concentrate, r.amount, imp],
            );
          }
          const flagId = `workbook_unit:${concentrate}:oz:fl oz`;
          const before = "2026-11-23";
          const originalFlags = await listRecipeFlags("mooyah", date);
          const flag = originalFlags.find((f) => f.id === flagId)!;
          const members = flag.portionGroup!.members;
          const expected = [fountain, tractor].map((r) => ({
            id: `portion:${r.id}:${r.line}`,
            quantity: r.amount,
          }));
          assert.equal(flag.portionGroup!.mode, "workbook_unit");
          assert.deepEqual(
            members.map((m) => ({ id: m.flagId, quantity: m.sourceQuantity })),
            expected,
          );
          const save = (quantity: number, revision = flag.expectedRevision) =>
            saveRecipePortionGroup(flagId, date, revision, quantity, 1);
          await assert.rejects(save(1, "outdated"), /affected recipes/);
          assert.deepEqual(await save(1), { saved: true });
          assert.deepEqual(await save(1), { saved: true });
          await assert.rejects(save(2), /Confirm the workbook unit/);
          const records = await db.query(
            `SELECT effective_date::text, recorded_by, review_kind, reviewed_members
             FROM recipe_catalog.recipe_unit_conversions WHERE ingredient_id=$1`,
            [concentrate],
          );
          assert.equal(records.rows.length, 1);
          assert.deepEqual(records.rows[0], {
            effective_date: date,
            recorded_by: 1,
            review_kind: "workbook_unit",
            reviewed_members: Object.fromEntries(
              members.map((m) => [
                m.flagId,
                { sourceQuantity: m.sourceQuantity, rule: m.unitRule },
              ]),
            ),
          });
          const flags = await listRecipeFlags("mooyah", date);
          assert.ok(!flags.some((f) => f.id === flagId));
          assert.ok(!flags.some((f) => expected.some(({ id }) => f.id === id)));
          assert.ok(
            !(await listRecipeFlags("mooyah", before)).some(
              (f) => f.id === flagId,
            ),
          );
          for (const day of [before, date]) {
            const context = (await loadRecipePriceContext(
              "mooyah",
              undefined,
              undefined,
              undefined,
              { kind: "measurements", date: day },
            ))!;
            for (const r of [fountain, tractor, unrelated]) {
              const line = context.rows.find((recipe) => recipe.id === r.id)!
                .components[0];
              assert.equal(
                Boolean(line.workbookUnitConfirmed),
                r !== unrelated,
              );
              const original = (await getRecipeEditor(r.id, day))!.definition
                .lines[0];
              assert.deepEqual(
                [original.quantity, original.unit],
                [r.amount, "oz"],
              );
              if (r === fountain) {
                assert.equal(
                  Number(line.quantity),
                  Number(
                    line.evidence!.estimatedServingAllocation!.concentrateFlOz,
                  ),
                );
                assert.notEqual(Number(line.quantity), r.amount);
              } else {
                assert.equal(Number(line.quantity), r.amount);
              }
            }
          }
          // Exercise the alternate measured answer on fresh, independently reviewed workbook lines.
          for (const r of [fountain, tractor]) {
            const newId = randomUUID();
            await db.query(
              "UPDATE recipe_catalog.recipe_components SET id=$1 WHERE id=$2",
              [newId, r.line],
            );
            r.line = newId;
          }
          const earlierFlag = (await listRecipeFlags("mooyah", before)).find(
            (f) => f.id === flagId,
          )!;
          const saveMeasured = (ratio: number) =>
            saveRecipePortionGroup(
              flagId,
              before,
              earlierFlag.expectedRevision,
              ratio,
              1,
              undefined,
              "measurement",
            );
          await assert.rejects(
            saveMeasured(Number.MAX_VALUE),
            /valid measured amount/,
          );
          assert.deepEqual(await saveMeasured(0.75), { saved: true });
          assert.deepEqual(await saveMeasured(0.75), { saved: true });
          await assert.rejects(saveMeasured(0.5), /affected recipes/);
          await assert.rejects(
            saveRecipePortionGroup(
              flagId,
              before,
              earlierFlag.expectedRevision,
              1,
              1,
            ),
            /affected recipes/,
          );
          assert.ok(
            !(await listRecipeFlags("mooyah", before)).some(
              (f) => f.id === flagId,
            ),
          );
          const {
            rows: [storedMeasurement],
          } = await db.query(
            "SELECT review_kind, quantity::float8 AS ratio, reviewed_members FROM recipe_catalog.recipe_unit_conversions WHERE ingredient_id=$1 AND effective_date=$2",
            [concentrate, before],
          );
          assert.deepEqual(storedMeasurement, {
            review_kind: "measurement",
            ratio: 0.75,
            reviewed_members: Object.fromEntries(
              earlierFlag.portionGroup!.members.map((m) => [
                m.flagId,
                { sourceQuantity: m.sourceQuantity, rule: m.unitRule },
              ]),
            ),
          });
          const measured = (await loadRecipePriceContext(
            "mooyah",
            undefined,
            undefined,
            undefined,
            { kind: "measurements", date: before },
          ))!;
          const measuredLine = (id: string) =>
            measured.rows.find((r) => r.id === id)!.components[0];
          assert.equal(measuredLine(tractor.id).purchasePortion?.quantity, 24);
          assert.equal(
            measuredLine(fountain.id).purchasePortion?.quantity,
            Number(
              measuredLine(fountain.id).evidence!.estimatedServingAllocation!
                .concentrateFlOz,
            ),
          );
          assert.ok(!measuredLine(fountain.id).workbookUnitConfirmed);
          assert.ok(!measuredLine(unrelated.id).purchasePortion);
          const reviewDate = "2026-12-02";
          const editor = (await getRecipeEditor(fountain.id, reviewDate))!;
          const confirmRefill = (unit: string) =>
            saveRecipeVersion({
              recipeId: fountain.id,
              expectedRevision: editor.revision,
              effectiveDate: reviewDate,
              acknowledgedImpactIds: editor.impact.map((r) => r.recipeId),
              actorId: 1,
              confirmPortionPosition: 1,
              definition: {
                ...editor.definition,
                lines: [{ ...editor.definition.lines[0], quantity: 2.5, unit }],
              },
            });
          for (const unit of ["oz", "lb", "ea"])
            await assert.rejects(confirmRefill(unit), /portion in fl oz/);
          const confirmed = await confirmRefill("fl oz");
          const saved = (await getRecipeEditor(fountain.id, reviewDate))!
            .definition.lines[0];
          assert.deepEqual(
            [saved.unit, saved.quantity, saved.portionConfirmationRevision],
            ["fl oz", 2.5, confirmed.revision],
          );
          const previous = (await getRecipeEditor(fountain.id, date))!
            .definition.lines[0];
          assert.deepEqual(
            [previous.unit, previous.quantity],
            ["oz", fountain.amount],
          );
        },
      );
      await t.test(
        "one workbook Batch measurement per prep applies to historical workbook quantities and is retryable",
        async () => {
          const batchPrep = randomUUID(),
            sauceItem = randomUUID(),
            burger = randomUUID();
          for (const [id, name, kind] of [
            [batchPrep, "Campfire Sauce", "prep"],
            [sauceItem, "Campfire Sauce", "menu"],
            [burger, "Campfire Burger", "menu"],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.recipes(id,brand_key,name,kind,source_import_id,source_data)
             VALUES($1,'mooyah',$2,$3,$4,'{}')`,
              [id, name, kind, imp],
            );
            await db.query(
              `INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,recipe_id,external_id,last_import_id,source_data)
             VALUES($1,'mooyah','mooyah_workbook','recipe',$2,$3,$4,'{}')`,
              [randomUUID(), id, id, imp],
            );
          }
          for (const [owner, qty, unit, ing, sub] of [
            [batchPrep, 8, "fl oz", ingredient, null],
            [sauceItem, 2, "Batch", null, batchPrep],
            [burger, 1, "BATCH", null, batchPrep],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.recipe_components(id,brand_key,recipe_id,position,source_ordinal,ingredient_id,sub_recipe_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
             VALUES($1,'mooyah',$2,1,1,$3,$4,$5,$5::numeric::text,$6,$7,'{}')`,
              [randomUUID(), owner, ing, sub, qty, unit, imp],
            );
          }
          const groupId = `prep_batch:${batchPrep}`;
          const review = async (day: string) =>
            (await listRecipeFlags("mooyah", day)).find(
              (f) => f.id === groupId,
            );
          const first = (await review(date))!;
          assert.deepEqual(
            first.portionGroup?.members.map((m) => [
              m.recipeName,
              m.sourceQuantity,
            ]),
            [
              ["Campfire Burger", 1],
              ["Campfire Sauce", 2],
            ],
          );
          assert.deepEqual(first.allowedUnits, ["fl oz"]);
          const save = (
            qty: number,
            unit: "oz" | "fl oz",
            rev = first.expectedRevision,
          ) => saveRecipePortionGroup(groupId, date, rev, qty, 1, unit);
          await assert.rejects(save(1, "fl oz", "stale"), /affected recipes/);
          await assert.rejects(save(2, "oz"), /affected recipes/);
          await assert.rejects(save(0, "fl oz"), /positive measurement/);
          assert.deepEqual(await save(3, "fl oz"), { saved: true });
          assert.deepEqual(await save(3, "fl oz"), { saved: true });
          await assert.rejects(save(1, "oz"), /affected recipes/);
          assert.equal(await review(date), undefined);
          assert.equal(await review("2026-11-23"), undefined);
          const pending = (await listRecipeFlags("mooyah", date)).filter(
            (f) => f.subRecipeId === batchPrep,
          );
          assert.deepEqual(
            pending.map((f) => [f.kind, f.allowedUnits]),
            [["prep_yield", ["fl oz", "oz", "lb"]]],
          );
          const ctx = (await loadRecipePriceContext(
            "mooyah",
            undefined,
            undefined,
            undefined,
            { kind: "measurements", date },
          ))!;
          assert.deepEqual(
            [sauceItem, burger].map((id) => {
              const line = ctx.rows.find((r) => r.id === id)!.components[0];
              return [line.sourceQuantity, line.quantity, line.unit];
            }),
            [
              ["2", "6", "fl oz"],
              ["1", "3", "fl oz"],
            ],
          );
          // A newly imported use is outside the saved scope. Ops can approve
          // it on the same effective day without repricing the earlier members.
          const newLine = randomUUID();
          await db.query(
            `INSERT INTO recipe_catalog.recipe_components(id,brand_key,recipe_id,position,source_ordinal,sub_recipe_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
             VALUES($1,'mooyah',$2,2,2,$3,4,'4','BATCH',$4,'{}')`,
            [newLine, burger, batchPrep, imp],
          );
          const additional = (await review(date))!;
          assert.deepEqual(
            additional.portionGroup!.members.map((m) => m.flagId),
            [`portion:${burger}:${newLine}`],
          );
          assert.deepEqual(
            await save(0.5, "fl oz", additional.expectedRevision),
            { saved: true },
          );
          const after = (await loadRecipePriceContext(
            "mooyah",
            burger,
            undefined,
            undefined,
            {
              kind: "measurements",
              date,
            },
          ))!;
          assert.deepEqual(
            after.rows
              .find((r) => r.id === burger)!
              .components.map((l) => [l.quantity, l.unit]),
            [
              ["3", "fl oz"],
              ["2", "fl oz"],
            ],
          );
          // An older unscoped whole-batch interpretation cannot displace the
          // measured volumes for those workbook entries in earlier reports.
          const before = "2026-11-23";
          await db.query(
            `INSERT INTO recipe_catalog.prep_batch_measurements
              (brand_key,prep_id,effective_date,review_revision,quantity,unit,recorded_by)
              VALUES ('mooyah',$1,$2,$3,1,'batch',1)`,
            [batchPrep, before, first.expectedRevision],
          );
          assert.deepEqual(
            (await listRecipeFlags("mooyah", before))
              .filter((f) => f.subRecipeId === batchPrep)
              .map((f) => [f.kind, f.allowedUnits]),
            [["prep_yield", ["fl oz", "oz", "lb"]]],
          );
          assert.deepEqual(
            (await getRecipeEditor(sauceItem, date))!.definition.lines.map(
              (l) => [l.quantity, l.unit],
            ),
            [[2, "Batch"]],
          );
        },
      );
      await t.test(
        "workbook portions and dated prep yields drive choices, preview and save together",
        async (portionTests) => {
          const sauce = randomUUID(),
            ketchup = randomUUID(),
            syrup = randomUUID(),
            cleaner = randomUUID();
          const bottle = randomUUID(),
            sauceLine = randomUUID(),
            mixed = randomUUID(),
            bottleParent = randomUUID();
          for (const [id, external, name, base, category] of [
            [sauce, "1101", "A1", "fl oz", "FOOD - OTHER"],
            [ketchup, "1056", "Jug ketchup", "oz", "FOOD - OTHER"],
            [syrup, "1117", "Shake syrup", "ml", "BEVERAGE"],
            [cleaner, "1021", "Cleaner", "fl oz", "CHEMICALS"],
            [mixed, "test-mixed", "Mixed uses", "fl oz", "FOOD - OTHER"],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.ingredients(id,brand_key,name,base_unit,category,source_import_id,source_data)
            VALUES ($1,'mooyah',$2,$3,$4,$5,'{}')`,
              [id, name, base, category, imp],
            );
            await db.query(
              `INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,ingredient_id,external_id,last_import_id,source_data)
            VALUES ($1,'mooyah','mooyah_workbook','ingredient',$2,$3,$4,'{}')`,
              [randomUUID(), id, external, imp],
            );
          }
          for (const [id, name, kind] of [
            [bottle, "A1 BOTTLE - LINE", "prep"],
            [bottleParent, "Burger with A1", "menu"],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.recipes(id,brand_key,name,kind,source_import_id,source_data)
            VALUES ($1,'mooyah',$2,$3,$4,'{}')`,
              [id, name, kind, imp],
            );
          }
          await db.query(
            `INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,recipe_id,external_id,last_import_id,source_data)
            VALUES ($1,'mooyah','mooyah_workbook','recipe',$2,'2055',$3,'{}')`,
            [randomUUID(), bottle, imp],
          );
          const burgerLine = randomUUID();
          for (const [id, owner, ing, pos, qty, unit] of [
            [sauceLine, bottle, sauce, 1, 16, "fl oz"],
            [burgerLine, bottleParent, sauce, 1, 1, "fl oz"],
            [randomUUID(), bottleParent, ketchup, 2, 2, "fl oz"],
            [randomUUID(), bottleParent, mixed, 3, 0.5, "fl oz"],
            [randomUUID(), bottleParent, mixed, 4, 1, "oz"],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.recipe_components
            (id,brand_key,recipe_id,position,source_ordinal,ingredient_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
            VALUES ($1,'mooyah',$2,$3,$3,$4,$5,$5::numeric::text,$6,$7,'{}')`,
              [id, owner, pos, ing, qty, unit, imp],
            );
          }
          const choices = await listRecipeChoices(date);
          const units = new Map(
            choices.ingredients.map((i) => [i.id, i.portionUnit]),
          );
          assert.deepEqual(
            [sauce, ketchup, syrup, cleaner, mixed].map((id) => units.get(id)),
            ["fl oz", "fl oz", "fl oz", null, null],
          );
          const effectiveBottle = async (asOf: string) =>
            (await listRecipeChoices(asOf)).preps.find((p) => p.id === bottle)!;
          assert.deepEqual(await effectiveBottle(date), {
            id: bottle,
            name: "A1 BOTTLE - LINE",
            portionUnit: "fl oz",
            batchVolumeFlOz: 16,
          });
          const input = {
            actorId: 1,
            acknowledgedImpactIds: [],
            expectedRevision: null,
            effectiveDate: date,
            definition: parseRecipeDefinition({
              name: "Extra A1",
              kind: "menu",
              lines: [
                { ingredientId: sauce, quantity: 0.25, unit: "fl oz" },
                { subRecipeId: bottle, quantity: 1, unit: "fl oz" },
              ],
            }),
          };
          await validateRecipeInput(input);
          await saveRecipeVersion(input);
          for (const line of input.definition.lines) {
            const weighted = {
              ...input,
              definition: {
                ...input.definition,
                lines: [{ ...line, unit: "oz" }],
              },
            };
            await assert.rejects(
              validateRecipeInput(weighted),
              /positive volume/,
            );
            await assert.rejects(
              saveRecipeVersion(weighted),
              /positive volume/,
            );
          }
          // Recreate a historic weight-entry version of the imported 1-fl-oz A1 row.
          const oldVersion = randomUUID();
          await db.query(
            `INSERT INTO recipe_catalog.recipe_versions
          (id,brand_key,recipe_id,effective_date,recorded_by,name,kind) VALUES($1,'mooyah',$2,'2026-11-01',1,'Burger with A1','menu')`,
            [oldVersion, bottleParent],
          );
          await db.query(
            `INSERT INTO recipe_catalog.recipe_version_lines
          (id,brand_key,version_id,position,source_component_id,ingredient_id,quantity,unit) VALUES($1,'mooyah',$2,1,$3,$4,1,'oz')`,
            [randomUUID(), oldVersion, burgerLine, sauce],
          );
          const historical = (await getRecipeEditor(bottleParent, date))!;
          assert.deepEqual(historical.importedAmounts, [
            { sourceComponentId: burgerLine, quantity: 1, unit: "fl oz" },
          ]);
          const restore = {
            ...input,
            recipeId: bottleParent,
            expectedRevision: oldVersion,
            definition: historical.definition,
          };
          await validateRecipeInput(restore);
          assert.equal(restore.definition.lines[0].unit, "oz");
          const restored = {
            ...restore,
            definition: {
              ...restore.definition,
              lines: [
                {
                  ...restore.definition.lines[0],
                  ...historical.importedAmounts[0],
                },
              ],
            },
          };
          await validateRecipeInput(restored);
          await saveRecipeVersion(restored);
          assert.equal(
            (await getRecipeEditor(bottleParent, date))!.definition.lines[0]
              .unit,
            "fl oz",
          );
          assert.equal(
            (await getRecipeEditor(bottleParent, "2026-11-23"))!.definition
              .lines[0].unit,
            "oz",
          );
          await portionTests.test(
            "an explicitly measured portion is dated, audit-linked and scoped to its own unchanged line",
            async () => {
              const before = (await getRecipeEditor(bottleParent, date))!;
              const confirm = {
                ...restored,
                definition: before.definition,
                expectedRevision: before.revision,
                effectiveDate: "2027-01-01",
                confirmPortionPosition: 1,
                requestId: randomUUID(),
              };
              const saved = await saveRecipeVersion(confirm);
              assert.deepEqual(await saveRecipeVersion(confirm), saved);
              const onDate = (await getRecipeEditor(
                bottleParent,
                confirm.effectiveDate,
              ))!;
              assert.equal(
                onDate.definition.lines[0].portionConfirmationRevision,
                saved.revision,
              );
              assert.equal(
                onDate.history.find((v) => v.versionId === saved.revision)
                  ?.actorEmail,
                "ops@example.test",
              );
              assert.equal(
                (await getRecipeEditor(bottleParent, date))!.definition.lines[0]
                  .portionConfirmationRevision,
                undefined,
              );
              assert.equal(
                (
                  await validateRecipeInput({
                    ...restored,
                    definition: onDate.definition,
                    effectiveDate: confirm.effectiveDate,
                  })
                )[0]?.portionConfirmationRevision,
                saved.revision,
              );
              await assert.rejects(
                saveRecipeVersion({ ...confirm, requestId: randomUUID() }),
                /has changed/,
              );
              await assert.rejects(
                saveRecipeVersion({
                  ...confirm,
                  expectedRevision: saved.revision,
                  confirmPortionPosition: 2,
                  requestId: randomUUID(),
                }),
                /existing recipe portion/,
              );
              const rename = await saveRecipeVersion({
                ...restored,
                effectiveDate: confirm.effectiveDate,
                expectedRevision: saved.revision,
                definition: { ...onDate.definition, name: "Renamed Burger" },
              });
              assert.equal(
                (await getRecipeEditor(bottleParent, confirm.effectiveDate))!
                  .definition.lines[0].portionConfirmationRevision,
                saved.revision,
              );
              const resized = {
                ...onDate.definition,
                lines: onDate.definition.lines.map((l) => ({
                  ...l,
                  quantity: 2,
                })),
              };
              await saveRecipeVersion({
                ...restored,
                definition: resized,
                effectiveDate: confirm.effectiveDate,
                expectedRevision: rename.revision,
              });
              assert.equal(
                (await getRecipeEditor(bottleParent, confirm.effectiveDate))!
                  .definition.lines[0].portionConfirmationRevision,
                undefined,
              );
              const duplicate = await saveRecipeVersion({
                ...input,
                duplicateFromRecipeId: bottleParent,
                definition: onDate.definition,
                effectiveDate: confirm.effectiveDate,
              });
              assert.equal(
                (await getRecipeEditor(
                  duplicate.recipeId,
                  confirm.effectiveDate,
                ))!.definition.lines[0].portionConfirmationRevision,
                undefined,
              );
            },
          );
          const sourceBottle = (await getRecipeEditor(bottle, date))!;
          const bottleUpdate = {
            ...input,
            recipeId: bottle,
            expectedRevision: sourceBottle.revision,
            acknowledgedImpactIds: sourceBottle.impact.map((r) => r.recipeId),
            definition: {
              ...sourceBottle.definition,
              lines: [{ ...sourceBottle.definition.lines[0], quantity: 15 }],
            },
          };
          const changed = await saveRecipeVersion(bottleUpdate);
          assert.equal((await effectiveBottle(date)).batchVolumeFlOz, null);
          assert.equal(
            (await effectiveBottle("2026-11-23")).batchVolumeFlOz,
            16,
          );
          const measured = await saveRecipeVersion({
            ...bottleUpdate,
            expectedRevision: changed.revision,
            effectiveDate: "2026-12-01",
            definition: { ...bottleUpdate.definition, batchYieldFlOz: 14 },
          });
          assert.equal(
            (await effectiveBottle("2026-12-01")).batchVolumeFlOz,
            14,
          );
          // A measured yield also applies when the same recipe is picked before the measurement.
          assert.equal((await effectiveBottle(date)).batchVolumeFlOz, 14);
          assert.equal(await nextEdit(bottle, date), undefined);
          await saveRecipeVersion({
            ...bottleUpdate,
            expectedRevision: measured.revision,
            effectiveDate: "2026-12-10",
            definition: {
              ...sourceBottle.definition,
              batchYieldOz: 18,
              batchYieldFlOz: null,
            },
          });
          assert.equal((await effectiveBottle("2026-12-10")).portionUnit, null);
          // Returning to the workbook formula on Dec 10 must not change its earlier run.
          assert.equal(
            (await effectiveBottle("2026-11-23")).batchVolumeFlOz,
            16,
          );
          assert.equal((await effectiveBottle("2026-12-10")).batchWeightOz, 18);
          assert.equal(await nextEdit(bottle, date), "2026-12-10");
        },
      );
      await t.test(
        "workbook each ingredients use counts across choices, preview and saves",
        async () => {
          const potato = randomUUID();
          const glutenFree = randomUUID();
          const frozenPatty = randomUUID();
          const regularPatty = randomUUID();
          const cheese = randomUUID();
          for (const [ingredientId, externalId, name] of [
            [potato, "1037", "DOUGH BALL POTATO 2.4 OZ MOOYAH BURGER"],
            [glutenFree, "1010", "Bun Hamburger Gluten Free Iw"],
            [frozenPatty, "197489", "BEEF PATTY 3.8 OZ FRZN MOOYAH"],
            [regularPatty, "205265", "BEEF PATTY 3.8 OZ MOOYAH"],
            [cheese, "1013", "American cheese"],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.ingredients(id,brand_key,name,base_unit,source_import_id,source_data)
               VALUES ($1,'mooyah',$2,'ea',$3,'{}')`,
              [ingredientId, name, imp],
            );
            await db.query(
              `INSERT INTO recipe_catalog.source_mappings(id,brand_key,source_system,entity_kind,ingredient_id,external_id,last_import_id,source_data)
               VALUES ($1,'mooyah','mooyah_workbook','ingredient',$2,$3,$4,'{}')`,
              [randomUUID(), ingredientId, externalId, imp],
            );
          }
          const workbookRecipe = randomUUID();
          await db.query(
            `INSERT INTO recipe_catalog.recipes(id,brand_key,name,kind,source_import_id,source_data)
             VALUES ($1,'mooyah','Workbook burger','menu',$2,'{}')`,
            [workbookRecipe, imp],
          );
          for (const [position, ing, unit] of [
            [1, potato, "pieces"],
            [2, cheese, "ea"],
            [3, cheese, "oz"],
          ]) {
            await db.query(
              `INSERT INTO recipe_catalog.recipe_components(id,brand_key,recipe_id,position,source_ordinal,ingredient_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
               VALUES ($1,'mooyah',$2,$3,$3,$4,1,'1',$5,$6,'{}')`,
              [randomUUID(), workbookRecipe, position, ing, unit, imp],
            );
          }
          const choices = await listRecipeChoices(date);
          const units = new Map(
            choices.ingredients.map((i) => [i.id, i.portionUnit]),
          );
          for (const id of [potato, glutenFree, frozenPatty, regularPatty]) {
            assert.equal(units.get(id), "ea");
          }
          assert.equal(units.get(cheese), null);
          const input = {
            actorId: 1,
            expectedRevision: null,
            acknowledgedImpactIds: [],
            effectiveDate: date,
            definition: parseRecipeDefinition({
              name: "Cheeseburger",
              kind: "menu",
              lines: [
                { ingredientId: frozenPatty, quantity: 1, unit: "ea" },
                { ingredientId: potato, quantity: 1, unit: "ea" },
                { ingredientId: cheese, quantity: 1.5, unit: "oz" },
              ],
            }),
          };
          await validateRecipeInput(input);
          const created = await saveRecipeVersion(input);
          const stored = (await getRecipeEditor(created.recipeId, date))!;
          assert.deepEqual(stored.importedAmounts, []);
          assert.equal(stored.definition.lines[0].unit, "ea");
          const edit = {
            ...input,
            recipeId: created.recipeId,
            expectedRevision: created.revision,
            definition: {
              ...stored.definition,
              lines: [
                { ...stored.definition.lines[0], quantity: 2.4, unit: "oz" },
              ],
            },
          };
          await assert.rejects(validateRecipeInput(edit), /positive count/);
          await assert.rejects(saveRecipeVersion(edit), /positive count/);
          edit.definition.lines[0].quantity = 2;
          edit.definition.lines[0].unit = "ea";
          await validateRecipeInput(edit);
          await saveRecipeVersion(edit);
          assert.equal(
            (await getRecipeEditor(created.recipeId, date))?.definition.lines[0]
              .quantity,
            2,
          );
        },
      );
      await t.test(
        "matching menu servings are selected, versioned and retried as one atomic review",
        async () => {
          const diced = randomUUID(),
            onion = randomUUID();
          const owners = ["156", "162", "228", "434"].map(
            (sourceId, index) => ({
              id: randomUUID(),
              sourceId,
              name: "Serving test " + index,
              qty: index === 3 ? 2 : 1,
            }),
          );
          await db.query(
            "INSERT INTO recipe_catalog.ingredients(id,brand_key,name,source_import_id,source_data) VALUES ($1,'mooyah','Onion',$2,'{}')",
            [onion, imp],
          );
          await db.query(
            "INSERT INTO recipe_catalog.source_mappings(id,brand_key,entity_kind,source_system,external_id,ingredient_id,last_import_id,source_data) VALUES($1,'mooyah','ingredient','mooyah_workbook','1080',$2,$3,'{}')",
            [randomUUID(), onion, imp],
          );
          for (const r of [
            { id: diced, sourceId: "2042", name: "ONION - DICED" },
            ...owners,
          ]) {
            await db.query(
              "INSERT INTO recipe_catalog.recipes(id,brand_key,kind,name,source_import_id,source_data) VALUES($1,'mooyah',$2,$3,$4,'{}')",
              [r.id, r.id === diced ? "prep" : "menu", r.name, imp],
            );
            await db.query(
              "INSERT INTO recipe_catalog.source_mappings(id,brand_key,entity_kind,source_system,external_id,recipe_id,last_import_id,source_data) VALUES($1,'mooyah','recipe','mooyah_workbook',$2,$3,$4,'{}')",
              [randomUUID(), r.sourceId, r.id, imp],
            );
          }
          for (const r of [{ id: diced, qty: 32 }, ...owners]) {
            await db.query(
              `INSERT INTO recipe_catalog.recipe_components(id,brand_key,recipe_id,position,source_ordinal,ingredient_id,sub_recipe_id,quantity,quantity_raw,unit_raw,source_import_id,source_data)
            VALUES($1,'mooyah',$2,1,1,$3,$4,$5,$5::numeric::text,$6,$7,'{}')`,
              [
                randomUUID(),
                r.id,
                r.id === diced ? onion : null,
                r.id === diced ? null : diced,
                r.qty,
                r.id === diced ? "oz" : "1/6 PAN",
                imp,
              ],
            );
          }
          const flags = await listRecipeFlags("mooyah", date);
          const group = recipeServingGroups(flags, date).find((g) =>
            g.memberIds.some((m) => m.includes(owners[0].id)),
          )!;
          assert.equal(group.perWorkbookUnit, "1/6 PAN");
          assert.equal(group.memberIds.length, 4);
          // An individual workbook-row save must enforce the same measurement
          // dimension as the group when submitting directly.
          const individual = await getRecipeEditor(owners[0].id, date);
          assert.ok(individual);
          await assert.rejects(
            saveRecipeVersion({
              recipeId: owners[0].id,
              effectiveDate: date,
              definition: {
                ...individual.definition,
                lines: [
                  {
                    ...individual.definition.lines[0],
                    quantity: 1,
                    unit: "fl oz",
                  },
                ],
              },
              expectedRevision: individual.revision,
              confirmPortionPosition: 1,
              acknowledgedImpactIds: [],
              actorId: 1,
            }),
            /positive measured portion in oz/,
          );
          const member = flags.find((f) => f.id === group.memberIds[0])!;
          assert.ok(member.servingReview);
          assert.deepEqual(
            group.needsYieldFor,
            member.servingReview.needsYieldFor,
          );
          function changeReview(
            update: Partial<NonNullable<typeof member.servingReview>>,
          ) {
            return recipeServingGroups(
              flags.map((f) =>
                f.id === member.id
                  ? {
                      ...f,
                      servingReview: { ...member.servingReview!, ...update },
                    }
                  : f,
              ),
              date,
            ).find((g) => g.id === group.id)!;
          }
          assert.equal(
            changeReview({ ruleId: "other-rule" }).memberIds.length,
            3,
          );
          assert.notEqual(
            changeReview({ prepRevision: "updated prep" }).expectedRevision,
            group.expectedRevision,
          );
          const input = {
            groupId: group.id,
            expectedRevision: group.expectedRevision,
            effectiveDate: date,
            memberIds: group.memberIds.filter((id) =>
              [owners[0], owners[3]].some(
                ({ id: recipeId }) => id.split(":")[1] === recipeId,
              ),
            ),
            unit: "oz" as const,
            quantity: 0.75,
            requestId: randomUUID(),
          };
          const selected = input.memberIds.map((m) => m.split(":")[1]);
          await assert.rejects(
            saveRecipeServingGroup(
              { ...input, expectedRevision: "0".repeat(64) },
              1,
            ),
            /matching recipes changed/,
          );
          await assert.rejects(
            saveRecipeServingGroup(
              {
                ...input,
                memberIds: [
                  group.memberIds[2],
                  "portion:" + owners[3].id + ":" + randomUUID(),
                ],
              },
              1,
            ),
            /matching recipes changed/,
          );
          await db.query(
            "CREATE TABLE fail_selected_serving_owner (id uuid PRIMARY KEY)",
          );
          await db.query(
            "INSERT INTO fail_selected_serving_owner VALUES ($1)",
            [selected[1]],
          );
          await db.query(`CREATE FUNCTION fail_selected_serving() RETURNS trigger AS $$
          BEGIN IF EXISTS(SELECT 1 FROM fail_selected_serving_owner WHERE id=NEW.recipe_id) THEN RAISE EXCEPTION 'simulated failure'; END IF; RETURN NEW; END;
          $$ LANGUAGE plpgsql;
          CREATE TRIGGER fail_selected BEFORE INSERT ON recipe_catalog.recipe_versions FOR EACH ROW EXECUTE FUNCTION fail_selected_serving();`);
          await assert.rejects(
            saveRecipeServingGroup(input, 1),
            /simulated failure/,
          );
          let result = await db.query(
            "SELECT id FROM recipe_catalog.recipe_versions WHERE recipe_id=ANY($1)",
            [selected],
          );
          assert.equal(result.rowCount, 0);
          await db.query(
            "DROP TRIGGER fail_selected ON recipe_catalog.recipe_versions",
          );
          const saves = await Promise.all([
            saveRecipeServingGroup(input, 1),
            saveRecipeServingGroup(input, 1),
          ]);
          assert.deepEqual(saves, [{ saved: true }, { saved: true }]);
          await assert.rejects(
            saveRecipeServingGroup({ ...input, quantity: 0.5 }, 1),
            /Start a new save/,
          );
          const open = await listRecipeFlags("mooyah", date);
          for (const id of group.memberIds.filter(
            (id) => !input.memberIds.includes(id),
          )) {
            assert.ok(open.some((f) => f.id === id));
          }
          assert.ok(!open.some((f) => input.memberIds.includes(f.id)));
          result = await db.query(
            "SELECT recipe_id FROM recipe_catalog.recipe_versions WHERE recorded_by=1 AND recipe_id=ANY($1) AND effective_date=$2",
            [selected, date],
          );
          assert.equal(result.rowCount, 2);
          for (const recipeId of selected) {
            const before = await getRecipeEditor(recipeId, "2026-11-23"),
              after = await getRecipeEditor(recipeId, date);
            assert.ok(before);
            assert.equal(before.definition.lines[0].unit, "1/6 PAN");
            const preview = await previewCatalogRecipeCost(
              "mooyah",
              before.definition,
              "2026-11-23",
              recipeId,
              before.definition.lines,
            );
            assert.equal(preview.lines[0].missingReason, "Batch yield needed");
            const duplicate = await previewCatalogRecipeCost(
              "mooyah",
              before.definition,
              "2026-11-23",
              recipeId,
              before.definition.lines,
              "duplicate",
            );
            assert.notEqual(
              duplicate.lines[0].missingReason,
              "Batch yield needed",
            );
            assert.equal(
              after?.definition.lines[0].quantity,
              recipeId === owners[3].id ? 1.5 : 0.75,
            );
            assert.equal(after?.definition.lines[0].unit, "oz");
            assert.ok(after?.definition.lines[0].portionConfirmationRevision);
          }
          const recipeId = selected[0];
          assert.equal(await nextEdit(recipeId, "2026-11-23"), undefined);
          const confirmed = (await getRecipeEditor(recipeId, date))!;
          await saveRecipeVersion({
            recipeId,
            actorId: 1,
            effectiveDate: "2026-12-15",
            expectedRevision: confirmed.revision,
            acknowledgedImpactIds: [],
            definition: {
              ...confirmed.definition,
              name: "Renamed onion menu item",
            },
          });
          assert.equal(await nextEdit(recipeId, "2026-11-23"), "2026-12-15");
        },
      );
      await t.test(
        "saving the workbook ounce choice once opens the remaining supplier question",
        async () => {
          const item = randomUUID(),
            recipe = randomUUID();
          await db.query(
            "INSERT INTO recipe_catalog.ingredients(id,brand_key,name,source_import_id,source_data) VALUES ($1,'mooyah','Mixed-unit syrup',$2,'{}')",
            [item, imp],
          );
          await db.query(
            "INSERT INTO recipe_catalog.recipes(id,brand_key,name,kind,source_import_id,source_data) VALUES ($1,'mooyah','Syrup portion','prep',$2,'{}')",
            [recipe, imp],
          );
          await db.query(
            "INSERT INTO recipe_catalog.recipe_components(id,brand_key,recipe_id,position,source_ordinal,ingredient_id,quantity,quantity_raw,unit_raw,source_import_id,source_data) VALUES ($1,'mooyah',$2,1,1,$3,8,'8','oz',$4,'{}')",
            [randomUUID(), recipe, item, imp],
          );
          await db.query(
            `INSERT INTO recipe_catalog.source_mappings(id,brand_key,entity_kind,source_system,external_id,recipe_id,ingredient_id,last_import_id,source_data)
            VALUES ($1,'mooyah','recipe','mooyah_workbook','review-syrup-portion',$2,NULL,$3,'{}'),
                   ($4,'mooyah','ingredient','mooyah_workbook','review-syrup',NULL,$5,$3,'{}')`,
            [randomUUID(), recipe, imp, randomUUID(), item],
          );
          for (const [store, pack, row] of [
            ["scope-a", "1 x 32 FL OZ", 401],
            ["scope-b", "1 x 32 OZ", 402],
          ] as const) {
            const product = randomUUID();
            await db.query(
              "INSERT INTO recipe_catalog.products(id,brand_key,supplier,sku,name,pack,source_data) VALUES ($1,'mooyah','supplier',$2,'Syrup',$3,'{}')",
              [product, store, pack],
            );
            await db.query(
              "INSERT INTO recipe_catalog.ingredient_products(brand_key,ingredient_id,product_id,mapping_status,source_data) VALUES ('mooyah',$1,$2,'accepted','{}')",
              [item, product],
            );
            await db.query(
              `INSERT INTO recipe_catalog.purchase_observations(id,brand_key,import_id,source_row,purchase_date,product_id,dc,sku,store_id,pack,pack_key,order_uom,spend,cases,status,raw_data)
            SELECT $1,'mooyah',id,$2,'2026-01-01',$3,'DC',$4,$4,$5,$5,'CS',32,1,'eligible','{}' FROM recipe_catalog.purchase_imports WHERE brand_key='mooyah' AND status='active' LIMIT 1`,
              [randomUUID(), row, product, store, pack],
            );
          }
          const id = `workbook_oz:${item}`;
          const flag = (await listRecipeFlags("mooyah", date)).find(
            (f) => f.id === id,
          )!;
          const save = (unit: "oz" | "fl oz") =>
            saveRecipePortionGroup(id, date, flag.expectedRevision, 1, 1, unit);
          await save("oz");
          await save("oz");
          await assert.rejects(save("fl oz"), /affected recipes/);
          const next = (await listRecipeFlags("mooyah", date)).filter(
            (f) => f.ingredientId === item,
          );
          assert.deepEqual(
            next.map((f) => [f.kind, f.purchaseUnit]),
            [["product_measurement", "fl_oz"]],
          );
          assert.ok(
            (await listFlagAnswers("mooyah", date)).some(
              (answer) => answer.questionId === id,
            ),
          );
        },
      );
      await t.test(
        "an approved each price replaces its source only for costing and requires the same evidence",
        async () => {
          const client = await db.connect();
          try {
            await client.query("BEGIN");
            const {
              rows: [product],
            } = await client.query(
              "SELECT id FROM recipe_catalog.products WHERE brand_key='mooyah' LIMIT 1",
            );
            const id = randomUUID();
            const {
              rows: [source],
            } = await client.query(
              `INSERT INTO recipe_catalog.purchase_observations
            (id,brand_key,import_id,source_row,purchase_date,product_id,dc,sku,store_id,pack,pack_key,order_uom,spend,cases,status,raw_data)
            SELECT $1,'mooyah',id,45798,'2026-01-01',$2,'DC','review','A','1 x .5 GAL','1x0.5 GAL','EA',16,0.22,'unsupported_billing_unit','{"DC Product UOM":"EA"}'
            FROM recipe_catalog.purchase_imports WHERE brand_key='mooyah' LIMIT 1 RETURNING md5(raw_data::text) AS hash`,
              [id, product.id],
            );
            const review = {
              id,
              source_status: "unsupported_billing_unit",
              source_hash: source.hash,
              pack: "9 x .5 GAL",
              pack_key: "9x0.5 GAL",
              units: 2,
              units_per_case: 9,
            };
            await client.query(
              "UPDATE recipe_catalog.products SET source_data=jsonb_set(source_data,'{reviewedCasePurchases}',$1::jsonb) WHERE id=$2",
              [JSON.stringify([review]), product.id],
            );
            const read = async () =>
              (
                await client.query(
                  `WITH ${reviewedPurchaseCtes} SELECT order_uom,pack,status,round(spend/cases,2)::float8 AS price FROM cost_observations WHERE brand_key=$1 AND id=$2`,
                  ["mooyah", id],
                )
              ).rows;
            assert.deepEqual(await read(), [
              {
                order_uom: "CS",
                pack: "9 x .5 GAL",
                status: "eligible",
                price: 72,
              },
            ]);
            assert.equal(
              (
                await client.query(
                  "SELECT order_uom FROM recipe_catalog.purchase_observations WHERE id=$1",
                  [id],
                )
              ).rows[0].order_uom,
              "EA",
            );
            await client.query(
              "UPDATE recipe_catalog.purchase_observations SET raw_data=jsonb_set(raw_data,'{corrected}','true'::jsonb) WHERE id=$1",
              [id],
            );
            assert.deepEqual(
              (await read()).map((row) => row.status),
              ["unsupported_billing_unit"],
            );
          } finally {
            await client.query("ROLLBACK");
            client.release();
          }
        },
      );
      await t.test(
        "product measurements preserve earlier dates, retry safely, and reject conflicting changes",
        async () => {
          const productId = randomUUID();
          await db.query(
            `INSERT INTO recipe_catalog.products(id,brand_key,supplier,sku,name,source_data)
          VALUES ($1,'mooyah','Acme','P1','Test mayo','{}')`,
            [productId],
          );
          await db.query(
            `INSERT INTO recipe_catalog.ingredient_products(brand_key,ingredient_id,product_id,mapping_status,source_data)
          VALUES ('mooyah',$1,$2,'accepted','{}')`,
            [ingredient, productId],
          );
          const measured = {
            ingredientId: ingredient,
            productId,
            purchaseUnit: "fl_oz" as const,
            weightOz: 0.95,
            effectiveDate: date,
          };
          const save = (
            weightOz: number,
            expected: number | null,
            effectiveDate = date,
          ) =>
            saveIngredientMeasurement(
              "mooyah",
              { ...measured, weightOz, effectiveDate },
              expected,
              1,
            );
          await save(0.95, null);
          await save(0.95, null);
          assert.equal(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM recipe_catalog.ingredient_measurements",
              )
            ).rows[0].n,
            1,
          );
          await save(1.02, 0.95, "2026-12-01");
          const concurrent = await Promise.allSettled([
            save(0.92, 0.95),
            save(0.93, 0.95),
          ]);
          assert.equal(
            concurrent.filter((r) => r.status === "fulfilled").length,
            1,
          );
          assert.match(
            String(concurrent.find((r) => r.status === "rejected")?.reason),
            /measurement changed/,
          );
          const timeline = await listIngredientMeasurements(db, "mooyah", [
            ingredient,
          ]);
          assert.deepEqual(
            timeline.map((v) => v.effectiveDate),
            ["2026-12-01", date],
          );
          assert.equal(timeline[0].weightOz, 1.02);
          assert.ok([0.92, 0.93].includes(timeline[1].weightOz));
          assert.deepEqual(
            await listIngredientMeasurements(db, "dunn_brothers"),
            [],
          );
          await assert.rejects(
            saveIngredientMeasurement(
              "mooyah",
              { ...measured, productId: randomUUID() },
              null,
              1,
            ),
            /no longer linked/,
          );
          await assert.rejects(
            db.query(
              "UPDATE recipe_catalog.ingredient_measurements SET weight_oz=1",
            ),
            /append-only/,
          );
        },
      );
      const newMenu = await saveRecipeVersion({
        actorId: 1,
        requestId: randomUUID(),
        expectedRevision: null,
        acknowledgedImpactIds: [],
        effectiveDate: date,
        definition: {
          name: "New burger",
          kind: "menu",
          batchYieldOz: null,
          lines: [
            {
              ingredientId: ingredient,
              subRecipeId: null,
              sourceComponentId: null,
              quantity: 1,
              unit: "oz",
            },
          ],
        },
      });
      assert.equal(
        (await getRecipeEditor(newMenu.recipeId, date))?.definition
          .batchYieldOz,
        null,
      );
      const state = (await getRecipeEditor(prep, date))!;
      const importedAmounts = [
        {
          sourceComponentId: state.definition.lines[0].sourceComponentId,
          quantity: 1,
          unit: "fl oz",
        },
      ];
      assert.deepEqual(state.importedAmounts, importedAmounts);
      // Menu 'drink' depends on the prep via a reviewed costing policy rather than an explicit component.
      assert.deepEqual(
        state.impact.map((r) => r.name),
        ["burger", "drink", "mix"],
      );
      const edit: SaveRecipeInput = {
        recipeId: prep,
        actorId: 1,
        requestId: randomUUID(),
        expectedRevision: state.revision,
        acknowledgedImpactIds: state.impact.map((r) => r.recipeId),
        effectiveDate: date,
        definition: {
          ...state.definition,
          batchYieldOz: 12,
          lines: state.definition.lines.map((l) => ({
            ...l,
            unit: "oz",
            quantity: 2,
          })),
        },
      };
      await assert.rejects(
        saveRecipeVersion({ ...edit, acknowledgedImpactIds: [parent, menu] }),
        /affected recipes/,
      );
      const saved = await saveRecipeVersion(edit);
      assert.deepEqual(await saveRecipeVersion(edit), saved);
      await assert.rejects(
        saveRecipeVersion({ ...edit, requestId: randomUUID() }),
        /has changed/,
      );
      assert.equal(
        (await getRecipeEditor(prep, "2026-11-23"))?.definition.lines[0].unit,
        "fl oz",
      );
      const now = (await getRecipeEditor(prep, date))!;
      assert.equal(now.history[0].previousDefinition?.lines[0].unit, "fl oz");
      assert.equal(now.definition.lines[0].unit, "oz");
      assert.deepEqual(now.importedAmounts, importedAmounts);
      const back = await saveRecipeVersion({
        ...edit,
        expectedRevision: now.revision,
        requestId: randomUUID(),
        effectiveDate: "2026-09-01",
        definition: { ...edit.definition, batchYieldOz: 4 },
      });
      assert.equal(
        (await getRecipeEditor(prep, "2026-10-01"))?.definition.batchYieldOz,
        4,
      );
      assert.equal(
        (await getRecipeEditor(prep, date))?.definition.batchYieldOz,
        4,
      );
      assert.equal(
        (await getRecipeEditor(prep, "2026-08-01"))?.definition.batchYieldOz,
        null,
      );
      await assert.rejects(
        saveRecipeVersion({
          ...edit,
          requestId: randomUUID(),
          expectedRevision: back.revision,
          definition: {
            ...edit.definition,
            lines: [
              {
                ingredientId: null,
                subRecipeId: parent,
                sourceComponentId: null,
                quantity: 3,
                unit: "oz",
              },
            ],
          },
        }),
        /cannot contain/,
      );
      const parentState = (await getRecipeEditor(parent, date))!;
      const copy = await saveRecipeVersion({
        actorId: 1,
        requestId: randomUUID(),
        duplicateFromRecipeId: parent,
        effectiveDate: "2027-01-01",
        expectedRevision: null,
        acknowledgedImpactIds: [],
        definition: { ...parentState.definition, name: "copy" },
      });
      assert.equal(
        (await listRecipeChoices(date)).preps.some(
          (v) => v.id === copy.recipeId,
        ),
        false,
      );
      const scheduledCopy = (await getRecipeEditor(copy.recipeId, date))!;
      assert.equal(scheduledCopy.firstEffectiveDate, "2027-01-01");
      assert.deepEqual(scheduledCopy.importedAmounts, []);
      assert.equal(
        (await listRecipeChoices("2027-01-01")).preps.some(
          (v) => v.id === copy.recipeId,
        ),
        true,
      );
      const writes = await Promise.allSettled(
        [1, 2].map((n) =>
          saveRecipeVersion({
            ...edit,
            expectedRevision: back.revision,
            requestId: randomUUID(),
            acknowledgedImpactIds: [
              ...edit.acknowledgedImpactIds,
              copy.recipeId,
            ],
            definition: { ...edit.definition, batchYieldOz: n },
          }),
        ),
      );
      assert.equal(writes.filter((r) => r.status === "fulfilled").length, 1);
      // Save menu -> parent. A later workbook changes menu -> plain ingredient
      // and parent -> menu. The workbook alone is acyclic; the saved menu would loop.
      const menuState = (await getRecipeEditor(menu, date))!;
      await saveRecipeVersion({
        recipeId: menu,
        actorId: 1,
        requestId: randomUUID(),
        expectedRevision: menuState.revision,
        effectiveDate: date,
        acknowledgedImpactIds: [],
        definition: { ...menuState.definition, name: "Reviewed burger" },
      });
      await assertReimportAcyclic(db);
      const writer = await db.connect();
      try {
        await writer.query("BEGIN");
        await writer.query(
          "UPDATE recipe_catalog.recipe_components SET ingredient_id=$1,sub_recipe_id=NULL WHERE recipe_id=$2",
          [ingredient, menu],
        );
        await writer.query(
          "UPDATE recipe_catalog.recipe_components SET ingredient_id=NULL,sub_recipe_id=$1 WHERE recipe_id=$2",
          [menu, parent],
        );
        await assert.rejects(
          assertReimportAcyclic(writer),
          /introduce a cycle/,
        );
        await writer.query("ROLLBACK");
      } finally {
        writer.release();
      }
      await t.test(
        "menu items can be saved as counted recipe components",
        async () => {
          const choice = (await listRecipeChoices(date)).menuItems.find(
            (item) => item.id === drink,
          );
          assert.deepEqual(choice, {
            id: drink,
            name: "drink",
            portionUnit: "ea",
          });
          const definition = {
            name: "Combo with a drink",
            kind: "menu" as const,
            batchYieldOz: null,
            lines: [
              {
                ingredientId: null,
                subRecipeId: drink,
                sourceComponentId: null,
                quantity: 1,
                unit: "ea",
              },
            ],
          };
          const input = {
            definition,
            effectiveDate: date,
            actorId: 1,
            expectedRevision: null,
            acknowledgedImpactIds: [],
          };
          await validateRecipeInput(input);
          await assert.rejects(
            validateRecipeInput({
              ...input,
              definition: {
                ...definition,
                lines: [{ ...definition.lines[0], unit: "oz" }],
              },
            }),
            /positive count/,
          );
          const { recipeId } = await saveRecipeVersion(input);
          const saved = (await getRecipeEditor(recipeId, date))!;
          assert.equal(saved.definition.lines[0].subRecipeId, drink);
          assert.equal(saved.definition.lines[0].unit, "ea");
          const child = (await getRecipeEditor(drink, date))!;
          await assert.rejects(
            validateRecipeInput({
              ...input,
              recipeId: drink,
              definition: {
                ...child.definition,
                lines: [
                  ...child.definition.lines,
                  { ...definition.lines[0], subRecipeId: recipeId },
                ],
              },
            }),
            /cannot contain itself/,
          );
        },
      );
      await t.test(
        "reviewing an imported SKU prices repeat purchases and holds different packs and inconsistent charges",
        async () => {
          const sku = "001-reviews";
          const headers = [
            "CONCEPT",
            "Transaction Day",
            "DC Name",
            "DC Product Desc",
            "Store",
            "DCPN",
            "DC Product Pck Qty",
            "DC Product Pck Sz",
            "DC Product UOM",
            "Total Purchases",
            "Total Cases",
            "Avg Price Per Case",
            "DC Product UPC",
            "UPC",
            "DC Account Number",
            "DC Product MFC",
          ];
          const upload = async (
            day: string,
            packCount: number,
            qty: number,
            spend: number,
            price: number,
            stores: string[],
            apply: boolean,
          ) => {
            const filePath = path.join(dir, "review.csv");
            const lines = stores.map((store) =>
              [
                "MOOYAH",
                day,
                "Test Distributor",
                "Test dressing",
                store,
                sku,
                packCount,
                "1 GAL",
                "EA",
                spend,
                qty,
                price,
                "01234",
                "01234",
                "001",
                "Test manufacturer",
              ].join(","),
            );
            writeFileSync(
              filePath,
              [headers.join(","), ...lines].join("\n") + "\n",
            );
            return ingestPurchaseUpload(db, {
              filePath,
              fileName: "review.csv",
              apply,
              actorId: "1",
            });
          };
          const pending = async () =>
            (await listPurchaseReviews()).filter((r) => r.sku === sku);
          const cost = async () =>
            (
              await db.query(
                `WITH ${reviewedPurchaseCtes} SELECT store_id, purchase_date::text AS date, pack, round(spend/cases,2)::float8 AS price,status FROM cost_observations WHERE brand_key=$1 AND sku=$2 ORDER BY purchase_date,store_id`,
                ["mooyah", sku],
              )
            ).rows;
          const invoice = await upload(
            "2030-01-01",
            4,
            2,
            24,
            12,
            ["101", "102"],
            true,
          );
          assert.equal(invoice.newRows, 2);
          const [first] = await pending();
          assert.equal(
            (await getInvoiceReviews(invoice.sha256)).items[0]?.id,
            first.id,
          );
          await setInvoiceWarningIgnored(invoice.sha256, first.id, true, 1);
          const afterIgnore = await getInvoiceReviews(invoice.sha256);
          assert.equal(afterIgnore.items.length, 0);
          assert.equal(afterIgnore.ignored[0]?.id, first.id);
          await setInvoiceWarningIgnored(invoice.sha256, first.id, false, 1);
          assert.equal(
            (await getInvoiceReviews(invoice.sha256)).items[0]?.id,
            first.id,
          );
          assert.deepEqual(
            [first.count, first.stores, first.ingredientIds.length],
            [2, 2, 0],
          );
          const answer = {
            invoice: invoice.sha256,
            id: first.id,
            supplier: first.supplier,
            sku,
            ingredientId: ingredient,
            unitsPerCase: 4,
            size: 1,
            unit: "GAL",
            basis: "items" as const,
          };
          await assert.rejects(
            approvePurchaseFormat({ ...answer, ingredientId: undefined }, 1),
          );
          await approvePurchaseFormat(answer, 1);
          await approvePurchaseFormat(answer, 1);
          assert.equal((await pending()).length, 0);
          assert.deepEqual(
            (await cost()).map((r) => r.price),
            [48, 48],
          );
          assert.equal(
            (await upload("2030-01-02", 4, 1, 14, 14, ["101"], false))
              .eligibleCount,
            1,
          );
          assert.equal(
            (await upload("2030-01-02", 4, 1, 14, 14, ["101"], true))
              .eligibleCount,
            1,
          );
          assert.equal(
            (await upload("2030-01-02", 4, 1, 14, 14, ["101"], true)).status,
            "already_imported",
          );
          assert.equal((await cost()).at(-1).price, 56);
          assert.equal((await pending()).length, 0);
          const changedInvoice = await upload(
            "2030-01-03",
            8,
            1,
            15,
            15,
            ["102"],
            true,
          );
          assert.equal(changedInvoice.eligibleCount, 0);
          const [changed] = await pending();
          assert.notEqual(changed.id, first.id);
          assert.deepEqual(changed.ingredientIds, [ingredient]);
          await assert.rejects(
            approvePurchaseFormat(
              { ...answer, id: changed.id, unitsPerCase: 8 },
              1,
            ),
          );
          await approvePurchaseFormat(
            {
              ...answer,
              invoice: changedInvoice.sha256,
              id: changed.id,
              unitsPerCase: 8,
              ingredientId: undefined,
            },
            1,
          );
          assert.equal((await cost()).at(-1).price, 120);
          const productId = changed.productId!;
          const history = await getCatalogPurchaseHistory("mooyah", productId);
          const changedSeries = history.priceHistory.find(
            (s) => s.pack === "8 x 1 GAL",
          );
          assert.equal(Number(changedSeries?.points[0]?.price), 120);
          assert.equal(changedSeries?.changedReviewedPack, true);
          await db.query(
            "UPDATE recipe_catalog.ingredient_products SET source_data=jsonb_set(source_data,'{links}',$1::jsonb) WHERE ingredient_id=$2 AND product_id=$3",
            [
              JSON.stringify([
                { costingPack: "1 x 3 LB", conversionReason: "Old case yield" },
              ]),
              ingredient,
              productId,
            ],
          );
          const ctx = await loadRecipePriceContext(
            "mooyah",
            undefined,
            undefined,
            { childIds: [], ingredientIds: [ingredient] },
          );
          assert.ok(ctx);
          const recipePurchases = ctx.purchases.filter(
            (row) => row.product_id === productId,
          );
          assert.equal(
            recipePurchases.find((row) => row.pack === "4 x 1 GAL")
              ?.costing_pack,
            "1 x 3 LB",
          );
          const changedPurchase = recipePurchases.find(
            (row) => row.pack === "8 x 1 GAL",
          );
          assert.ok(changedPurchase);
          assert.equal(changedPurchase.costing_pack, null);
          assert.equal(
            Number(changedPurchase.spend) / Number(changedPurchase.cases),
            120,
          );
          assert.equal(
            (await upload("2030-01-04", 8, 2, 20, 15, ["102"], true))
              .eligibleCount,
            0,
          );
          assert.equal((await cost()).at(-1).status, "price_not_reconciled");
          assert.equal((await pending())[0].basis, "items");
          assert.equal(
            (await upload("2030-01-05", 8, -1, -15, 15, ["102"], true))
              .eligibleCount,
            0,
          );
          assert.equal((await pending())[0].count, 1);
        },
      );
      // Saved definitions still resolve even when a workbook import supersedes the source.
      await db.query(
        "UPDATE recipe_catalog.imports SET status='superseded' WHERE id=$1",
        [imp],
      );
      assert.equal(
        (await getRecipeEditor(prep, date))?.definition.lines[0].unit,
        "oz",
      );
      assert.ok(
        (await getRecipeEditor(prep, date))?.impact.some(
          (r) => r.recipeId === copy.recipeId,
        ),
      );
      await db.query(
        "UPDATE recipe_catalog.recipe_components SET retired_at=now() WHERE recipe_id=$1",
        [prep],
      );
      assert.deepEqual(
        (await getRecipeEditor(prep, date))?.importedAmounts,
        importedAmounts,
      );
      // A workbook row reused for another target supplies no measure for the old line.
      await db.query(
        "UPDATE recipe_catalog.recipe_components SET ingredient_id=NULL,sub_recipe_id=$2 WHERE recipe_id=$1",
        [prep, drink],
      );
      assert.deepEqual(
        (await getRecipeEditor(prep, date))?.importedAmounts,
        [],
      );
    } finally {
      await db.end();
      if (started) ctl(["-m", "immediate", "-w", "stop"]);
      rmSync(dir, { recursive: true, force: true });
      rmSync(socket, { recursive: true, force: true });
    }
  },
);
