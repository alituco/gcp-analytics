export const THEME_CHANGER = "THEME_CHANGER" as const;

export const initialState = {
  lang: "en",
  dir: "ltr",

  dataThemeMode: "robinhood",
  dataMenuStyles: "dark",
  dataNavLayout: "vertical",
  dataHeaderStyles: "dark",
  dataVerticalStyle: "overlay",
  toggled: "",
  dataNavStyle: "",
  horStyle: "",
  dataPageStyle: "regular",
  dataWidth: "fullwidth",
  dataMenuPosition: "fixed",
  dataHeaderPosition: "fixed",
  loader: "disable",
  iconOverlay: "",
  colorPrimaryRgb: "",
  bodyBg: "",
  bodyBg2: "",
  inputBorder: "",
  lightRgb: "",
  formControlBg: "",
  gray: "",
  bgImg: "",
  iconText: "",
  body: {
    class: "",
  },
};

export type AppState = typeof initialState;

export type ThemeChangerAction = {
  type: typeof THEME_CHANGER;
  payload: Partial<AppState>;
};

export type AppAction = ThemeChangerAction | { type: string; payload?: any };

export default function reducer(
  state: AppState = initialState,
  action: AppAction,
): AppState {
  switch (action.type) {
    case THEME_CHANGER: {
      const patch = action.payload ?? {};
      return { ...state, ...patch };
    }
    default:
      return state;
  }
}
