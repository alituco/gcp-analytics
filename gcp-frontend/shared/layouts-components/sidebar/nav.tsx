const Dashboardicon = (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    className="w-6 h-6 side-menu__icon"
    fill="none"
    viewBox="0 0 24 24"
    strokeWidth="1.5"
    stroke="currentColor"
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="m2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25"
    ></path>
  </svg>
);
const Erroricon = (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    className="w-6 h-6 side-menu__icon"
    fill="none"
    viewBox="0 0 24 24"
    strokeWidth="1.5"
    stroke="currentColor"
  >
    {" "}
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"
    ></path>{" "}
  </svg>
);
const ValidationIcon = (
  <i className="ri-shield-check-line side-menu__icon" aria-hidden="true" />
);
const NestedmenuIcon = (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    className="w-6 h-6 side-menu__icon"
    fill="none"
    viewBox="0 0 24 24"
    strokeWidth="1.5"
    stroke="currentColor"
  >
    {" "}
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 0 1-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 0 1 1.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-8.876a9.06 9.06 0 0 0-1.5-.124H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 0 1-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H9.75"
    ></path>{" "}
  </svg>
);
export const MENUITEMS: any = [
  {
    menutitle: "MAIN",
  },

  {
    moduleId: "reciprofity-recipes",
    path: "/app/analytics/reciprofity-recipes",
    type: "link",
    active: false,
    selected: false,
    title: "Recipe Viewer",
    requiredCapability: "mooyah.recipes.manage",
    icon: (
      <i className="ri-book-open-line side-menu__icon" aria-hidden="true" />
    ),
  },

  {
    title: "Dashboards",
    icon: Dashboardicon,
    type: "sub",
    active: false,
    children: [
      {
        moduleId: "daily-sales",
        path: "/app/analytics/daily-sales",
        type: "link",
        active: false,
        selected: false,
        title: "Daily Sales",
      },
      {
        moduleId: "weekly-sales",
        path: "/app/analytics/weekly-sales",
        type: "link",
        active: false,
        selected: false,
        title: "Weekly Sales",
      },
      {
        moduleId: "export-data",
        path: "/app/analytics/export-data",
        type: "link",
        active: false,
        selected: false,
        title: "Export Data",
      },
      {
        moduleId: "dunn-historical-checks",
        path: "/app/analytics/dunn-historical-checks",
        type: "link",
        active: false,
        selected: false,
        title: "Dunn QU Checks",
      },
      {
        moduleId: "dunn-hot-cold-analysis",
        path: "/app/analytics/dunn-hot-cold-analysis",
        type: "link",
        active: false,
        selected: false,
        title: "Dunn Hot / Cold",
      },
      {
        moduleId: "hourly-sales",
        path: "/app/analytics/hourly-sales",
        title: "Hourly Sales",
        type: "link",
        active: false,
        selected: false,
      },
      {
        moduleId: "dbac-sales",
        path: "/app/analytics/shopify-sales",
        title: "Shopify Sales",
        type: "link",
        active: false,
        selected: false,
      },
      {
        path: "/app/analytics",
        type: "link",
        active: false,
        selected: false,
        title: "All Analytics",
      },
    ],
  },
  {
    menutitle: "ADMIN TOOLS",
    requiredAnyCapabilities: ["data_validation.admin", "itrade.import"],
  },
  {
    moduleId: "data-validation",
    path: "/admin/data-validation",
    type: "link",
    active: false,
    selected: false,
    title: "Data Validation",
    icon: ValidationIcon,
    requiredCapability: "data_validation.admin",
  },
  {
    moduleId: "itrade-imports",
    path: "/admin/itrade-imports",
    title: "iTrade Imports",
    type: "link",
    icon: (
      <i className="ri-file-upload-line side-menu__icon" aria-hidden="true" />
    ),
    active: false,
    selected: false,
  },
  {
    moduleId: "ezcater-connection",
    path: "/admin/ezcater-connection",
    title: "ezCater Connection",
    type: "link",
    icon: <i className="ri-plug-line side-menu__icon" />,
    active: false,
    selected: false,
  },
  {
    title: "Beta Features",
    type: "sub",
    icon: <i className="ri-flask-line side-menu__icon" />,
    active: false,
    children: [
      {
        moduleId: "item-sales",
        path: "/app/analytics/item-sales",
        title: "Dunn Item Sales · Beta",
        type: "link",
        active: false,
        selected: false,
      },
      {
        moduleId: "ezcater-overview",
        path: "/app/analytics/ezcater-overview",
        title: "ezCater Overview · Beta",
        type: "link",
        active: false,
        selected: false,
      },
      {
        moduleId: "cogs-items",
        path: "/app/analytics/cogs-items",
        title: "COGS Item Pricing · Beta",
        type: "link",
        active: false,
        selected: false,
      },
    ],
  },
];
