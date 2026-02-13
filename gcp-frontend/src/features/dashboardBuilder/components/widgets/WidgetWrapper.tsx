import React from "react";
import { Card, Button } from "react-bootstrap";
import type { WidgetConfig } from "../../types";

interface WidgetWrapperProps {
  widget: WidgetConfig;
  children: React.ReactNode;
  onEdit: () => void;
  onDelete: () => void;
  isEditing?: boolean;
}

export default function WidgetWrapper({
  widget,
  children,
  onEdit,
  onDelete,
  isEditing = false,
}: WidgetWrapperProps) {
  return (
    <Card
      className="custom-card h-100"
      style={{
        backgroundColor: "#1e1e22",
        border: isEditing
          ? "2px solid #8b5cf6"
          : "1px solid rgba(255,255,255,0.1)",
        position: "relative",
        overflow: "hidden",
      }}
    >
      <Card.Header
        className="d-flex justify-content-between align-items-center py-2 px-3"
        style={{
          cursor: "move",
          backgroundColor: "#1e1e22",
          borderBottom: "1px solid rgba(255,255,255,0.1)",
        }}
      >
        <div className="d-flex flex-column">
          <span className="fw-semibold fs-14">{widget.title}</span>
          {widget.subtitle && (
            <span className="text-muted fs-12">{widget.subtitle}</span>
          )}
        </div>
        <div className="d-flex gap-1">
          <Button
            variant="link"
            size="sm"
            className="p-1 text-muted"
            onClick={(e) => {
              e.stopPropagation();
              onEdit();
            }}
            style={{ lineHeight: 1 }}
          >
            <i className="ri-settings-3-line fs-16"></i>
          </Button>
          <Button
            variant="link"
            size="sm"
            className="p-1 text-danger"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            style={{ lineHeight: 1 }}
          >
            <i className="ri-delete-bin-line fs-16"></i>
          </Button>
        </div>
      </Card.Header>
      <Card.Body
        className="p-3"
        style={{ overflow: "hidden", backgroundColor: "#1e1e22" }}
      >
        {children}
      </Card.Body>
    </Card>
  );
}
