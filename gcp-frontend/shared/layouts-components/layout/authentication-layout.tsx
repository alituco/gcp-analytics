import store from "@/shared/redux/store";
import { Fragment, type ReactNode } from "react";
import { HelmetProvider } from "react-helmet-async";
import { Provider } from "react-redux";
import Switcher from "../switcher/switcher";

const Authenticationlayout = ({ children }: { children: ReactNode }) => {
  return (
    <Fragment>
      <Provider store={store}>
        <HelmetProvider>
          <Switcher />
          {children}
        </HelmetProvider>
      </Provider>
    </Fragment>
  );
};

export default Authenticationlayout;
