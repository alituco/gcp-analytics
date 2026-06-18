import Footer from "@/shared/layouts-components/footer/footer";
import Header from "@/shared/layouts-components/header/header";
import MobileBottomNav from "@/shared/layouts-components/mobile-bottom-nav/mobile-bottom-nav";
import Sidebar from "@/shared/layouts-components/sidebar/sidebar";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { ReactNode } from "react";
import Backtotop from "@/shared/layouts-components/backtotop/backtotop";
import Loader from "@/shared/layouts-components/loader/loader";
import store from "@/shared/redux/store";
import { Provider } from "react-redux";

// Switcher uses DOM APIs; load it only on the client.
const Switcher = dynamic(
  () => import("@/shared/layouts-components/switcher/switcher"),
  {
    ssr: false,
  },
);

const ContentLayout = ({ children }: { children: ReactNode }) => {
  return (
    <>
      <Provider store={store}>
        <Switcher />
        <Loader />
        <div className="page">
          <Header />
          <Sidebar />
          <div className="main-content app-content">
            <div className="container-fluid">
              <Link
                href="/app/analytics"
                className="mobile-global-brand-header"
                aria-label="Go to Analytics Home"
              >
                <span className="mobile-global-brand-header__badge">G</span>
                <span className="mobile-global-brand-header__wordmark">
                  Gala Capital Partners
                </span>
              </Link>
              {children}
            </div>
          </div>
          <Footer />
          <MobileBottomNav />
        </div>
        <Backtotop />
      </Provider>
    </>
  );
};

export default ContentLayout;
