import React from "react";
import { Row, Col, Form } from "react-bootstrap";
import type { FilterState } from "../types";

interface FilterBarProps {
  filters: FilterState;
  onFiltersChange: (filters: FilterState) => void;
  filterOptions: {
    regions: string[];
    franchisees: string[];
    salesBands: string[];
  };
  storeOptions: string[];
  tagOptions: string[];
}

export default function FilterBar({
  filters,
  onFiltersChange,
  filterOptions,
  storeOptions,
  tagOptions,
}: FilterBarProps) {
  const handleFilterChange = (key: keyof FilterState, value: string) => {
    onFiltersChange({
      ...filters,
      [key]: value,
      customFilterId: null,
    });
  };

  return (
    <Row className="mb-4 g-3 align-items-end">
      <Col xs={12} sm={6} md={3}>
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

      <Col xs={12} sm={6} md={3}>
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

      <Col xs={12} sm={6} md={3}>
        <Form.Label className="text-muted fs-12 mb-1">
          LY Sales Quartile
        </Form.Label>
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

      <Col xs={12} sm={6} md={3}>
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
        <Col xs={12} sm={6} md={3}>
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
    </Row>
  );
}
