This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/pages/api-reference/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

### Analytics release channel

Analytics module access is defined per brand in
`src/config/analyticsRegistry.ts`. Local development defaults to the
`development` channel, while production builds default to `production`.
Staging deployments should set:

```bash
NEXT_PUBLIC_RELEASE_CHANNEL=staging
```

Production only exposes modules with brand stage `ready`. A module with stage `beta` can be
previewed in production by users granted the backend `features.preview`
capability through `AUTH_FEATURE_PREVIEW_EMAILS`. Admin status alone does not
grant access to that stage. The separate `beta: true` registry flag places an
admin-only module under **Beta Features**; those with stage `ready` are available
to authorized administrators in production, without a preview capability.

### Shopify Sales

The Shopify Sales overview and item comparisons appear under **Analytics → Beta Features**
for administrators with Dunn access and `analytics.read`, at
`/app/analytics/shopify-sales` in development, staging and production; existing
`/app/analytics/dbac-sales` links still work. Dunn Brothers is currently the only
available brand. The page reads the existing Shopify serving tables in Neon.
Financial totals use dated sales activity, with sales reversals already included
in net sales. Missing or stale financial history remains visibly unavailable;
order counts still describe orders placed in the selected dates.
See [the feature guide](src/features/dbacSales/README.md)
for metric definitions, source metadata setup and validation.

You can start editing the page by modifying `pages/index.tsx`. The page auto-updates as you edit the file.

[API routes](https://nextjs.org/docs/pages/building-your-application/routing/api-routes) can be accessed on [http://localhost:3000/api/hello](http://localhost:3000/api/hello). This endpoint can be edited in `pages/api/hello.ts`.

The `pages/api` directory is mapped to `/api/*`. Files in this directory are treated as [API routes](https://nextjs.org/docs/pages/building-your-application/routing/api-routes) instead of React pages.

This project uses [`next/font`](https://nextjs.org/docs/pages/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn-pages-router) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/pages/building-your-application/deploying) for more details.
