import React from "react";
import { Button, OverlayTrigger, Tooltip } from "react-bootstrap";

interface ToolbarButton {
  id: string;
  icon: string;
  label: string;
  onClick: () => void;
  variant?: string;
}

interface DashboardToolbarProps {
  onAddWidget: () => void;
  onOpenFormulas: () => void;
  onSave: () => void;
  onLoad: () => void;
  onReset: () => void;
}

export default function DashboardToolbar({
  onAddWidget,
  onOpenFormulas,
  onSave,
  onLoad,
  onReset,
}: DashboardToolbarProps) {
  const buttons: ToolbarButton[] = [
    {
      id: "add",
      icon: "ri-add-line",
      label: "Add Widget",
      onClick: onAddWidget,
      variant: "primary",
    },
    {
      id: "formulas",
      icon: "ri-function-line",
      label: "Calculated Fields",
      onClick: onOpenFormulas,
    },
    {
      id: "save",
      icon: "ri-save-line",
      label: "Save Dashboard",
      onClick: onSave,
    },
    {
      id: "load",
      icon: "ri-folder-open-line",
      label: "Load Dashboard",
      onClick: onLoad,
    },
    {
      id: "reset",
      icon: "ri-refresh-line",
      label: "Reset",
      onClick: onReset,
    },
  ];

  return (
    <div
      className="d-flex flex-column align-items-center py-3 gap-3"
      style={{
        width: 60,
        backgroundColor: "#1e1e22",
        borderRight: "1px solid rgba(255,255,255,0.1)",
        height: "100%",
      }}
    >
      {buttons.map((btn) => (
        <OverlayTrigger
          key={btn.id}
          placement="right"
          overlay={<Tooltip id={`tooltip-${btn.id}`}>{btn.label}</Tooltip>}
        >
          <Button
            variant={btn.variant || "outline-secondary"}
            size="sm"
            onClick={btn.onClick}
            className="d-flex align-items-center justify-content-center"
            style={{
              width: 40,
              height: 40,
              borderRadius: 8,
              padding: 0,
            }}
          >
            <i className={`${btn.icon} fs-18`}></i>
          </Button>
        </OverlayTrigger>
      ))}
    </div>
  );
}
