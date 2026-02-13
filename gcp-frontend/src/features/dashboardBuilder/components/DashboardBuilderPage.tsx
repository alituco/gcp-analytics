import React, { useState, useCallback } from "react";
import { Card, Form } from "react-bootstrap";
import dynamic from "next/dynamic";
import DashboardToolbar from "./DashboardToolbar";
import WidgetConfigModal from "./modals/WidgetConfigModal";
import FormulaBuilderModal from "./modals/FormulaBuilderModal";
import SaveDashboardModal from "./modals/SaveDashboardModal";
import { useDashboardState } from "../hooks/useDashboardState";
import type { WidgetConfig, CalculatedField, Dashboard } from "../types";

// Dynamic import for canvas to avoid SSR issues with react-grid-layout
const DashboardCanvas = dynamic(() => import("./DashboardCanvas"), {
  ssr: false,
  loading: () => (
    <div
      className="d-flex align-items-center justify-content-center"
      style={{ minHeight: 400 }}
    >
      <div className="spinner-border text-primary" role="status">
        <span className="visually-hidden">Loading...</span>
      </div>
    </div>
  ),
});

export default function DashboardBuilderPage() {
  const {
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
  } = useDashboardState();

  // Modal states
  const [widgetModal, setWidgetModal] = useState<{
    show: boolean;
    widget: WidgetConfig | null;
    isNew: boolean;
  }>({
    show: false,
    widget: null,
    isNew: true,
  });

  const [formulaModal, setFormulaModal] = useState<{
    show: boolean;
    field: CalculatedField | null;
  }>({
    show: false,
    field: null,
  });

  const [saveModal, setSaveModal] = useState<{
    show: boolean;
    mode: "save" | "load";
  }>({
    show: false,
    mode: "save",
  });

  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);

  // Widget handlers
  const handleAddWidget = useCallback(() => {
    setWidgetModal({ show: true, widget: null, isNew: true });
  }, []);

  const handleEditWidget = useCallback((widget: WidgetConfig) => {
    setSelectedWidgetId(widget.id);
    setWidgetModal({ show: true, widget, isNew: false });
  }, []);

  const handleSaveWidget = useCallback(
    (widget: WidgetConfig) => {
      if (widgetModal.isNew) {
        addWidget(widget);
      } else {
        updateWidget(widget.id, widget);
      }
      setSelectedWidgetId(null);
    },
    [widgetModal.isNew, addWidget, updateWidget],
  );

  const handleDeleteWidget = useCallback(
    (id: string) => {
      deleteWidget(id);
      setSelectedWidgetId(null);
    },
    [deleteWidget],
  );

  // Formula handlers
  const handleOpenFormulas = useCallback(() => {
    setFormulaModal({ show: true, field: null });
  }, []);

  const handleSaveFormula = useCallback(
    (field: CalculatedField) => {
      if (formulaModal.field) {
        updateCalculatedField(field);
      } else {
        addCalculatedField(field);
      }
    },
    [formulaModal.field, addCalculatedField, updateCalculatedField],
  );

  // Save/Load handlers
  const handleSave = useCallback(() => {
    setSaveModal({ show: true, mode: "save" });
  }, []);

  const handleLoad = useCallback(() => {
    setSaveModal({ show: true, mode: "load" });
  }, []);

  const handleConfirmSave = useCallback(
    (name: string) => {
      setName(name);
      setTimeout(() => saveDashboard(), 0);
    },
    [setName, saveDashboard],
  );

  const handleConfirmLoad = useCallback(
    (dashboard: Dashboard) => {
      loadDashboard(dashboard);
    },
    [loadDashboard],
  );

  const handleReset = useCallback(() => {
    if (
      confirm(
        "Are you sure you want to reset the dashboard? All unsaved changes will be lost.",
      )
    ) {
      resetDashboard();
    }
  }, [resetDashboard]);

  return (
    <div
      className="d-flex dashboard-builder-fullscreen"
      style={{
        height: "calc(100vh - 4.25rem)", // Full viewport minus header
        overflow: "hidden",
        backgroundColor: "#19191c",
      }}
    >
      {/* Left Toolbar */}
      <DashboardToolbar
        onAddWidget={handleAddWidget}
        onOpenFormulas={handleOpenFormulas}
        onSave={handleSave}
        onLoad={handleLoad}
        onReset={handleReset}
      />

      {/* Main Content */}
      <div className="flex-grow-1 d-flex flex-column">
        {/* Header */}
        <div
          className="d-flex align-items-center justify-content-between px-4 py-3"
          style={{
            backgroundColor: "#1e1e22",
            borderBottom: "1px solid rgba(255,255,255,0.1)",
          }}
        >
          <div className="d-flex align-items-center gap-3">
            <Form.Control
              size="sm"
              value={dashboard.name}
              onChange={(e) => setName(e.target.value)}
              className="fw-semibold"
              style={{
                width: 250,
                backgroundColor: "transparent",
                border: "1px solid rgba(255,255,255,0.1)",
              }}
            />
            <span className="text-muted fs-12">
              {dashboard.widgets.length} widget
              {dashboard.widgets.length !== 1 ? "s" : ""}
            </span>
          </div>
          <div className="d-flex align-items-center gap-2 text-muted fs-12">
            <i className="ri-time-line"></i>
            <span>
              Last updated: {new Date(dashboard.updatedAt).toLocaleTimeString()}
            </span>
          </div>
        </div>

        {/* Canvas */}
        <div
          className="flex-grow-1 overflow-auto"
          style={{ backgroundColor: "#19191c" }}
        >
          <DashboardCanvas
            widgets={dashboard.widgets}
            onLayoutChange={updateLayout}
            onEditWidget={handleEditWidget}
            onDeleteWidget={handleDeleteWidget}
            selectedWidgetId={selectedWidgetId}
          />
        </div>
      </div>

      {/* Modals */}
      <WidgetConfigModal
        show={widgetModal.show}
        widget={widgetModal.widget}
        isNew={widgetModal.isNew}
        onHide={() => {
          setWidgetModal({ show: false, widget: null, isNew: true });
          setSelectedWidgetId(null);
        }}
        onSave={handleSaveWidget}
      />

      <FormulaBuilderModal
        show={formulaModal.show}
        field={formulaModal.field}
        existingFields={dashboard.calculatedFields}
        onHide={() => setFormulaModal({ show: false, field: null })}
        onSave={handleSaveFormula}
        onDelete={deleteCalculatedField}
      />

      <SaveDashboardModal
        show={saveModal.show}
        mode={saveModal.mode}
        currentName={dashboard.name}
        savedDashboards={loadSavedDashboards()}
        onHide={() => setSaveModal({ show: false, mode: "save" })}
        onSave={handleConfirmSave}
        onLoad={handleConfirmLoad}
        onDelete={deleteSavedDashboard}
      />

      {/* Override parent container styles for full-screen dashboard */}
      <style jsx global>{`
        /* Remove padding from parent containers */
        .page:has(.dashboard-builder-fullscreen) .main-content.app-content {
          padding: 0 !important;
        }
        .page:has(.dashboard-builder-fullscreen)
          .main-content.app-content
          > .container-fluid {
          padding: 0 !important;
          max-width: 100% !important;
        }
        /* Hide footer */
        .page:has(.dashboard-builder-fullscreen) .footer {
          display: none !important;
        }
      `}</style>
    </div>
  );
}
