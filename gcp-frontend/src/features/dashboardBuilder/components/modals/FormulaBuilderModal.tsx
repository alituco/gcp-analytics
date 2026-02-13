import React, { useState, useEffect, useMemo } from "react";
import { Modal, Button, Form, Badge, Alert } from "react-bootstrap";
import type { CalculatedField, DataSourceKey, FormatType } from "../../types";
import { dataFields, dataSourceLabels } from "../../data/fieldRegistry";
import { useFormulaEngine } from "../../hooks/useFormulaEngine";

interface FormulaBuilderModalProps {
  show: boolean;
  field: CalculatedField | null;
  existingFields: CalculatedField[];
  onHide: () => void;
  onSave: (field: CalculatedField) => void;
  onDelete?: (id: string) => void;
}

const OPERATORS = ["+", "-", "*", "/", "(", ")"];
const FUNCTIONS = ["SUM", "AVG", "MAX", "MIN", "ABS", "ROUND"];

const FORMAT_OPTIONS: { value: FormatType; label: string }[] = [
  { value: "currency", label: "Currency ($)" },
  { value: "number", label: "Number" },
  { value: "percent", label: "Percentage (%)" },
  { value: "compact", label: "Compact (K/M)" },
];

export default function FormulaBuilderModal({
  show,
  field,
  existingFields,
  onHide,
  onSave,
  onDelete,
}: FormulaBuilderModalProps) {
  const [name, setName] = useState("");
  const [formula, setFormula] = useState("");
  const [format, setFormat] = useState<FormatType>("number");
  const [dataSource, setDataSource] = useState<DataSourceKey>("dailySales");

  const { validateFormula, getFormulaPreview, getFormulaDependencies } =
    useFormulaEngine();

  useEffect(() => {
    if (field) {
      setName(field.name);
      setFormula(field.formula);
      setFormat(field.format);
    } else {
      setName("");
      setFormula("");
      setFormat("number");
    }
  }, [field, show]);

  const availableFieldIds = useMemo(() => dataFields.map((f) => f.id), []);

  const validation = useMemo(
    () => validateFormula(formula, availableFieldIds),
    [formula, availableFieldIds, validateFormula],
  );

  const preview = useMemo(
    () => (validation.valid ? getFormulaPreview(formula, dataSource) : null),
    [formula, dataSource, validation.valid, getFormulaPreview],
  );

  const insertField = (fieldId: string) => {
    setFormula(
      (prev) => prev + (prev && !prev.endsWith(" ") ? " " : "") + fieldId,
    );
  };

  const insertOperator = (op: string) => {
    setFormula((prev) => prev + " " + op + " ");
  };

  const insertFunction = (fn: string) => {
    setFormula((prev) => prev + fn + "(");
  };

  const handleSave = () => {
    if (!name.trim() || !validation.valid) return;

    const newField: CalculatedField = {
      id: field?.id || `calc_${Date.now()}`,
      name: name.trim(),
      formula,
      format,
      dependencies: getFormulaDependencies(formula),
    };

    onSave(newField);
    onHide();
  };

  const handleDelete = () => {
    if (field && onDelete) {
      onDelete(field.id);
      onHide();
    }
  };

  return (
    <Modal show={show} onHide={onHide} size="lg" centered>
      <Modal.Header
        closeButton
        style={{ borderBottom: "1px solid rgba(255,255,255,0.1)" }}
      >
        <Modal.Title>
          {field ? "Edit Calculated Field" : "Create Calculated Field"}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {/* Field Name */}
        <Form.Group className="mb-3">
          <Form.Label className="fs-12 text-muted">Field Name</Form.Label>
          <Form.Control
            size="sm"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Average Ticket"
          />
        </Form.Group>

        {/* Formula Input */}
        <Form.Group className="mb-3">
          <Form.Label className="fs-12 text-muted">Formula</Form.Label>
          <Form.Control
            as="textarea"
            rows={3}
            value={formula}
            onChange={(e) => setFormula(e.target.value)}
            placeholder="e.g., sales / traffic"
            style={{
              fontFamily: "monospace",
              backgroundColor: "#19191c",
              border:
                validation.valid || !formula
                  ? "1px solid rgba(255,255,255,0.1)"
                  : "1px solid #ef4444",
            }}
          />
          {!validation.valid && formula && (
            <div className="text-danger fs-11 mt-1">
              <i className="ri-error-warning-line me-1"></i>
              {validation.error}
            </div>
          )}
        </Form.Group>

        {/* Available Fields */}
        <Form.Group className="mb-3">
          <Form.Label className="fs-12 text-muted">Available Fields</Form.Label>
          <div className="d-flex flex-wrap gap-1">
            {dataFields.slice(0, 12).map((f) => (
              <Badge
                key={f.id}
                bg="secondary"
                className="cursor-pointer"
                style={{ cursor: "pointer" }}
                onClick={() => insertField(f.id)}
              >
                {f.label}
              </Badge>
            ))}
          </div>
        </Form.Group>

        {/* Operators */}
        <Form.Group className="mb-3">
          <Form.Label className="fs-12 text-muted">Operators</Form.Label>
          <div className="d-flex gap-2">
            {OPERATORS.map((op) => (
              <Button
                key={op}
                size="sm"
                variant="outline-secondary"
                onClick={() => insertOperator(op)}
                style={{ width: 36, fontFamily: "monospace" }}
              >
                {op}
              </Button>
            ))}
          </div>
        </Form.Group>

        {/* Functions */}
        <Form.Group className="mb-3">
          <Form.Label className="fs-12 text-muted">Functions</Form.Label>
          <div className="d-flex gap-2 flex-wrap">
            {FUNCTIONS.map((fn) => (
              <Button
                key={fn}
                size="sm"
                variant="outline-secondary"
                onClick={() => insertFunction(fn)}
                style={{ fontFamily: "monospace", fontSize: "11px" }}
              >
                {fn}()
              </Button>
            ))}
          </div>
        </Form.Group>

        {/* Format */}
        <Form.Group className="mb-3">
          <Form.Label className="fs-12 text-muted">Result Format</Form.Label>
          <Form.Select
            size="sm"
            value={format}
            onChange={(e) => setFormat(e.target.value as FormatType)}
          >
            {FORMAT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Form.Select>
        </Form.Group>

        {/* Preview Data Source */}
        <Form.Group className="mb-3">
          <Form.Label className="fs-12 text-muted">
            Preview with Data Source
          </Form.Label>
          <Form.Select
            size="sm"
            value={dataSource}
            onChange={(e) => setDataSource(e.target.value as DataSourceKey)}
          >
            {Object.entries(dataSourceLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Form.Select>
        </Form.Group>

        {/* Preview Result */}
        {validation.valid && preview && (
          <Alert variant="success" className="mb-0">
            <div className="d-flex justify-content-between align-items-center">
              <span className="text-muted fs-12">Preview Result:</span>
              <span className="fw-semibold">{preview}</span>
            </div>
          </Alert>
        )}
      </Modal.Body>
      <Modal.Footer style={{ borderTop: "1px solid rgba(255,255,255,0.1)" }}>
        {field && onDelete && (
          <Button variant="danger" onClick={handleDelete} className="me-auto">
            Delete Field
          </Button>
        )}
        <Button variant="secondary" onClick={onHide}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={handleSave}
          disabled={!name.trim() || !validation.valid}
        >
          {field ? "Save Changes" : "Create Field"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
