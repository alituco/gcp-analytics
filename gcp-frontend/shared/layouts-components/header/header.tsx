import {
  SwitchAccountControl,
  useAccountAuthority,
} from "@/src/features/accountSwitching/AccountSwitching";
import accountStyles from "@/src/features/accountSwitching/AccountSwitching.module.css";
import {
  accessFetch,
  BRAND_CHANGE_EVENT,
  AUTH_ME_EVENT,
  enterAccountAccess,
  storeSelectedBrand,
  accessRoleLabel,
  readSelectedBrand,
  parseAccessView,
  type AccessView,
} from "@/src/lib/access/client";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { Fragment, useEffect, useRef, useState, useMemo } from "react";
import { basePath } from "@/next.config";
import { Dropdown, Form, ListGroup, Modal } from "react-bootstrap";
import { ThemeChanger, removeFromCart } from "@/shared/redux/action";
import store from "@/shared/redux/store";
import { connect, useDispatch, useSelector } from "react-redux";
import { MENUITEMS } from "../sidebar/nav";
import { filterMenuItemsForAccess } from "../sidebar/navAccess";
import SimpleBar from "simplebar-react";
import SpkBadge from "@/shared/@spk-reusable-components/reusable-uielements/spk-badge";
import SpkButton from "@/shared/@spk-reusable-components/reusable-uielements/spk-button";
import SpkDropdown from "@/shared/@spk-reusable-components/reusable-uielements/spk-dropdown";
import SpkListgroup from "@/shared/@spk-reusable-components/reusable-uielements/spk-listgroup";
import {
  clearSelectedBrand,
  getBrandName,
} from "@/src/lib/auth/brandSelection";
import { withBase } from "@/src/lib/api/client";
import { selectAuthenticationBrand } from "@/src/lib/auth/authLanding";
import { isAnalyticsBrand } from "@/src/lib/api/analyticsBrands";
import { logoutRedirect } from "@/src/lib/auth/authClient";
import {
  EMPTY_MODULE_ACCESS_CONTEXT,
  type ModuleAccessContext,
  LOCAL_PREVIEW_ACCESS_CONTEXT,
} from "@/src/lib/auth/moduleAccess";
import * as switcherdata from "../../data/switcherdata/switcherdata";

const EMPTY_ARRAY: any[] = [];

type AuthMeHeaderResponse = {
  user?: {
    email?: string;
    role?: string;
    accessProfile?: string;
    access?: unknown;
    display_name?: string | null;
    organization?: string | null;
    accessibleBrands?: unknown;
    capabilities?: unknown;
  };
};

const BYPASS_AUTH =
  process.env.NEXT_PUBLIC_BYPASS_AUTH === "true" &&
  process.env.NODE_ENV !== "production";

// Keep the existing selector implementation available for a future product
// decision, but do not expose theme choices while Robinhood is the standard.
const HEADER_THEME_SELECTOR_ENABLED = false;

