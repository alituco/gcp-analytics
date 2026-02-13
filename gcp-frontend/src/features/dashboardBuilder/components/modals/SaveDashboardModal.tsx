import React, { useState, useEffect } from "react";
import { Modal, Button, Form, ListGroup, Badge } from "react-bootstrap";
import type { Dashboard } from "../../types";

interface SaveDashboardModalProps {
  show: boolean;
  mode: "save" | "load";
  currentName: string;
  savedDashboards: Dashboard[];
  onHide: () => void;
  onSave: (name: string) => void;
  onLoad: (dashboard: Dashboard) => void;
  onDelete: (id: string) => void;
}

export default function SaveDashboardModal({
  show,
  mode,
  currentName,
  savedDashboards,
  onHide,
  onSave,
  onLoad,
  onDelete,
}: SaveDashboardModalProps) {
  const [name, setName] = useState(currentName);

  useEffect(() => {
    setName(currentName);
  }, [currentName, show]);

  const handleSave = () => {
    if (name.trim()) {
      onSave(name.trim());
      onHide();
    }
  };

  const handleLoad = (dashboard: Dashboard) => {
    onLoad(dashboard);
    onHide();
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <Modal show={show} onHide={onHide} centered>
      <Modal.Header
        closeButton
        style={{ borderBottom: "1px solid rgba(255,255,255,0.1)" }}
      >
        <Modal.Title>
          {mode === "save" ? "Save Dashboard" : "Load Dashboard"}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {mode === "save" ? (
          <Form.Group>
            <Form.Label className="fs-12 text-muted">Dashboard Name</Form.Label>
            <Form.Control
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Enter dashboard name"
              autoFocus
            />
          </Form.Group>
        ) : (
          <>
            {savedDashboards.length === 0 ? (
              <div className="text-center text-muted py-4">
                <i className="ri-folder-open-line fs-24 mb-2 d-block"></i>
                <span>No saved dashboards</span>
              </div>
            ) : (
              <ListGroup variant="flush">
                {savedDashboards.map((d) => (
                  <ListGroup.Item
                    key={d.id}
                    className="d-flex justify-content-between align-items-center bg-transparent border-bottom"
                    style={{ borderColor: "rgba(255,255,255,0.1) !important" }}
                  >
                    <div
                      className="flex-grow-1 cursor-pointer"
                      style={{ cursor: "pointer" }}
                      onClick={() => handleLoad(d)}
                    >
                      <div className="fw-medium">{d.name}</div>
                      <div className="d-flex align-items-center gap-2">
                        <span className="text-muted fs-11">
                          {formatDate(d.updatedAt)}
                        </span>
                        <Badge bg="secondary" className="fs-10">
                          {d.widgets.length} widgets
                        </Badge>
                      </div>
                    </div>
                    <Button
                      variant="link"
                      size="sm"
                      className="text-danger p-1"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(d.id);
                      }}
                    >
                      <i className="ri-delete-bin-line"></i>
                    </Button>
                  </ListGroup.Item>
                ))}
              </ListGroup>
            )}
          </>
        )}
      </Modal.Body>
      <Modal.Footer style={{ borderTop: "1px solid rgba(255,255,255,0.1)" }}>
        <Button variant="secondary" onClick={onHide}>
          Cancel
        </Button>
        {mode === "save" && (
          <Button
            variant="primary"
            onClick={handleSave}
            disabled={!name.trim()}
          >
            Save
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
}
