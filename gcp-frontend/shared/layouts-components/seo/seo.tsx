import React from "react";
import Head from "next/head";
import favicon from "../../../public/favicon.ico";
const Seo = ({ title }: any) => {
  let i = `GCP - ${title}`;
  return (
    <Head>
      <title>{i}</title>
      <link href={favicon.src} rel="icon"></link>
      <meta name="description" content="GCP Demo Analytics" />
    </Head>
  );
};

export default Seo;
