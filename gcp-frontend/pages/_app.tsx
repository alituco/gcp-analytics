import "../styles/globals.scss";
import ContentLayout from "@/shared/layouts-components/layout/content-layout";
import Authenticationlayout from "@/shared/layouts-components/layout/authentication-layout";
import Head from "next/head";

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
      <Layout>
        <Component {...pageProps} />
      </Layout>
    </>
  );
}

export default MyApp;
