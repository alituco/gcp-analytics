import { ActingAccountBoundary } from "@/src/features/accountSwitching/AccountSwitching";
import "../styles/globals.scss";
import ContentLayout from "@/shared/layouts-components/layout/content-layout";
import Authenticationlayout from "@/shared/layouts-components/layout/authentication-layout";
import type { AppPageComponent } from "@/src/lib/pages/createAuthenticatedPage";
import type { AppProps } from "next/app";
import { AuthAvailabilityNotice } from "@/src/lib/auth/AuthAvailabilityNotice";
import Head from "next/head";
import { Poppins } from "next/font/google";
import type { ComponentType, ReactNode } from "react";

const appFont = Poppins({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
  display: "swap",
  fallback: ["Segoe UI", "Helvetica Neue", "Arial", "sans-serif"],
});

const layouts: Record<
  NonNullable<AppPageComponent["layout"]>,
  ComponentType<{ children: ReactNode }>
> = {
  ContentLayout,
  Authenticationlayout,
};

type AppPropsWithLayout = AppProps & {
  Component: AppProps["Component"] & AppPageComponent;
};

function PlainLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

function MyApp({ Component, pageProps }: AppPropsWithLayout) {
  const Layout = Component.layout ? layouts[Component.layout] : PlainLayout;

  return (
    <>
      <Head>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover"
        />
      </Head>
      <div className={appFont.className}>
        <AuthAvailabilityNotice />
        <ActingAccountBoundary>
          <Layout>
            <Component {...pageProps} />
          </Layout>
        </ActingAccountBoundary>
      </div>
    </>
  );
}

export default MyApp;
