import Link from "next/link";
import { useRouter } from "next/router";
import React from "react";

const MobileBottomNav = () => {
  const router = useRouter();
  const pathname = (router.asPath || "").split("?")[0];

  const isDailySales = pathname.startsWith("/app/analytics/daily-sales");
  const isAccount =
    pathname.startsWith("/app/account") ||
    pathname.startsWith("/app/analytics/store-profiles");
  const isHome =
    pathname.startsWith("/app/analytics") && !isDailySales && !isAccount;

  return (
    <nav className="mobile-app-nav" aria-label="Mobile app navigation">
      <Link
        href="/app/analytics"
        className={`mobile-app-nav__item ${isHome ? "is-active" : ""}`}
      >
        <span className="mobile-app-nav__icon-shell">
          <span className="mobile-app-nav__icon-wrap">
            <i className="ri-home-5-line" />
          </span>
        </span>
        <span className="mobile-app-nav__label">Home</span>
      </Link>

      <Link
        href="/app/analytics/daily-sales"
        className={`mobile-app-nav__item ${isDailySales ? "is-active" : ""}`}
      >
        <span className="mobile-app-nav__icon-shell">
          <span className="mobile-app-nav__icon-wrap">
            <i className="ri-money-dollar-line" />
          </span>
        </span>
        <span className="mobile-app-nav__label">Daily Sales</span>
      </Link>

      <Link
        href="/app/account"
        className={`mobile-app-nav__item ${isAccount ? "is-active" : ""}`}
      >
        <span className="mobile-app-nav__icon-shell">
          <span className="mobile-app-nav__icon-wrap">
            <i className="ri-user-3-line" />
          </span>
        </span>
        <span className="mobile-app-nav__label">Account</span>
      </Link>
    </nav>
  );
};

export default MobileBottomNav;
