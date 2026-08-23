import { runAthenaQuery } from "../athena/athena.service";

type DunnLtoExportRow = {
  business_date: string | null;
  store_id: string | null;
  item_id: string | null;
  item_name: string | null;
  quantity: string | null;
  net_sales: string | null;
};

export const DUNN_LTO_CAMPAIGNS = ["summer_2026", "fall_2026"] as const;

export type DunnLtoCampaign = (typeof DUNN_LTO_CAMPAIGNS)[number];

type DunnLtoItemDefinition = readonly [
  itemId: string,
  buttonName: string,
  itemName: string,
];

type DunnLtoCampaignDefinition = {
  filenamePrefix: string;
  items: readonly DunnLtoItemDefinition[];
  minDate: string;
};

const DUNN_SUMMER_2026_ITEMS: readonly DunnLtoItemDefinition[] = [
  [
    "6714",
    "SButterflyCitrusSpritz",
    "S Refresher Shaken Butterfly Citrus Spritz",
  ],
  [
    "6715",
    "MButterflyCitrusSpritz",
    "M Refresher Shaken Butterfly Citrus Spritz",
  ],
  [
    "6713",
    "LButterflyCitrusSpritz",
    "L Refresher Shaken Butterfly Citrus Spritz",
  ],
  [
    "6716",
    "XLButterflyCitrusSpritz",
    "XL Refresher Shaken Butterfly Citrus Spritz",
  ],
  ["6720", "SButterscotchBarrelFizz", "S Dirty Butterscotch Barrel Fizz"],
  ["6721", "MButterscotchBarrelFizz", "M Dirty Butterscotch Barrel Fizz"],
  ["6719", "LButterscotchBarrelFizz", "L Dirty Butterscotch Barrel Fizz"],
  ["6722", "XLButterscotchBarrelFizz", "XL Dirty Butterscotch Barrel Fizz"],
  ["6708", "SEspressotini", "S Shaken Espresso Espressotini"],
  ["6709", "MEspressotini", "M Shaken Espresso Espressotini"],
  ["6707", "LEspressotini", "L Shaken Espresso Espressotini"],
  ["6710", "XLEspressotini", "XL Shaken Espresso Espressotini"],
  ["6723", "NewYorkSwirl", "Coffee Cake New York Swirl"],
  ["3952", "CinnamonTwist", "Cinnamon Twist"],
];

// These are the exact item_id + button_name pairs observed in the Dunn webhook
// and approved for the Fall workbook. Multiple POS aliases intentionally roll
// up to one workbook item. Unobserved workbook IDs stay out of the whitelist
// until their exact POS button names can be confirmed.
const DUNN_FALL_2026_ITEMS: readonly DunnLtoItemDefinition[] = [
  ["6771", "MDirtySodaCaramelApple", "M Dirty Soda Caramel Apple"],
  ["6770", "LDirtySodaCaramelApple", "L Dirty Soda Caramel Apple"],
  ["6773", "XLDirtySodaCaramelApple", "XL Dirty Soda Caramel Apple"],
  ["5183", "SPumpkinPieLatte", "S Latte Pumpkin Pie"],
  ["5184", "MPumpkinPieLatte", "M Latte Pumpkin Pie"],
  ["5182", "LPumpkinPieLatte", "L Latte Pumpkin Pie"],
  ["5185", "XLPumpkinPieLatte", "XL Latte Pumpkin Pie"],
  ["3932", "PumpkinMuffin", "Muffin Pumpkin"],
  ["5668", "SPumpkinPieNirvana", "S Nirvana Pumpkin Pie"],
  ["5667", "LPumpkinPieNirvana", "L Nirvana Pumpkin Pie"],
  ["5669", "XLPumpkinPieNirvana", "XL Nirvana Pumpkin Pie"],
  ["5196", "MPumpkinPieNitroNirvana", "M Nitro Nirvana Pumpkin Pie"],
  [
    "5250",
    "SBrownButterPumpkinShakenColdBrew",
    "S Shaken Brown Butter Pumpkin Cold Brew",
  ],
  [
    "5250",
    "SBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    "S Shaken Brown Butter Pumpkin Cold Brew",
  ],
  [
    "5251",
    "MBrownButterPumpkinShakenColdBrew",
    "M Shaken Brown Butter Pumpkin Cold Brew",
  ],
  [
    "5251",
    "MBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    "M Shaken Brown Butter Pumpkin Cold Brew",
  ],
  [
    "5249",
    "LBrownButterPumpkinShakenColdBrew",
    "L Shaken Brown Butter Pumpkin Cold Brew",
  ],
  [
    "5249",
    "LBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    "L Shaken Brown Butter Pumpkin Cold Brew",
  ],
  [
    "5252",
    "XLBrownButterPumpkinShakenColdBrew",
    "XL Shaken Brown Butter Pumpkin Cold Brew",
  ],
  [
    "6775",
    "ChickenWaffleSandwich",
    "Waffle, Cheddar, Egg, Chicken Sausage Sandwich",
  ],
  [
    "6775",
    "ChickenSausageSandwich",
    "Waffle, Cheddar, Egg, Chicken Sausage Sandwich",
  ],
  ["6822", "1#ElSalvador2026", "1# Beans El Salvador"],
  ["6818", "1/2#ElSalvador2026", "1/2# Beans El Salvador"],
  ["6819", "1/4#ElSalvador2026", "1/4# Beans El Salvador"],
];

const DUNN_LTO_CAMPAIGN_DEFINITIONS: Record<
  DunnLtoCampaign,
  DunnLtoCampaignDefinition
