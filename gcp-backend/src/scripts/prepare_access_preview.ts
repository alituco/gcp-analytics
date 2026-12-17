import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import bcrypt from "bcrypt";
import { ACCESS_MANIFEST } from "../services/accessV2/manifest";
import {
  createAccessTestPool,
  createIsolatedAccessTestDatabase,
} from "../services/accessV2/databaseTestSupport";

// Entirely synthetic. This script never imports app/config/env or reads .env.
export const ACCESS_PREVIEW_PASSWORD = "AccessPreview!2026";
export async function prepareAccessPreview(
  options: { frontendPort?: number; backendPort?: number } = {},
): Promise<{
  filename: string;
  cleanup: () => Promise<void>;
}> {
  assert.equal(
    process.env.ACCESS_PREVIEW_ALLOW_SETUP,
    "synthetic-local-preview",
  );
  const frontendPort = options.frontendPort ?? 3040;
  const backendPort = options.backendPort ?? 4041;
  assert(
    (frontendPort === 3040 && backendPort === 4041) ||
      (frontendPort === 3046 && backendPort === 4046),
    "Unsupported synthetic preview ports",
  );
  const isolated = await createIsolatedAccessTestDatabase("preview");
  const db = createAccessTestPool(isolated.databaseUrl);
  let completed = false;
  try {
    const hash = await bcrypt.hash(ACCESS_PREVIEW_PASSWORD, 10);
    const names = [
      "platform",
      "corporate",
      "owner",
      "admin",
      "viewer",
      "accountant",
      "elizabeth",
      "weeklyonly",
      "noaccess",
      "manager",
      "mixedbrands",
      "ridgeall",
      "ridgeselected",
      "franchiseeplatform",
      // Keep recipe browser tests within the per-account login budget.
      "recipepreview",
    ];
    const users: Record<string, number> = {};
    for (const name of names) {
      const result = await db.query(
        "INSERT INTO public.users(email,password_hash,role,auth_policy) VALUES($1,$2,'viewer','legacy') RETURNING id",
        [`${name}@access-preview.example.invalid`, hash],
      );
      users[name] = Number(result.rows[0].id);
      await db.query(
        "INSERT INTO public.authorization_rollout_state(user_id,state) VALUES($1,'v2_enforced')",
        [users[name]],
      );
    }
    await db.query(
      "INSERT INTO public.platform_admin_assignments(user_id,is_active) VALUES($1,true),($2,true),($3,true)",
      [users.platform, users.franchiseeplatform, users.recipepreview],
    );
    const legacy = (
      await db.query(
        "INSERT INTO public.franchisees(name) VALUES('Preview Valley Restaurants'),('Preview Lake Restaurants'),('Preview Coffee Group') RETURNING id,name",
      )
    ).rows;
    const organizations: string[] = [];
    for (const row of legacy)
      organizations.push(
        (
          await db.query(
            "INSERT INTO public.access_organizations(name,legacy_franchisee_id) VALUES($1,$2) RETURNING id",
            [row.name, row.id],
          )
        ).rows[0].id,
      );
    const stores = (
      await db.query(
        `INSERT INTO public.stores(store_key,brand_key,display_name,owner_franchisee_id)
      VALUES('9001','rusty_taco','Preview Valley Central',$1),('9002','rusty_taco','Preview Valley North',$1),
        ('9003','rusty_taco','Preview Lake West',$2),('9001','dunn_brothers','Preview Coffee Central',$3),('9002','dunn_brothers','Preview Coffee East',$3) RETURNING id`,
        [legacy[0].id, legacy[1].id, legacy[2].id],
      )
    ).rows.map((row) => Number(row.id));
    // Daily/Hourly selectors use the report checklist in addition to permissions.
    // Keep that exact path realistic, with every delivery path disabled.
    await db.query(`
      CREATE TABLE public.report_delivery_configs (
        id bigserial PRIMARY KEY, brand_key text NOT NULL, report_key text NOT NULL,
        is_active boolean NOT NULL DEFAULT true,
        store_mode text NOT NULL CHECK (store_mode IN ('include','exclude')),
        schedule_enabled boolean NOT NULL DEFAULT false,
        schedule_cron text, schedule_frequency text NOT NULL DEFAULT 'daily',
        schedule_day_of_week integer, schedule_day_of_month integer,
        schedule_time_local text NOT NULL DEFAULT '04:00',
        schedule_timezone text NOT NULL DEFAULT 'America/Los_Angeles',
        manual_send_enabled boolean NOT NULL DEFAULT false,
        email_subject_template text, email_body_template text,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(brand_key,report_key)
      );
      CREATE TABLE public.report_delivery_selected_stores (
        config_id bigint NOT NULL REFERENCES public.report_delivery_configs(id) ON DELETE CASCADE,
        store_id_num integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(config_id,store_id_num)
      );
      CREATE TABLE public.report_delivery_recipients (
        config_id bigint NOT NULL REFERENCES public.report_delivery_configs(id) ON DELETE CASCADE,
        email text NOT NULL, is_active boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(config_id,email)
      );
      INSERT INTO public.report_delivery_configs(brand_key,report_key,store_mode,schedule_enabled,manual_send_enabled)
        VALUES('rusty_taco','plum_daily_sales','include',false,false);
      INSERT INTO public.report_delivery_selected_stores(config_id,store_id_num)
        SELECT config.id,store.store_key::integer
        FROM public.report_delivery_configs config CROSS JOIN public.stores store
        WHERE config.brand_key='rusty_taco' AND config.report_key='plum_daily_sales'
          AND store.brand_key='rusty_taco';
    `);
    const checklist = (
      await db.query(`
      SELECT config.schedule_enabled,config.manual_send_enabled,
        ARRAY(SELECT selected.store_id_num FROM public.report_delivery_selected_stores selected
          WHERE selected.config_id=config.id ORDER BY selected.store_id_num) AS store_ids,
        (SELECT count(*)::integer FROM public.report_delivery_recipients) AS recipient_count
      FROM public.report_delivery_configs config
      WHERE config.brand_key='rusty_taco' AND config.report_key='plum_daily_sales'
    `)
    ).rows;
    assert.deepEqual(checklist, [
      {
        schedule_enabled: false,
        manual_send_enabled: false,
        store_ids: [9001, 9002, 9003],
        recipient_count: 0,
      },
    ]);
    for (const [index, storeId] of stores.entries()) {
      const org =
        index < 2
          ? organizations[0]
          : index === 2
            ? organizations[1]
            : organizations[2];
      await db.query(
        "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,is_current,evidence) VALUES($1,$2,'2024-01-01',true,'Synthetic preview record, not real ownership')",
        [storeId, org],
      );
    }
    await db.query(
      "INSERT INTO public.store_ownership_periods(store_id,organization_id,start_business_date,end_business_date,evidence) VALUES($1,$2,'2020-01-01','2024-01-01','Synthetic former ownership')",
      [stores[1], organizations[1]],
    );
    for (const brand of ["rusty_taco", "dunn_brothers"]) {
      const modules = [
        "daily-sales",
        "weekly-sales",
        "hourly-sales",
        ...(brand === "dunn_brothers" ? ["dunn-hot-cold-analysis"] : []),
      ];
      for (const module of modules)
        await db.query(
          "INSERT INTO public.brand_module_approvals(brand_key,module_id,enabled) VALUES($1,$2,true)",
          [brand, module],
        );
    }
    for (const [name, role, organization] of [
      ["owner", "owner", organizations[0]],
      ["admin", "admin", organizations[0]],
      ["manager", "admin", organizations[0]],
      ["manager", "owner", organizations[1]],
    ]) {
      await db.query(
        "INSERT INTO public.organization_memberships(user_id,organization_id,role,store_mode,module_mode) VALUES($1,$2,$3,'all_eligible','all_approved')",
        [users[name], organization, role],
      );
    }
    for (const [name, org, store, modules] of [
      ["viewer", organizations[0], stores[0], ["daily-sales"]],
      ["weeklyonly", organizations[0], stores[0], ["weekly-sales"]],
      ["mixedbrands", organizations[0], stores[0], ["daily-sales"]],
      ["mixedbrands", organizations[2], stores[3], ["weekly-sales"]],
      ["owner", organizations[1], stores[2], ["daily-sales"]],
      ["accountant", organizations[0], stores[0], ["daily-sales"]],
      [
        "accountant",
        organizations[1],
        stores[2],
        ["daily-sales", "weekly-sales"],
      ],
    ] as [string, string, number, string[]][]) {
      const membership = (
        await db.query(
          "INSERT INTO public.organization_memberships(user_id,organization_id,role) VALUES($1,$2,'viewer') RETURNING id",
          [users[name], org],
        )
      ).rows[0].id;
      await db.query(
        "INSERT INTO public.membership_store_selections VALUES($1,$2)",
        [membership, store],
      );
      for (const module of modules)
        await db.query(
          "INSERT INTO public.membership_module_selections VALUES($1,$2)",
          [membership, module],
        );
    }
    for (const name of ["corporate", "elizabeth"]) {
      const profile = (
        await db.query(
          "INSERT INTO public.staff_access_profiles(user_id,profile_kind,brand_mode) VALUES($1,$2,$3) RETURNING id",
          [
            users[name],
            name === "corporate" ? "corporate_viewer" : "custom_staff",
            name === "corporate" ? "all" : "selected",
          ],
        )
      ).rows[0].id;
      if (name === "elizabeth")
        await db.query(
          "INSERT INTO public.staff_brand_selections VALUES($1,'dunn_brothers')",
          [profile],
        );
      const modules =
        name === "corporate"
          ? Object.entries(ACCESS_MANIFEST)
              .filter(([, module]) => module.corporateEligible)
              .map(([id]) => id)
          : [
              "daily-sales",
              "weekly-sales",
              "hourly-sales",
              "dunn-hot-cold-analysis",
            ];
      for (const module of modules)
        for (const action of ["read", "export"])
          await db.query(
            "INSERT INTO public.staff_module_grants VALUES($1,$2,$3)",
            [profile, module, action],
          );
      await db.query(
        "INSERT INTO public.dbac_access_grants(user_id,access_level) VALUES($1,$2)",
        [users[name], name === "corporate" ? "read" : "manage"],
      );
    }
    // Existing source records without access metadata exercise the ordinary
    // franchisee onboarding path. No ownership ledger or profile is pre-created
    // for Ridge; the UI must discover its assigned store without a setup write.
    const ridge = Number(
      (
        await db.query(
          "INSERT INTO public.franchisees(name) VALUES('Preview Ridge Restaurants') RETURNING id",
        )
      ).rows[0].id,
    );
    const shared = Number(
      (
        await db.query(
          "INSERT INTO public.franchisees(name) VALUES('Preview Shared Reports') RETURNING id",
        )
      ).rows[0].id,
    );
    const inactive = Number(
      (
        await db.query(
          "INSERT INTO public.franchisees(name,is_active) VALUES('Preview Inactive Franchisee',false) RETURNING id",
        )
      ).rows[0].id,
    );
    await db.query(
      "INSERT INTO public.franchisees(name) VALUES('Preview Transfer Destination')",
    );
    await db.query(
      "INSERT INTO public.franchisee_store_access(franchisee_id,store_id) VALUES($1,$2)",
      [shared, stores[0]],
    );
    await db.query(
      `INSERT INTO public.stores(store_key,brand_key,display_name,owner_franchisee_id)
      VALUES('9004','rusty_taco','Preview Ridge Central',$1),('9006','rusty_taco','Preview Inactive Store',$2)`,
      [ridge, inactive],
    );
    await db.query(`INSERT INTO public.report_delivery_selected_stores(config_id,store_id_num)
      SELECT id,9004 FROM public.report_delivery_configs WHERE brand_key='rusty_taco' AND report_key='plum_daily_sales'`);
    const reviewed = (
      await db.query(
        "INSERT INTO public.franchisees(name) VALUES('Preview Reviewed Empty') RETURNING id",
      )
    ).rows[0].id;
    await db.query(
      "INSERT INTO public.access_organizations(name,legacy_franchisee_id) VALUES('Preview Reviewed Empty',$1)",
      [reviewed],
    );
    const directory = await mkdtemp("/tmp/gcp-access-preview-");
    await chmod(directory, 0o700);
    const filename = path.join(directory, "runtime.json");
    await writeFile(
      filename,
      JSON.stringify(
        {
          kind: "synthetic-access-preview",
          databaseUrl: isolated.databaseUrl,
          frontendOrigin: `http://localhost:${frontendPort}`,
          port: backendPort,
          cookieName: "gcp_access_preview",
          jwtSecret: randomBytes(48).toString("base64url"),
          password: ACCESS_PREVIEW_PASSWORD,
          accounts: names.map((name) => ({
            name,
            email: `${name}@access-preview.example.invalid`,
            userId: users[name],
          })),
          organizations,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    completed = true;
    return { filename, cleanup: isolated.cleanup };
  } finally {
    await db.end();
    if (!completed) await isolated.cleanup();
  }
}

if (require.main === module) {
  prepareAccessPreview()
    .then(({ filename }) => {
      process.stdout.write(
        `Synthetic access preview ready: ${filename}\nFrontend: http://localhost:3040\nAccounts: platform, corporate, owner, admin, viewer, accountant, elizabeth, weeklyonly, noaccess, manager, mixedbrands, ridgeall, ridgeselected, franchiseeplatform, recipepreview @access-preview.example.invalid\nSynthetic password: ${ACCESS_PREVIEW_PASSWORD}\n`,
      );
    })
    .catch(() => {
      process.stderr.write(
        "Synthetic preview setup failed; no production configuration was read.\n",
      );
      process.exitCode = 1;
    });
}
