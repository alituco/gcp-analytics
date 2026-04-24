import React, { useState } from "react";
import { Row, Col, Form, Button, Modal, Badge } from "react-bootstrap";
import type { FilterState, CustomFilter, Store } from "../types";

interface FilterBarProps {
  filters: FilterState;
  onFiltersChange: (filters: FilterState) => void;
  customFilters: CustomFilter[];
  onSaveCustomFilter: (name: string, storeIds: string[]) => void;
  onDeleteCustomFilter: (id: string) => void;
  allStores: Store[];
  filterOptions: {
    regions: string[];
    franchisees: string[];
    salesBands: string[];
    geographies: string[];
  };
  storeOptions: string[];
  tagOptions: string[];
}

export default function FilterBar({
  filters,
  onFiltersChange,
  customFilters,
  onSaveCustomFilter,
  onDeleteCustomFilter,
  allStores,
  filterOptions,
  storeOptions,
  tagOptions,
}: FilterBarProps) {
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customFilterName, setCustomFilterName] = useState("");
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);

  const handleFilterChange = (key: keyof FilterState, value: string) => {
    onFiltersChange({
      ...filters,
      [key]: value,
      // Reset custom filter when changing other filters
      ...(key !== "customFilterId" ? { customFilterId: null } : {}),
    });
  };

  const handleCustomFilterSelect = (filterId: string) => {
    if (filterId === "create-new") {
      setSelectedStoreIds([]);
      setCustomFilterName("");
      setShowCustomModal(true);
    } else if (filterId) {
      onFiltersChange({
        region: "All Regions",
        franchisee: "All Franchisees",
        salesBand: "All Sales Bands",
        geography: "All Geographies",
        store: "All Stores",
        tag: "All Tags",
        customFilterId: filterId,
      });
    } else {
      onFiltersChange({
        ...filters,
        customFilterId: null,
      });
    }
  };

  const handleSaveCustomFilter = () => {
    if (customFilterName.trim() && selectedStoreIds.length > 0) {
      onSaveCustomFilter(customFilterName.trim(), selectedStoreIds);
      setShowCustomModal(false);
      setCustomFilterName("");
      setSelectedStoreIds([]);
    }
  };

  const toggleStoreSelection = (storeId: string) => {
    setSelectedStoreIds((prev) =>
      prev.includes(storeId)
        ? prev.filter((id) => id !== storeId)
        : [...prev, storeId],
    );
  };

  const activeCustomFilter = customFilters.find(
    (f) => f.id === filters.customFilterId,
  );

  return (
    <>
      <Row className="mb-4 g-3 align-items-end">
        <Col xs={12} sm={6} md={4} lg={2}>
          <Form.Label className="text-muted fs-12 mb-1">Region</Form.Label>
          <Form.Select
            size="sm"
            value={filters.region}
            onChange={(e) => handleFilterChange("region", e.target.value)}
            className="filter-select"
          >
            {filterOptions.regions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Form.Select>
        </Col>

        <Col xs={12} sm={6} md={4} lg={2}>
          <Form.Label className="text-muted fs-12 mb-1">Franchisee</Form.Label>
          <Form.Select
            size="sm"
            value={filters.franchisee}
            onChange={(e) => handleFilterChange("franchisee", e.target.value)}
            className="filter-select"
          >
            {filterOptions.franchisees.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </Form.Select>
        </Col>

        <Col xs={12} sm={6} md={4} lg={2}>
          <Form.Label className="text-muted fs-12 mb-1">Sales Band</Form.Label>
          <Form.Select
            size="sm"
            value={filters.salesBand}
            onChange={(e) => handleFilterChange("salesBand", e.target.value)}
            className="filter-select"
          >
            {filterOptions.salesBands.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Form.Select>
        </Col>

        <Col xs={12} sm={6} md={4} lg={2}>
          <Form.Label className="text-muted fs-12 mb-1">Geography</Form.Label>
          <Form.Select
            size="sm"
            value={filters.geography}
            onChange={(e) => handleFilterChange("geography", e.target.value)}
            className="filter-select"
          >
            {filterOptions.geographies.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </Form.Select>
        </Col>

        <Col xs={12} sm={6} md={4} lg={2}>
          <Form.Label className="text-muted fs-12 mb-1">Store</Form.Label>
          <Form.Select
            size="sm"
            value={filters.store ?? "All Stores"}
            onChange={(e) => handleFilterChange("store", e.target.value)}
            className="filter-select"
          >
            {storeOptions.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Form.Select>
        </Col>

        {tagOptions.length > 1 && (
          <Col xs={12} sm={6} md={4} lg={2}>
            <Form.Label className="text-muted fs-12 mb-1">Tag</Form.Label>
            <Form.Select
              size="sm"
              value={filters.tag ?? "All Tags"}
              onChange={(e) => handleFilterChange("tag", e.target.value)}
              className="filter-select"
            >
              {tagOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Form.Select>
          </Col>
        )}

        <Col xs={12} sm={6} md={4} lg={2}>
          <Form.Label className="text-muted fs-12 mb-1">Custom</Form.Label>
          <Form.Select
            size="sm"
            value={filters.customFilterId || ""}
            onChange={(e) => handleCustomFilterSelect(e.target.value)}
            className="filter-select"
          >
            <option value="">Select Custom...</option>
            {customFilters.map((cf) => (
              <option key={cf.id} value={cf.id}>
                {cf.name} ({cf.storeIds.length} stores)
              </option>
            ))}
            <option value="create-new">+ Create New Filter</option>
          </Form.Select>
        </Col>

        {activeCustomFilter && (
          <Col xs={12} sm={6} md={4} lg={2} className="d-flex align-items-end">
            <Badge bg="primary" className="me-2 py-2 px-3">
              {activeCustomFilter.name}
            </Badge>
            <Button
              variant="outline-danger"
              size="sm"
              onClick={() => {
                onDeleteCustomFilter(activeCustomFilter.id);
                onFiltersChange({ ...filters, customFilterId: null });
              }}
            >
              <i className="ri-delete-bin-line"></i>
            </Button>
          </Col>
        )}
      </Row>

      {/* Custom Filter Modal */}
      <Modal
        show={showCustomModal}
        onHide={() => setShowCustomModal(false)}
        size="lg"
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>Create Custom Filter</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Form.Group className="mb-3">
            <Form.Label>Filter Name</Form.Label>
            <Form.Control
              type="text"
              placeholder="Enter filter name..."
              value={customFilterName}
              onChange={(e) => setCustomFilterName(e.target.value)}
            />
          </Form.Group>

          <Form.Label>
            Select Stores ({selectedStoreIds.length} selected)
          </Form.Label>
          <div
            style={{
              maxHeight: "300px",
              overflowY: "auto",
              border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: "8px",
              padding: "12px",
            }}
          >
            <Row>
              {allStores.map((store) => (
                <Col key={store.storeId} xs={12} sm={6} md={4}>
                  <Form.Check
                    type="checkbox"
                    id={`store-${store.storeId}`}
                    label={`${store.storeName} (${store.storeId})`}
                    checked={selectedStoreIds.includes(store.storeId)}
                    onChange={() => toggleStoreSelection(store.storeId)}
                    className="mb-2"
                  />
                </Col>
              ))}
            </Row>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setShowCustomModal(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSaveCustomFilter}
            disabled={!customFilterName.trim() || selectedStoreIds.length === 0}
          >
            Save Filter
          </Button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