> = {
  summer_2026: {
    filenamePrefix: "Dunn_Brothers_LTO_Daily_Frequency",
    items: DUNN_SUMMER_2026_ITEMS,
    minDate: "2026-06-01",
  },
  fall_2026: {
    filenamePrefix: "Dunn_Brothers_Fall_2026_LTO_Daily_Frequency",
    items: DUNN_FALL_2026_ITEMS,
    minDate: "2026-08-01",
  },
};

export function isDunnLtoCampaign(value: unknown): value is DunnLtoCampaign {
  return DUNN_LTO_CAMPAIGNS.includes(value as DunnLtoCampaign);
}

export function getDunnLtoCampaignDefinition(
  campaign: DunnLtoCampaign,
): DunnLtoCampaignDefinition {
  if (!isDunnLtoCampaign(campaign)) {
    throw new Error("campaign must be summer_2026 or fall_2026");
  }
  return DUNN_LTO_CAMPAIGN_DEFINITIONS[campaign];
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function buildItemValues(items: readonly DunnLtoItemDefinition[]): string {
  return `VALUES\n${items
    .map((item) => `    (${item.map(sqlString).join(", ")})`)
    .join(",\n")}`;
}

const DUNN_CANONICAL_STORE_ID_SQL = `
    CASE
      WHEN trim(p.site_id) = '1601' THEN '160'
      WHEN regexp_like(lower(trim(p.site_id)), '^new[0-9]+$') THEN
        lpad(
          regexp_extract(trim(p.site_id), '([0-9]+)$', 1),
          greatest(
            3,
            length(regexp_extract(trim(p.site_id), '([0-9]+)$', 1))
          ),
          '0'
        )
      WHEN regexp_like(trim(p.site_id), '^[0-9]+$') THEN
        lpad(
          trim(p.site_id),
          greatest(3, length(trim(p.site_id))),
          '0'
        )
      ELSE trim(p.site_id)
    END
`.trim();

function assertYmd(value: string, field: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${field} must use YYYY-MM-DD`);
  }
}

export function buildDunnLtoDailyFrequencySql(input: {
  campaign: DunnLtoCampaign;
  startDate: string;
  endDate: string;
}): string {
  const campaign = getDunnLtoCampaignDefinition(input.campaign);
  assertYmd(input.startDate, "startDate");
  assertYmd(input.endDate, "endDate");
  if (input.startDate > input.endDate) {
    throw new Error("startDate must be on or before endDate");
  }
  if (input.startDate < campaign.minDate) {
    throw new Error(
      `startDate cannot be earlier than ${campaign.minDate} for ${input.campaign}`,
    );
  }

  return `
WITH item_map (item_id, button_name, item_name) AS (
  ${buildItemValues(campaign.items)}
),
normalized_items AS (
  SELECT
    p.*,
    ${DUNN_CANONICAL_STORE_ID_SQL} AS canonical_store_id
  FROM gcp_bronze.plum_items_latest AS p
  WHERE p.restaurant = 'dunn_brothers'
    AND p.check_status = 'Closed'
    AND p.busi_date BETWEEN DATE '${input.startDate}' AND DATE '${input.endDate}'
),
daily AS (
  SELECT
    p.busi_date AS business_date,
    p.canonical_store_id AS store_id,
    m.item_id,
    m.item_name,
    SUM(COALESCE(p.qty, 0)) AS quantity,
    SUM(
      COALESCE(p.amount, 0)
      - COALESCE(
          TRY_CAST(JSON_EXTRACT_SCALAR(p.item_json, '$.ticketDiscount') AS BIGINT),
          0
        )
      - COALESCE(
          TRY_CAST(JSON_EXTRACT_SCALAR(p.item_json, '$.itemDiscount') AS BIGINT),
          0
        )
    ) AS net_sales_cents
  FROM normalized_items AS p
  INNER JOIN item_map AS m
    ON CAST(p.item_id AS varchar) = m.item_id
   AND p.button_name = m.button_name
  GROUP BY
    p.busi_date,
    p.canonical_store_id,
    m.item_id,
    m.item_name
)
SELECT
  CAST(business_date AS varchar) AS business_date,
  store_id,
  item_id,
  item_name,
  CAST(quantity AS varchar) AS quantity,
  CAST(ROUND(net_sales_cents / 100.0, 2) AS varchar) AS net_sales
FROM daily
ORDER BY
  business_date,
  TRY_CAST(store_id AS INTEGER),
  store_id,
  item_id
  `.trim();
}

export const dunnLtoExportTestUtils = {
  canonicalStoreIdSql: DUNN_CANONICAL_STORE_ID_SQL,
  fallItemCount: new Set(DUNN_FALL_2026_ITEMS.map(([itemId]) => itemId)).size,
  fallPairCount: DUNN_FALL_2026_ITEMS.length,
  summerPairCount: DUNN_SUMMER_2026_ITEMS.length,
};

function csvCell(value: string | null): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function rowsToCsv(rows: DunnLtoExportRow[]): string {
  const header = "business_date,store_id,item_id,item_name,quantity,net_sales";
  const lines = rows.map((row) =>
    [
      row.business_date,
      row.store_id,
      row.item_id,
      row.item_name,
      row.quantity,
      row.net_sales,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header, ...lines].join("\n");
}

export async function buildDunnLtoDailyFrequencyCsv(input: {
  campaign: DunnLtoCampaign;
  startDate: string;
  endDate: string;
}): Promise<{ csv: string; rowCount: number }> {
  const rows = (await runAthenaQuery(
    buildDunnLtoDailyFrequencySql(input),
  )) as DunnLtoExportRow[];

  return {
    csv: rowsToCsv(rows),
    rowCount: rows.length,
  };
}
