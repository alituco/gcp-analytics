import "../styles/globals.scss";
import ContentLayout from "@/shared/layouts-components/layout/content-layout";
import Authenticationlayout from "@/shared/layouts-components/layout/authentication-layout";
import Head from "next/head";
import { Poppins } from "next/font/google";

const appFont = Poppins({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
  display: "swap",
  fallback: ["Segoe UI", "Helvetica Neue", "Arial", "sans-serif"],
});

const layouts: any = {
  ContentLayout: ContentLayout,
  Authenticationlayout: Authenticationlayout,
};
function MyApp({ Component, pageProps }: any) {
  const Layout =
    layouts[Component.layout] ||
    ((pageProps: any) => <Component>{pageProps}</Component>);

  return (
    <>
      <Head>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover"
        />
      </Head>
      <div className={appFont.className}>
        <Layout>
          <Component {...pageProps} />
        </Layout>
      </div>
    </>
  );
}

export default MyApp;
