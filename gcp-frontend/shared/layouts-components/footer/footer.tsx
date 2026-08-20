import Link from "next/link";
import React, { Fragment } from "react";

const Footer = () => {
  return (
    <Fragment>
      <footer className="footer mt-auto py-3 bg-white text-center">
        <div className="container">
          <span className="text-muted">
            {" "}
            Dashboard360 @ <span id="year"> 2026 </span>
          </span>
        </div>
      </footer>
    </Fragment>
  );
};

export default Footer;
