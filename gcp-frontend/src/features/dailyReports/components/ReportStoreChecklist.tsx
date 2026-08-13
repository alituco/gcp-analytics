import React, { useMemo, useState } from "react";
import { Button, Form, InputGroup, Spinner, Table } from "react-bootstrap";

export type ReportStoreChecklistColumn<TStore> = {
  key: string;
  label: React.ReactNode;
  width?: number | string;
  render: (store: TStore) => React.ReactNode;
};

type ReportStoreChecklistProps<TStore> = {
  idPrefix: string;
  stores: TStore[];
  selectedStoreIds: ReadonlySet<number>;
  getStoreId: (store: TStore) => number;
  getSearchText: (store: TStore) => string;
  renderStore: (store: TStore) => React.ReactNode;
  columns?: ReportStoreChecklistColumn<TStore>[];
  loading?: boolean;
  disabled?: boolean;
  emptyText: string;
  onToggleStore: (storeId: number) => void;
  onSetStoreSelection: (storeIds: number[], selected: boolean) => void;
};

function normalized(value: string): string {
  return value.trim().toLowerCase();
}

export default function ReportStoreChecklist<TStore>({
  idPrefix,
  stores,
  selectedStoreIds,
  getStoreId,
  getSearchText,
  renderStore,
  columns = [],
  loading = false,
  disabled = false,
  emptyText,
  onToggleStore,
  onSetStoreSelection,
}: ReportStoreChecklistProps<TStore>) {
  const [search, setSearch] = useState("");
  const query = normalized(search);
  const visibleStores = useMemo(
    () =>
      query
        ? stores.filter((store) =>
            normalized(getSearchText(store)).includes(query),
          )
        : stores,
    [getSearchText, query, stores],
  );
  const visibleStoreIds = useMemo(
    () => visibleStores.map(getStoreId),
    [getStoreId, visibleStores],
  );
  const allVisibleSelected =
    visibleStoreIds.length > 0 &&
    visibleStoreIds.every((storeId) => selectedStoreIds.has(storeId));
  const selectedCount = stores.reduce(
    (count, store) => count + Number(selectedStoreIds.has(getStoreId(store))),
    0,
  );
  const columnCount = 2 + columns.length;

  return (
    <>
      <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 p-3 border-bottom">
        <InputGroup size="sm" style={{ maxWidth: 360 }}>
          <InputGroup.Text>
            <i className="ri-search-line" />
          </InputGroup.Text>
          <Form.Control
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search stores"
            aria-label="Search stores"
          />
          {search ? (
            <Button
              variant="outline-secondary"
              onClick={() => setSearch("")}
              title="Clear search"
              aria-label="Clear store search"
            >
              <i className="ri-close-line" />
            </Button>
          ) : null}
        </InputGroup>
        <span className="text-muted fs-13">
          {query
            ? `${visibleStores.length} of ${stores.length} stores`
            : `${selectedCount} of ${stores.length} selected`}
        </span>
      </div>

      <div className="table-responsive" style={{ maxHeight: 520 }}>
        <Table hover className="mb-0 align-middle">
          <thead className="sticky-top bg-body">
            <tr>
              <th style={{ width: 72 }}>
                <Form.Check
                  id={`${idPrefix}-select-visible`}
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={() =>
                    onSetStoreSelection(visibleStoreIds, !allVisibleSelected)
                  }
                  disabled={disabled || visibleStoreIds.length === 0}
                  aria-label={
                    query ? "Select visible stores" : "Select all stores"
                  }
                />
              </th>
              <th>Store</th>
              {columns.map((column) => (
                <th key={column.key} style={{ width: column.width }}>
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td
                  colSpan={columnCount}
                  className="text-center text-muted py-4"
                >
                  <Spinner animation="border" size="sm" className="me-2" />
                  Loading stores
                </td>
              </tr>
            ) : visibleStores.length === 0 ? (
              <tr>
                <td
                  colSpan={columnCount}
                  className="text-center text-muted py-4"
                >
                  {stores.length === 0
                    ? emptyText
                    : "No stores match your search."}
                </td>
              </tr>
            ) : (
              visibleStores.map((store) => {
                const storeId = getStoreId(store);
                return (
                  <tr key={storeId}>
                    <td>
                      <Form.Check
                        id={`${idPrefix}-store-${storeId}`}
                        type="checkbox"
                        checked={selectedStoreIds.has(storeId)}
                        onChange={() => onToggleStore(storeId)}
                        disabled={disabled}
                        aria-label={`Include store ${storeId}`}
                      />
                    </td>
                    <td>{renderStore(store)}</td>
                    {columns.map((column) => (
                      <td key={column.key}>{column.render(store)}</td>
                    ))}
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>
      </div>
    </>
  );
}