const Header = ({ local_varaiable, ThemeChanger }: any) => {
  const { pathname } = useRouter();
  const acting = useAccountAuthority();
  const [logoutError, setLogoutError] = useState(false);
  const [accessView, setAccessView] = useState<AccessView>();
  const [brandOptions, setBrandOptions] = useState<string[]>([]);
  const [headerBrand, setHeaderBrand] = useState("");
  const navigationAccess = useRef<ModuleAccessContext>(
    EMPTY_MODULE_ACCESS_CONTEXT,
  );
  const [loggingOut, setLoggingOut] = useState(false);
  const [organizationName, setOrganizationName] = useState<string | null>(null);
  const [userDisplayName, setUserDisplayName] = useState<string>("User");
  const [userRole, setUserRole] = useState<string>("member");
  const [searchMenuItems, setSearchMenuItems] = useState(() =>
    filterMenuItemsForAccess(
      MENUITEMS,
      BYPASS_AUTH ? LOCAL_PREVIEW_ACCESS_CONTEXT : EMPTY_MODULE_ACCESS_CONTEXT,
    ),
  );

  useEffect(() => {
    const changed = () => {
      setHeaderBrand(readSelectedBrand() ?? "");
      setSearchMenuItems(
        filterMenuItemsForAccess(MENUITEMS, {
          ...navigationAccess.current,
          selectedBrand: readSelectedBrand(),
        }),
      );
    };
    window.addEventListener(BRAND_CHANGE_EVENT, changed);
    return () => window.removeEventListener(BRAND_CHANGE_EVENT, changed);
  }, []);

  // Load user organization on mount
  useEffect(() => {
    if (BYPASS_AUTH) {
      setUserDisplayName("Local Admin");
      setUserRole("admin");
      setOrganizationName("Local Development");
      return;
    }

    let cancelled = false;
    const apply = (data: AuthMeHeaderResponse) => {
      try {
        const access = parseAccessView(data.user?.access);
        const rawDisplayName = data?.user?.display_name;
        const rawEmail = data?.user?.email;
        const rawRole = data?.user?.role;
        const rawOrg = data?.user?.organization;
        const accessibleBrands = Array.isArray(data?.user?.accessibleBrands)
          ? data.user.accessibleBrands.map((value) => String(value))
          : [];
        const capabilities = Array.isArray(data?.user?.capabilities)
          ? data.user.capabilities.map((value) => String(value))
          : [];

        const normalizedDisplayName =
          typeof rawDisplayName === "string" && rawDisplayName.trim().length > 0
            ? rawDisplayName.trim()
            : typeof rawEmail === "string" && rawEmail.trim().length > 0
              ? rawEmail.trim()
              : "User";
        const normalizedRole =
          typeof rawRole === "string" && rawRole.trim().length > 0
            ? rawRole.trim()
            : "member";
        const normalizedOrg =
          typeof rawOrg === "string" && rawOrg.trim().length > 0
            ? rawOrg.trim()
            : null;
        if (!cancelled) {
          if (access?.selectedContext === "account") enterAccountAccess();
          setAccessView(access);
          setBrandOptions(accessibleBrands.filter(isAnalyticsBrand));
          setHeaderBrand(
            selectAuthenticationBrand(
              {
                role: normalizedRole,
                accessProfile: data.user?.accessProfile,
                accessibleBrands,
                capabilities,
                access,
              },
              readSelectedBrand(),
            ) ?? "",
          );
          setUserDisplayName(normalizedDisplayName);
          setUserRole(normalizedRole);
          setOrganizationName(normalizedOrg);
          navigationAccess.current = {
            role: normalizedRole,
            accessProfile: data.user?.accessProfile,
            access,
            accessibleBrands,
            capabilities,
            selectedBrand: readSelectedBrand(),
          };
          setSearchMenuItems(
            filterMenuItemsForAccess(MENUITEMS, navigationAccess.current),
          );
        }
      } catch (_err) {
        if (!cancelled) {
          navigationAccess.current = EMPTY_MODULE_ACCESS_CONTEXT;
          setUserDisplayName("User");
          setUserRole("member");
          setOrganizationName(null);
          setSearchMenuItems(
            filterMenuItemsForAccess(MENUITEMS, EMPTY_MODULE_ACCESS_CONTEXT),
          );
        }
      }
    };

    const received = (event: Event) =>
      apply((event as CustomEvent<AuthMeHeaderResponse>).detail);
    window.addEventListener(AUTH_ME_EVENT, received);
    // The validated response/failure event is the sole writer. Re-parsing an
    // older response here could restore menus after a newer auth check fails.
    void accessFetch(withBase("/api/auth/me"), {
      credentials: "include",
    }).catch(() => {});
    return () => {
      cancelled = true;
      window.removeEventListener(AUTH_ME_EVENT, received);
    };
  }, []);

  // The top-level navigation also clears Cognito's managed-login session.
  const handleLogout = async () => {
    setLoggingOut(true);
    setLogoutError(false);
    try {
      const destination = await logoutRedirect(window.location.origin);
      clearSelectedBrand();
      window.location.assign(destination);
    } catch {
      setLogoutError(true);
    } finally {
      setLoggingOut(false);
    }
  };

  //full screen
  const [isFullscreen, setIsFullscreen] = useState(false);

  const toggleFullscreen = () => {
    const element = document.documentElement;
    if (
      !document.fullscreenElement &&
      !document.fullscreenElement &&
      !document.fullscreenElement
    ) {
      // Enter fullscreen mode
      if (element.requestFullscreen) {
        element.requestFullscreen();
      } else if (element.requestFullscreen) {
        element.requestFullscreen();
      } else if (element.requestFullscreen) {
        element.requestFullscreen();
      }
    } else {
      // Exit fullscreen mode
      if (document.exitFullscreen) {
        document.exitFullscreen();
      } else if ((document as any).mozCancelFullScreen) {
        (document as any).mozCancelFullScreen();
      } else if ((document as any).webkitExitFullscreen) {
        (document as any).webkitExitFullscreen();
      } else if ((document as any).msExitFullscreen) {
        (document as any).msExitFullscreen();
      }
    }
  };
  useEffect(() => {
    const fullscreenChangeHandler = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };

    document.addEventListener("fullscreenchange", fullscreenChangeHandler);

    return () => {
      document.removeEventListener("fullscreenchange", fullscreenChangeHandler);
    };
  }, []);

  //MenuClose

  function menuClose() {
    const theme = store.getState();
    if (window.innerWidth <= 992) {
      ThemeChanger({ ...theme, toggled: "close" });
    }
    if (window.innerWidth >= 992) {
      ThemeChanger({
        ...theme,
        toggled: local_varaiable.toggled ? local_varaiable.toggled : "",
      });
    }
  }

  //Toggle-Function

  function toggleSidebar() {
    const theme = store.getState();
    let sidemenuType = theme.dataNavLayout;
    if (window.innerWidth >= 992) {
      if (sidemenuType === "vertical") {
        let verticalStyle = theme.dataVerticalStyle;
        const navStyle = theme.dataNavStyle;
        switch (verticalStyle) {
          // closed
          case "closed":
            ThemeChanger({ ...theme, dataNavStyle: "" });
            if (theme.toggled === "close-menu-close") {
              ThemeChanger({ ...theme, toggled: "" });
            } else {
              ThemeChanger({ ...theme, toggled: "close-menu-close" });
            }
            break;
          // icon-overlay
          case "overlay":
            ThemeChanger({ ...theme, dataNavStyle: "" });
            if (theme.toggled === "icon-overlay-close") {
              ThemeChanger({ ...theme, toggled: "", iconOverlay: "" });
            } else {
              if (window.innerWidth >= 992) {
                ThemeChanger({
                  ...theme,
                  toggled: "icon-overlay-close",
                  iconOverlay: "",
                });
              }
            }
            break;
          // icon-text
          case "icontext":
            ThemeChanger({ ...theme, dataNavStyle: "" });
            if (theme.toggled === "icon-text-close") {
              ThemeChanger({ ...theme, toggled: "" });
            } else {
              ThemeChanger({ ...theme, toggled: "icon-text-close" });
            }
            break;
          // doublemenu
          case "doublemenu":
            ThemeChanger({ ...theme, dataNavStyle: "" });
            ThemeChanger({ ...theme, dataNavStyle: "" });
            if (theme.toggled === "double-menu-open") {
              ThemeChanger({ ...theme, toggled: "double-menu-close" });
            } else {
              let sidemenu = document.querySelector(".side-menu__item.active");
              if (sidemenu) {
                ThemeChanger({ ...theme, toggled: "double-menu-open" });
                if (sidemenu.nextElementSibling) {
                  sidemenu.nextElementSibling.classList.add(
                    "double-menu-active",
                  );
                } else {
                  ThemeChanger({ ...theme, toggled: "double-menu-close" });
                }
              }
            }
            break;
          // detached
          case "detached":
            if (theme.toggled === "detached-close") {
              ThemeChanger({ ...theme, toggled: "", iconOverlay: "" });
            } else {
              ThemeChanger({
                ...theme,
                toggled: "detached-close",
                iconOverlay: "",
              });
            }

            break;

          // default
          case "default":
            ThemeChanger({ ...theme, toggled: "" });
        }
        switch (navStyle) {
          case "menu-click":
            if (theme.toggled === "menu-click-closed") {
              ThemeChanger({ ...theme, toggled: "" });
            } else {
              ThemeChanger({ ...theme, toggled: "menu-click-closed" });
            }
            break;
          // icon-overlay
          case "menu-hover":
            if (theme.toggled === "menu-hover-closed") {
              ThemeChanger({ ...theme, toggled: "" });
            } else {
              ThemeChanger({ ...theme, toggled: "menu-hover-closed" });
            }
            break;
          case "icon-click":
            if (theme.toggled === "icon-click-closed") {
              ThemeChanger({ ...theme, toggled: "" });
            } else {
              ThemeChanger({ ...theme, toggled: "icon-click-closed" });
            }
            break;
          case "icon-hover":
            if (theme.toggled === "icon-hover-closed") {
              ThemeChanger({ ...theme, toggled: "" });
            } else {
              ThemeChanger({ ...theme, toggled: "icon-hover-closed" });
            }
            break;
        }
      }
    } else {
      if (theme.toggled === "close") {
        ThemeChanger({ ...theme, toggled: "open" });

        setTimeout(() => {
          if (theme.toggled == "open") {
            const overlay = document.querySelector("#responsive-overlay");

            if (overlay) {
              overlay.classList.add("active");
              overlay.addEventListener("click", () => {
                const overlay = document.querySelector("#responsive-overlay");

                if (overlay) {
                  overlay.classList.remove("active");
                  menuClose();
                }
              });
            }
          }

          window.addEventListener("resize", () => {
            if (window.screen.width >= 992) {
              const overlay = document.querySelector("#responsive-overlay");

              if (overlay) {
                overlay.classList.remove("active");
              }
            }
          });
        }, 100);
      } else {
        ThemeChanger({ ...theme, toggled: "close" });
      }
    }
  }

  const currentThemeMode: "light" | "dark" | "robinhood" =
    local_varaiable.dataThemeMode === "robinhood"
      ? "robinhood"
      : local_varaiable.dataThemeMode === "dark"
        ? "dark"
        : "light";
  const currentThemeLabel =
    currentThemeMode === "robinhood"
      ? "Robinhood"
      : currentThemeMode === "dark"
        ? "Dark"
        : "Light";

  const setThemeMode = (mode: "light" | "dark" | "robinhood") => {
    if (mode === "light") {
      switcherdata.Light(ThemeChanger, "clicked");
      return;
    }
    if (mode === "dark") {
      switcherdata.Dark(ThemeChanger, "clicked");
      return;
    }
    switcherdata.Robinhood(ThemeChanger, "clicked");
  };

  useEffect(() => {
    if (local_varaiable.dataThemeMode !== "robinhood") {
      switcherdata.Robinhood(ThemeChanger, "clicked");
    }
  }, [local_varaiable.dataThemeMode, ThemeChanger]);

  //Switcher-Icon

  const Switchericon = () => {
    document.querySelector(".offcanvas-end")?.classList.toggle("show");
    if (
      document.querySelector(".switcher-backdrop")?.classList.contains("d-none")
    ) {
      document.querySelector(".switcher-backdrop")?.classList.add("d-block");
      document.querySelector(".switcher-backdrop")?.classList.remove("d-none");
    }
  };

  //Search Functionality

  const searchRef = useRef(null);

  const handleClick = (event: { target: any }) => {
    const searchInput: any = searchRef.current;

    if (
      searchInput &&
      (searchInput === event.target || searchInput.contains(event.target))
    ) {
      document.querySelector(".header-search")?.classList.add("searchdrop");
    } else {
      document.querySelector(".header-search")?.classList.remove("searchdrop");
    }
  };

  useEffect(() => {
    document.body.addEventListener("click", handleClick);

    return () => {
      document.body.removeEventListener("click", handleClick);
    };
  }, []);
  const [showa, setShowa] = useState(false);
  const [InputValue, setInputValue] = useState("");
  const [show2, setShow2] = useState(false);
  const [searchcolor, setsearchcolor] = useState("text-dark");
  const [searchval, setsearchval] = useState("Type something");
  const [NavData, setNavData] = useState([]);

  useEffect(() => {
    const clickHandler = (_event: any) => {
      const searchResult = document.querySelector(".search-result");
      if (searchResult) {
        searchResult.classList.add("d-none");
      }
    };

    document.addEventListener("click", clickHandler);

    return () => {
      // Clean up the event listener when the component unmounts
      document.removeEventListener("click", clickHandler);
    };
  }, []);

  const myfunction = (inputvalue: string) => {
    document.querySelector(".search-result")?.classList.remove("d-none");

    const i: any = [];
    const allElement2: any = [];
    searchMenuItems.forEach((mainLevel: any) => {
      if (mainLevel.children) {
        setShowa(true);
        mainLevel.children.forEach((subLevel: any) => {
          i.push(subLevel);
          if (subLevel.children) {
            subLevel.children.forEach((subLevel1: any) => {
              i.push(subLevel1);
              if (subLevel1.children) {
                subLevel1.children.forEach((subLevel2: any) => {
                  i.push(subLevel2);
                });
              }
            });
          }
        });
      }
    });
    for (const allElement of i) {
      if (allElement.title.toLowerCase().includes(inputvalue.toLowerCase())) {
        if (
          allElement.title.toLowerCase().startsWith(inputvalue.toLowerCase())
        ) {
          setShow2(true);

          // Check if the element has a path and doesn't already exist in allElement2 before pushing
          if (
            allElement.path &&
            !allElement2.some((el: any) => el.title === allElement.title)
          ) {
            allElement2.push(allElement);
          }
        }
      }
    }

    if (!allElement2.length || inputvalue === "") {
      if (inputvalue === "") {
        setShow2(false);
        setsearchval("Type something");
        setsearchcolor("text-dark");
      }
      if (!allElement2.length) {
        setShow2(false);
        setsearchcolor("text-danger");
        setsearchval("There is no component with this name");
      }
    }
    setNavData(allElement2);
  };

  //Responsive Search
  const [show, setShow] = useState(false);

  const handleClose = () => setShow(false);
  const handleShow = () => setShow(true);

  //Notification
  const img = (
    <span className="avatar avatar-md avatar-rounded bg-primary">
      {" "}
      <img
        src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/faces/1.jpg`}
        alt="user1"
      />{" "}
    </span>
  );
  const img1 = (
    <span className="avatar avatar-md bg-primary avatar-rounded fs-20">
      {" "}
      <i className="fe fe-shopping-cart lh-1 "></i>{" "}
    </span>
  );
  const img2 = (
    <span className="avatar avatar-md bg-orange avatar-rounded">
      {" "}
      <img
        src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/faces/10.jpg`}
        alt="user1"
      />{" "}
    </span>
  );
  const img3 = (
    <span className="avatar avatar-md bg-success avatar-rounded">
      {" "}
      <img
        src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/faces/11.jpg`}
        alt="user1"
      />{" "}
    </span>
  );
  const img4 = (
    <span className="avatar avatar-md bg-primary2 avatar-rounded">
      {" "}
      <i className="ri-gift-line lh-1 fs-16"></i>{" "}
    </span>
  );

  const content = (
    <div className="text-muted fw-normal fs-12 header-notification-text text-truncate">
      Jane Sam sent you a message.
    </div>
  );
  const content1 = (
    <div className="text-muted fw-normal fs-12 header-notification-text text-truncate">
      Order <span className="text-primary1">#54321</span> has been shipped.
    </div>
  );
  const content2 = (
    <div className="text-muted fw-normal fs-12 header-notification-text text-truncate">
      Reacted: <span className="text-primary3">John Richard</span> on your next
      purchase!
    </div>
  );
  const content3 = (
    <div className="text-muted fw-normal fs-12 header-notification-text text-truncate">
      <span className="text-info">Kelin Brown</span> has sent you the request.
    </div>
  );
  const content4 = (
    <div className="text-muted fw-normal fs-12 header-notification-text text-truncate">
      Enjoy<span className="text-success"> 20% off</span> on your next purchase!
    </div>
  );

  const Notifications = [
    { id: 1, src: img, heading: "New Messages", data: content, data1: "Now" },
    {
      id: 2,
      src: img1,
      heading: "Order Updates",
      data: content1,
      data1: "2 hours ago",
    },
    {
      id: 3,
      src: img2,
      heading: "Comment on Post",
      data: content2,
      data1: "2 hours ago",
    },
    {
      id: 4,
      src: img3,
      heading: "Follow Request",
      data: content3,
      data1: "1 Day ago",
    },
    {
      id: 5,
      src: img4,
      heading: "Exclusive Offers",
      data: content4,
      data1: "5 hours ago",
    },
  ];

  const [notifications, setNotifications] = useState(Notifications); // assuming 'data' is an array of notifications
  const [unreadCount, setUnreadCount] = useState(5); // initial unread count

  const hasNotifications = notifications.length > 0;

  const handleRemove1 = (id: number) => {
    // Filter out the notification by id
    const updatedNotifications = notifications.filter(
      (notification) => notification.id !== id,
    );
    setNotifications(updatedNotifications);
    setUnreadCount(unreadCount - 1); // decrease unread count
  };

  //Cart function

  const cartProduct = [
    {
      id: 1,
      productpicture: "/assets/images/ecommerce/png/30.png",
      title: "Wireless Headphones",
      price: "$78",
      discount: "$75",
      quantity: "1",
      data: "Wireless freedom with crystal-clear sound and comfortable ",
    },
    {
      id: 2,
      productpicture: "/assets/images/ecommerce/png/29.png",
      title: "Ladies Hand Bag",
      price: "$30",
      discount: "$15",
      quantity: "2",
      data: "Both fashion and functionality. ",
    },
    {
      id: 3,
      productpicture: "/assets/images/ecommerce/png/32.png",
      title: "Alarm Clock",
      price: "$84",
      discount: "$84",
      quantity: "1",
      data: "Add natural beauty to your space ",
    },
    {
      id: 4,
      productpicture: "/assets/images/ecommerce/png/12.png",
      title: "Kids' Party Wear Frock",
      price: "$37",
      discount: "$37",
      quantity: "1",
      data: "Crafted from soft, breathable fabric and adorned with delightful ",
    },
    {
      id: 5,
      productpicture: "/assets/images/ecommerce/png/16.png",
      title: "Advanced Smart Watch",
      price: "$29",
      discount: "$48",
      quantity: "2",
      data: "ultimate in wearable technology,combining cutting-edge ",
    },
  ];

  const maxDisplayItems = 5;

  const dispatch = useDispatch();
  const reduxCart = useSelector((state: any) => {
    const cart = state?.cart;
    return Array.isArray(cart) ? cart : EMPTY_ARRAY;
  });
  const [localCart, setLocalCart] = useState(cartProduct);
  const [remainingCount2, setRemainingCount2] = useState(0);

  // Combine local and redux carts whenever they change (memoized to keep stable reference)
  const card = useMemo(
    () => [...localCart, ...(Array.isArray(reduxCart) ? reduxCart : [])],
    [localCart, reduxCart],
  );

  useEffect(() => {
    setRemainingCount2(card.length);
    setCartItemCount(localCart.length);
  }, [card, localCart]);

  const handleDelete = (id: number, event: any) => {
    event.stopPropagation();
    // Remove item from local cart
    const updatedLocalCart = localCart.filter((item) => item.id !== id);
    setLocalCart(updatedLocalCart);
    // Update cart item count
    setCartItemCount(updatedLocalCart.length);
    // Remove item from redux cart
    dispatch(removeFromCart(id));
  };
  const [cartItems, setCartItems] = useState([...cartProduct]);
  const [cartItemCount, setCartItemCount] = useState(cartProduct.length);

  useEffect(() => {
    setCartItemCount(localCart.length);
  }, [localCart]);

  const handleRemove = (
    itemId: number,
    event: React.MouseEvent<HTMLAnchorElement, MouseEvent>,
  ) => {
    event.stopPropagation();
    const updatedCart = localCart.filter((item) => item.id !== itemId);
    setLocalCart(updatedCart);
    setCartItemCount(updatedCart.length);
  };

  return (
    <Fragment>
      <header className="app-header sticky" id="header">
        {/* <!-- Start::main-header-container --> */}
        <div className="main-header-container container-fluid">
          {/* <!-- Start::header-content-left --> */}
          <div className="header-content-left">
            {/* <!-- Start::header-element --> */}
            <div className="header-element">
              <div className="horizontal-logo">
                <Link href="/app/analytics" className="header-logo">
                  <img
                    src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/brand-logos/desktop-logo.png`}
                    alt="logo"
                    className="desktop-logo"
                  />
                  <img
                    src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/brand-logos/toggle-dark.png`}
                    alt="logo"
                    className="toggle-dark"
                  />
                  <img
                    src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/brand-logos/desktop-dark.png`}
                    alt="logo"
                    className="desktop-dark"
                  />
                  <img
                    src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/brand-logos/toggle-logo.png`}
                    alt="logo"
                    className="toggle-logo"
                  />
                  <img
                    src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/brand-logos/toggle-white.png`}
                    alt="logo"
                    className="toggle-white"
                  />
                  <img
                    src={`${process.env.NODE_ENV === "production" ? basePath : ""}/assets/images/brand-logos/desktop-white.png`}
                    alt="logo"
                    className="desktop-white"
                  />
                </Link>
              </div>
            </div>
            {/* <!-- End::header-element --> */}

            {/* <!-- Start::header-element --> */}
            <div className="header-element mx-lg-0 mx-2">
              <Link
                aria-label="Hide Sidebar"
                onClick={() => toggleSidebar()}
                className="sidemenu-toggle header-link animated-arrow hor-toggle horizontal-navtoggle"
                data-bs-toggle="sidebar"
                href="#!"
              >
                <span></span>
              </Link>
            </div>
            {/* <!-- End::header-element --> */}

            {/* <!-- Start::header-element --> */}

            <div className="header-element header-search d-md-block d-none my-auto auto-complete-search">
              {/* Start::header-link */}
              <input
                type="text"
                className="header-search-bar form-control"
                id="header-search"
                placeholder="Search for Results..."
                onClick={() => {}}
                autoComplete="off"
                ref={searchRef}
                defaultValue={InputValue}
                onChange={(ele) => {
                  myfunction(ele.target.value);
                  setInputValue(ele.target.value);
                }}
                autoCapitalize="off"
              />
              {showa ? (
                <div className="card search-result position-absolute">
                  <div className="card-header">
                    <div className="card-title mb-0 text-break">
                      Search result of {InputValue}
                    </div>
                  </div>
                  <div className="card-body overflow-auto">
                    <SpkListgroup CustomClass="m-2">
                      {show2 ? (
                        NavData.map((e: any) => (
                          <ListGroup.Item key={Math.random()} className="">
                            <Link
                              href={`${e.path}/`}
                              className="search-result-item"
                              onClick={() => {
                                (setShowa(false), setInputValue(""));
                              }}
                            >
                              {e.title}
                            </Link>
                          </ListGroup.Item>
                        ))
                      ) : (
                        <b className={`${searchcolor} `}>{searchval}</b>
                      )}
                    </SpkListgroup>
                  </div>
                </div>
              ) : (
                ""
              )}
              <Link href="#!" className="header-search-icon border-0">
                <i className="ri-search-line"></i>
              </Link>
            </div>
            {/* <!-- End::header-element --> */}
          </div>
          {/* <!-- End::header-content-left --> */}

          {/* <!-- Start::header-content-right --> */}
          <ul className="header-content-right">
            <li className="header-element align-items-center px-2">
              <SwitchAccountControl />
            </li>
            {pathname !== "/app/analytics" &&
              !pathname.startsWith("/app/analytics/") &&
              accessView &&
              brandOptions.length > 0 && (
                <li className="header-element d-none d-lg-flex align-items-center px-2">
                  {brandOptions.length > 1 ? (
                    <>
                      <label
                        className="visually-hidden"
                        htmlFor="reporting-brand-selector"
                      >
                        Reporting brand
                      </label>
                      <select
                        id="reporting-brand-selector"
                        className="form-select form-select-sm"
                        value={headerBrand}
                        onChange={(event) => {
                          const brand = event.target.value;
                          if (!brandOptions.includes(brand)) return;
                          storeSelectedBrand(brand);
                          window.location.assign("/app/analytics");
                        }}
                      >
                        {brandOptions.map((brand) => (
                          <option key={brand} value={brand}>
                            {getBrandName(brand)}
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <span className="small text-nowrap">
                      {getBrandName(brandOptions[0])}
                    </span>
                  )}
                </li>
              )}
            {accessView && (
              <li className="header-element d-flex align-items-center gap-2 px-2">
                {accessView.canManagePlatform && (
                  <Link
                    href="/app/access"
                    className={`${accountStyles.headerButton} ${accountStyles.accessButton}`}
                  >
                    Access
                  </Link>
                )}
                {!accessView.canManagePlatform && accessView.canManageTeam && (
                  <Link
                    href="/app/team"
                    className={`${accountStyles.headerButton} ${accountStyles.accessButton}`}
                  >
                    Manage team
                  </Link>
                )}
              </li>
            )}
            {/* <!-- Start::header-element --> */}
            <li className="header-element d-md-none d-block">
              <Link href="#!" className="header-link" onClick={handleShow}>
                {/* <!-- Start::header-link-icon --> */}
                <i className="bi bi-search header-link-icon lh-1"></i>
                {/* <!-- End::header-link-icon --> */}
              </Link>
            </li>

            {/* <!-- Start::header-element --> */}
            {HEADER_THEME_SELECTOR_ENABLED && (
              <Dropdown as="li" className="header-element header-theme-mode">
                <Dropdown.Toggle
                  as="a"
                  href="#!"
                  id="header-theme-mode-dropdown"
                  className="header-link layout-setting no-caret"
                >
                  <span className="light-layout">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      className="w-6 h-6 header-link-icon"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth="1.5"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z"
                      />
                    </svg>
                  </span>

                  <span className="dark-layout">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      className="w-6 h-6 header-link-icon"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth="1.5"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z"
                      />
                    </svg>
                  </span>
                  <span className="d-none d-xl-inline-block ms-2">
                    {currentThemeLabel}
                  </span>
                  <i className="ri-arrow-down-s-line ms-1 d-inline-block"></i>
                </Dropdown.Toggle>
                <Dropdown.Menu
                  className="main-header-dropdown dropdown-menu-end"
                  aria-labelledby="header-theme-mode-dropdown"
                >
                  <Dropdown.Item
                    as="button"
                    className={currentThemeMode === "light" ? "active" : ""}
                    onClick={() => setThemeMode("light")}
                  >
                    Light
                  </Dropdown.Item>
                  <Dropdown.Item
                    as="button"
                    className={currentThemeMode === "dark" ? "active" : ""}
                    onClick={() => setThemeMode("dark")}
                  >
                    Dark
                  </Dropdown.Item>
                  <Dropdown.Item
                    as="button"
                    className={currentThemeMode === "robinhood" ? "active" : ""}
                    onClick={() => setThemeMode("robinhood")}
                  >
                    Robinhood
                  </Dropdown.Item>
                </Dropdown.Menu>
              </Dropdown>
            )}

            {/* <!-- Start::header-element --> */}
            <li className="header-element header-fullscreen">
              {/* <!-- Start::header-link --> */}
              <Link
                href="#!"
                className="header-link"
                onClick={toggleFullscreen}
              >
                {isFullscreen ? (
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="w-6 h-6 full-screen-close header-link-icon"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth="1.5"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M9 9V4.5M9 9H4.5M9 9 3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5 5.25 5.25"
                    />
                  </svg>
                ) : (
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="w-6 h-6 full-screen-open header-link-icon"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth="1.5"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15"
                    />
                  </svg>
                )}
              </Link>
              {/* <!-- End::header-link --> */}
            </li>
            {/* <!-- End::header-element --> */}

            {/* <!-- Start::header-element --> */}
            <SpkDropdown
              Customclass="header-element"
              toggleas="a"
              Navigate="#!"
              Customtoggleclass="header-link no-caret"
              Id="mainHeaderProfile"
              Icon={true}
              IconClass="ri-user-3-line header-link-icon"
              Menuclass="main-header-dropdown pt-0 overflow-hidden header-profile-dropdown dropdown-menu-end"
              Menulabel="mainHeaderProfile"
            >
              <Dropdown.Item className="text-center border-bottom">
                <div>
                  <span>{userDisplayName}</span>
                  <span className="d-block fs-12 text-muted">
                    {accessRoleLabel(accessView) ?? userRole}
                  </span>
                </div>
              </Dropdown.Item>
              {organizationName && (
                <Dropdown.Item className="text-center border-bottom">
                  <div>
                    <span className="d-block fs-11 text-muted mb-1">
                      Organization
                    </span>
                    <span className="badge bg-primary">{organizationName}</span>
                  </div>
                </Dropdown.Item>
              )}
              {acting.ready && acting.target === null && (
                <li>
                  <button
                    className="dropdown-item d-flex align-items-center"
                    onClick={handleLogout}
                    disabled={loggingOut}
                    style={{
                      background: "none",
                      border: "none",
                      width: "100%",
                      textAlign: "left",
                    }}
                  >
                    <i className="fe fe-lock p-1 rounded-circle bg-primary-transparent me-2 fs-16"></i>
                    {loggingOut ? "Logging out..." : "Log Out"}
                  </button>
                </li>
              )}
            </SpkDropdown>
            {/* <!-- End::header-element --> */}

            {/* <!-- Start::header-element --> */}

            {/* <!-- End::header-element --> */}
          </ul>
          {/* <!-- End::header-content-right --> */}
        </div>
        {/* <!-- End::main-header-container --> */}
      </header>
      <Modal show={logoutError} onHide={() => setLogoutError(false)} centered>
        <Modal.Header closeButton>
          <Modal.Title>Unable to sign out</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          We couldn&apos;t complete sign-out. Please try again.
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            className="btn btn-primary"
            disabled={loggingOut}
            onClick={() => void handleLogout()}
          >
            Try again
          </button>
        </Modal.Footer>
      </Modal>
      <Modal
        show={show}
        onHide={handleClose}
        className="fade"
        id="header-responsive-search"
        tabIndex={-1}
        aria-labelledby="header-responsive-search"
      >
        <div className="modal-content">
          <Modal.Body>
            <div className="input-group">
              <Form.Control
                type="text"
                className="border-end-0"
                placeholder="Search Anything ..."
                aria-label="Search Anything ..."
                aria-describedby="button-addon2"
              />
              <SpkButton
                Buttonvariant="primary"
                Buttontype="button"
                Id="button-addon2"
              >
                <i className="bi bi-search"></i>
              </SpkButton>
            </div>
          </Modal.Body>
        </div>
      </Modal>
    </Fragment>
  );
};

const mapStateToProps = (state: any) => ({
  local_varaiable: state,
});
export default connect(mapStateToProps, { ThemeChanger })(Header);
