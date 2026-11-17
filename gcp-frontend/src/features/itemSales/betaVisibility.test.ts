import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { filterMenuItemsForAccess } from "@/shared/layouts-components/sidebar/navAccess";
import type { ModuleAccessContext } from "@/src/lib/auth/moduleAccess";

// Keep the real pages, navigation and authorization rules. Node only needs
// loaders for static assets and a supplied authenticated session/router.
require.extensions[".css"] = (module) => {
  module.exports = {};
};
require.extensions[".ico"] = (module) => {
  module.exports = { src: "/favicon.ico" };
};
(globalThis as typeof globalThis & { React: typeof React }).React = React;
process.env.NEXT_PUBLIC_RELEASE_CHANNEL = "production";

let context: ModuleAccessContext = {
  role: "viewer",
  accessProfile: "standard",
  accessibleBrands: ["dunn_brothers"],
  capabilities: ["analytics.read"],
  selectedBrand: "dunn_brothers",
  releaseChannel: "production",
};
const authPath = require.resolve("../../lib/auth/useRequireAuth");
require(authPath);
require.cache[authPath]!.exports = {
  useRequireAuth: () => ({
    checking: false,
    user: { role: context.role, accessProfile: context.accessProfile },
    accessibleBrands: context.accessibleBrands,
    capabilities: context.capabilities,
    selectedBrand: context.selectedBrand,
  }),
};
const routerPath = require.resolve("next/router");
const router = require(routerPath);
require.cache[routerPath]!.exports = {
  ...router,
  useRouter: () => ({
    isReady: true,
    pathname: "/app/analytics",
    query: {},
    replace: () => Promise.resolve(true),
  }),
};
const { default: AnalyticsHome } = require("../../../pages/app/analytics");
const {
  default: ItemSalesPage,
} = require("../../../pages/app/analytics/item-sales");
const { MENUITEMS } = require("../../../shared/layouts-components/sidebar/nav");

const itemSalesLinks = (html: string) =>
  [...html.matchAll(/href="\/app\/analytics\/item-sales"/g)].length;

test("Dunn viewers see Item Sales once as a beta report on home and under Beta in the sidebar", () => {
  const html = renderToStaticMarkup(React.createElement(AnalyticsHome));
  const sections = html.match(/<section\b[\s\S]*?<\/section>/g) ?? [];
  const reports = sections.find((section) =>
    section.includes('aria-label="Reports"'),
  );
  assert.ok(reports);
  assert.equal(itemSalesLinks(reports), 1);
  const itemSalesCard = reports.match(
    /<a\b[^>]*href="\/app\/analytics\/item-sales"[\s\S]*?<\/a>/,
  )?.[0];
  assert.ok(itemSalesCard);
  assert.match(itemSalesCard, />Beta<\/span>/);
  assert.doesNotMatch(itemSalesCard, />Admin<\/span>/);
  assert.equal(itemSalesLinks(html), 1);
  assert.doesNotMatch(html, /Admin preview\./);
  for (const adminHref of ["ezcater-overview", "cogs-items"])
    assert.ok(!html.includes(`href="/app/analytics/${adminHref}"`));

  const menu = filterMenuItemsForAccess(MENUITEMS, context);
  const betaMenu = menu.find((item) => item.title === "Beta Features");
  assert.deepEqual(
    betaMenu?.children?.map((item) => item.moduleId),
    ["item-sales"],
  );
  assert.ok(
    !menu
      .find((item) => item.title === "Dashboards")
      ?.children?.some((item) => item.moduleId === "item-sales"),
  );
});

test("the direct Item Sales page offers only Dunn even for a multi-brand user", () => {
  context = {
    ...context,
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    selectedBrand: "rusty_taco",
  };
  const html = renderToStaticMarkup(React.createElement(ItemSalesPage));
  assert.match(html, /<h1>Item Sales<\/h1>/);
  assert.match(html, />Beta<\/span>/);
  assert.match(
    html,
    /<option value="dunn_brothers" selected="">Dunn Brothers<\/option>/,
  );
  assert.doesNotMatch(html, /<option value="rusty_taco"/);
});

test("Rusty-only and restricted reporting viewers cannot render the Item Sales page", () => {
  for (const override of [
    { accessibleBrands: ["rusty_taco"], selectedBrand: "rusty_taco" },
    { accessibleBrands: ["dunn_brothers"], accessProfile: "dbac_reporting" },
    { accessibleBrands: ["dunn_brothers"], capabilities: [] },
  ]) {
    context = {
      ...context,
      accessProfile: "standard",
      capabilities: ["analytics.read"],
      ...override,
    };
    assert.equal(renderToStaticMarkup(React.createElement(ItemSalesPage)), "");
    const menu = filterMenuItemsForAccess(MENUITEMS, context);
    assert.ok(!menu.some((item) => item.title === "Beta Features"));
    assert.equal(
      itemSalesLinks(renderToStaticMarkup(React.createElement(AnalyticsHome))),
      0,
    );
  }
});

test("admins retain existing beta tools and development tools stay separate", () => {
  context = {
    role: "admin",
    accessProfile: "standard",
    accessibleBrands: ["rusty_taco", "dunn_brothers"],
    capabilities: ["analytics.read"],
    selectedBrand: "dunn_brothers",
    releaseChannel: "production",
  };
  const menu = filterMenuItemsForAccess(MENUITEMS, context);
  assert.deepEqual(
    menu
      .find((item) => item.title === "Beta Features")
      ?.children?.map((item) => item.moduleId),
    ["item-sales", "ezcater-overview", "cogs-items"],
  );
  const html = renderToStaticMarkup(React.createElement(AnalyticsHome));
  const sections = html.match(/<section\b[\s\S]*?<\/section>/g) ?? [];
  const reports = sections.find((section) =>
    section.includes('aria-label="Reports"'),
  );
  const adminTools = sections.find((section) =>
    section.includes('aria-label="Admin tools"'),
  );
  assert.ok(reports);
  assert.ok(adminTools);
  assert.equal(itemSalesLinks(reports), 1);
  assert.equal(itemSalesLinks(adminTools), 0);
  for (const slug of ["ezcater-overview", "cogs-items"])
    assert.ok(adminTools.includes(`href="/app/analytics/${slug}"`));
  for (const slug of ["item-sales", "ezcater-overview", "cogs-items"])
    assert.equal(
      [...html.matchAll(new RegExp(`href="/app/analytics/${slug}"`, "g"))]
        .length,
      1,
    );
  for (const slug of ["net-sales", "annual-sales", "leaderboard"])
    assert.ok(!html.includes(`href="/app/analytics/${slug}"`));
});
