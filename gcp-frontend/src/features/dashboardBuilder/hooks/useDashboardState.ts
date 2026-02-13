import { useReducer, useCallback, useEffect } from "react";
import type {
  Dashboard,
  DashboardAction,
  WidgetConfig,
  CalculatedField,
} from "../types";

const STORAGE_KEY = "custom_dashboards";

function generateId(): string {
  return `widget_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

function createEmptyDashboard(): Dashboard {
  return {
    id: generateId(),
    name: "Untitled Dashboard",
    description: "",
    widgets: [],
    calculatedFields: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function dashboardReducer(
  state: Dashboard,
  action: DashboardAction,
): Dashboard {
  switch (action.type) {
    case "ADD_WIDGET":
      return {
        ...state,
        widgets: [...state.widgets, action.payload],
        updatedAt: new Date().toISOString(),
      };

    case "UPDATE_WIDGET":
      return {
        ...state,
        widgets: state.widgets.map((w) =>
          w.id === action.payload.id ? { ...w, ...action.payload.config } : w,
        ),
        updatedAt: new Date().toISOString(),
      };

    case "DELETE_WIDGET":
      return {
        ...state,
        widgets: state.widgets.filter((w) => w.id !== action.payload),
        updatedAt: new Date().toISOString(),
      };

    case "UPDATE_LAYOUT":
      return {
        ...state,
        widgets: action.payload,
        updatedAt: new Date().toISOString(),
      };

    case "ADD_CALCULATED_FIELD":
      return {
        ...state,
        calculatedFields: [...state.calculatedFields, action.payload],
        updatedAt: new Date().toISOString(),
      };

    case "DELETE_CALCULATED_FIELD":
      return {
        ...state,
        calculatedFields: state.calculatedFields.filter(
          (f) => f.id !== action.payload,
        ),
        updatedAt: new Date().toISOString(),
      };

    case "UPDATE_CALCULATED_FIELD":
      return {
        ...state,
        calculatedFields: state.calculatedFields.map((f) =>
          f.id === action.payload.id ? action.payload : f,
        ),
        updatedAt: new Date().toISOString(),
      };

    case "LOAD_DASHBOARD":
      return action.payload;

    case "SET_NAME":
      return {
        ...state,
        name: action.payload,
        updatedAt: new Date().toISOString(),
      };

    case "RESET_DASHBOARD":
      return createEmptyDashboard();

    default:
      return state;
  }
}

export function useDashboardState() {
  const [dashboard, dispatch] = useReducer(
    dashboardReducer,
    null,
    createEmptyDashboard,
  );

  // Actions
  const addWidget = useCallback((widget: Omit<WidgetConfig, "id">) => {
    const newWidget: WidgetConfig = {
      ...widget,
      id: generateId(),
    };
    dispatch({ type: "ADD_WIDGET", payload: newWidget });
    return newWidget.id;
  }, []);

  const updateWidget = useCallback(
    (id: string, config: Partial<WidgetConfig>) => {
      dispatch({ type: "UPDATE_WIDGET", payload: { id, config } });
    },
    [],
  );

  const deleteWidget = useCallback((id: string) => {
    dispatch({ type: "DELETE_WIDGET", payload: id });
  }, []);

  const updateLayout = useCallback((widgets: WidgetConfig[]) => {
    dispatch({ type: "UPDATE_LAYOUT", payload: widgets });
  }, []);

  const addCalculatedField = useCallback(
    (field: Omit<CalculatedField, "id">) => {
      const newField: CalculatedField = {
        ...field,
        id: generateId(),
      };
      dispatch({ type: "ADD_CALCULATED_FIELD", payload: newField });
      return newField.id;
    },
    [],
  );

  const deleteCalculatedField = useCallback((id: string) => {
    dispatch({ type: "DELETE_CALCULATED_FIELD", payload: id });
  }, []);

  const updateCalculatedField = useCallback((field: CalculatedField) => {
    dispatch({ type: "UPDATE_CALCULATED_FIELD", payload: field });
  }, []);

  const loadDashboard = useCallback((dashboard: Dashboard) => {
    dispatch({ type: "LOAD_DASHBOARD", payload: dashboard });
  }, []);

  const setName = useCallback((name: string) => {
    dispatch({ type: "SET_NAME", payload: name });
  }, []);

  const resetDashboard = useCallback(() => {
    dispatch({ type: "RESET_DASHBOARD" });
  }, []);

  // Persistence
  const saveDashboard = useCallback(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      const dashboards: Dashboard[] = saved ? JSON.parse(saved) : [];
      const existingIndex = dashboards.findIndex((d) => d.id === dashboard.id);

      if (existingIndex >= 0) {
        dashboards[existingIndex] = dashboard;
      } else {
        dashboards.push(dashboard);
      }

      localStorage.setItem(STORAGE_KEY, JSON.stringify(dashboards));
      return true;
    } catch {
      return false;
    }
  }, [dashboard]);

  const loadSavedDashboards = useCallback((): Dashboard[] => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  }, []);

  const deleteSavedDashboard = useCallback((id: string) => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      const dashboards: Dashboard[] = saved ? JSON.parse(saved) : [];
      const filtered = dashboards.filter((d) => d.id !== id);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
      return true;
    } catch {
      return false;
    }
  }, []);

  return {
    dashboard,
    addWidget,
    updateWidget,
    deleteWidget,
    updateLayout,
    addCalculatedField,
    deleteCalculatedField,
    updateCalculatedField,
    loadDashboard,
    setName,
    resetDashboard,
    saveDashboard,
    loadSavedDashboards,
    deleteSavedDashboard,
  };
}
