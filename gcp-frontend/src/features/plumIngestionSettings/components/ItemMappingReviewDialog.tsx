import { useEffect, useState } from "react";
import { Alert, Button, Form, Modal, Table } from "react-bootstrap";

import {
  getDunnItemMappingReview,
  reviewDunnItemMapping,
} from "../api/plumIngestionSettingsApi";
import type {
  DunnItemMappingRun,
  DunnMappingCandidate,
  DunnMappingReview,
  DunnReviewCandidate,
} from "../api/types";

const pairKey = (c: DunnMappingCandidate) =>
  JSON.stringify([c.itemId, c.buttonName]);
const units = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function quantity(value: number | null) {
  return value === null ? "Unavailable" : units.format(value);
}
function money(cents: number | null) {
  return cents === null ? "Unavailable" : usd.format(cents / 100);
}
function sum(rows: DunnReviewCandidate[], field: "quantity" | "netSalesCents") {
  let value = 0;
  for (const row of rows) {
    const n = row[field];
    if (n === null) return null;
    value += n;
  }
  return value;
}

type Props = {
  runId: number;
  code: string;
  items: DunnItemMappingRun["items"];
  changeCode: (code: string) => void;
  close: () => void;
  onSaved: () => void;
};

export default function ItemMappingReviewDialog({
  runId,
  code,
  items,
  changeCode,
  close,
  onSaved,
}: Props) {
  const [search, setSearch] = useState("");
  const [response, setResponse] = useState<{
    query: string;
    data: DunnMappingReview;
  } | null>(null);
  const [loadFailure, setLoadFailure] = useState<{
    query: string;
    message: string;
  } | null>(null);
  const [selected, setSelected] = useState<DunnReviewCandidate[]>([]);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const term = search.trim();
  const item = items.find((entry) => entry.code === code);

  useEffect(() => {
    const abort = new AbortController();
    const timer = window.setTimeout(
      async () => {
        try {
          const data = await getDunnItemMappingReview(
            runId,
            code,
            term,
            abort.signal,
          );
          if (abort.signal.aborted) return;
          setResponse({ query: term, data });
          setLoadFailure(null);
          const received = new Map(data.candidates.map((c) => [pairKey(c), c]));
          setSelected((old) => old.map((c) => received.get(pairKey(c)) ?? c));
        } catch (e) {
          if (!abort.signal.aborted)
            setLoadFailure({
              query: term,
              message:
                e instanceof Error ? e.message : "Could not load Plum items.",
            });
        }
      },
      term ? 250 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [runId, code, term, attempt]);

  const report = response?.data;
  const results = response?.query === term ? response.data : null;
  const error = loadFailure?.query === term ? loadFailure.message : null;
  const selectedKeys = new Set(selected.map(pairKey));
  const resultKeys = new Set(results?.candidates.map(pairKey));
  const otherSelected = selected.filter((c) => !resultKeys.has(pairKey(c)));

  function toggle(candidate: DunnReviewCandidate) {
    const key = pairKey(candidate);
    setSelected((old) =>
      old.some((c) => pairKey(c) === key)
        ? old.filter((c) => pairKey(c) !== key)
        : [...old, candidate],
    );
    setSaveError("");
  }

  async function save() {
    if (!item || !selected.length || saving) return;
    setSaving(true);
    setSaveError("");
    try {
      await reviewDunnItemMapping(runId, code, selected);
      onSaved();
    } catch (e) {
      setSaveError(
        e instanceof Error ? e.message : "Could not save the mapping.",
      );
      setSaving(false);
    }
  }

  function candidateRow(c: DunnReviewCandidate) {
    return (
      <tr key={pairKey(c)}>
        <td>
          <Form.Check
            type="checkbox"
            aria-label={`Select ${c.itemId} · ${c.buttonName}`}
            checked={selectedKeys.has(pairKey(c))}
            onChange={() => toggle(c)}
            disabled={saving}
          />
        </td>
        <td>{c.itemId}</td>
        <td>{c.buttonName}</td>
        <td className="text-end">{quantity(c.quantity)}</td>
        <td className="text-end">{money(c.netSalesCents)}</td>
      </tr>
    );
  }

  return (
    <Modal
      show
      size="lg"
      centered
      scrollable
      onHide={() => {
        if (!saving) close();
      }}
      aria-labelledby="item-mapping-title"
    >
      <Modal.Header closeButton={!saving}>
        <Modal.Title id="item-mapping-title">Review item mapping</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {saveError && (
          <Alert variant="danger" role="alert">
            {saveError}
          </Alert>
        )}
        {items.length > 1 && (
          <Form.Group controlId="review-product" className="mb-3">
            <Form.Label>xFormity product</Form.Label>
            <Form.Select
              value={code}
              disabled={saving}
              onChange={(e) => changeCode(e.target.value)}
            >
              {items.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.code} · {p.name}
                </option>
              ))}
            </Form.Select>
          </Form.Group>
        )}
        {item ? (
          <>
            {items.length <= 1 && (
              <p className="mb-2">
                <strong>{item.name}</strong>
                <br />
                <span className="text-muted">xFormity code {code}</span>
              </p>
            )}
            {report && (
              <p className="small text-muted mb-3">
                All Dunn stores · {report.businessDate}
              </p>
            )}
            <Form.Group controlId="search-plum-items" className="mb-3">
              <Form.Label>Search Plum items</Form.Label>
              <Form.Control
                type="search"
                placeholder="Receipt name or item ID"
                value={search}
                maxLength={300}
                disabled={saving}
                onChange={(e) => setSearch(e.target.value)}
              />
            </Form.Group>
            <div className="fw-semibold mb-1">
              {term ? "Search results" : "Suggested matches"}
            </div>
            {!term && (
              <p className="small text-muted mb-2">
                Matched by item code or receipt name.
              </p>
            )}
            <div
              className="table-responsive mb-2"
              style={{ maxHeight: "min(42vh, 24rem)", overflowY: "auto" }}
            >
              <Table size="sm" className="align-middle mb-0">
                <thead
                  className="sticky-top"
                  style={{ background: "var(--custom-white)" }}
                >
                  <tr>
                    <th>
                      <span className="visually-hidden">Select</span>
                    </th>
                    <th>Plum ID</th>
                    <th>Receipt name</th>
                    <th className="text-end">Quantity</th>
                    <th className="text-end">Net sales</th>
                  </tr>
                </thead>
                <tbody>
                  {error ? (
                    <tr>
                      <td colSpan={5} role="alert">
                        {error}{" "}
                        <Button
                          size="sm"
                          variant="link"
                          onClick={() => {
                            setLoadFailure(null);
                            setAttempt((a) => a + 1);
                          }}
                        >
                          Retry
                        </Button>
                      </td>
                    </tr>
                  ) : !results ? (
                    <tr>
                      <td colSpan={5} className="text-muted" role="status">
                        Loading Plum items…
                      </td>
                    </tr>
                  ) : results.candidates.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-muted">
                        {term
                          ? "No Plum items found."
                          : "No suggested matches. Search by receipt name or item ID."}
                      </td>
                    </tr>
                  ) : (
                    results.candidates.map(candidateRow)
                  )}
                  {!!otherSelected.length && (
                    <>
                      <tr>
                        <th colSpan={5} scope="rowgroup">
                          Selected from other results
                        </th>
                      </tr>
                      {otherSelected.map(candidateRow)}
                    </>
                  )}
                </tbody>
                <tfoot
                  className="sticky-bottom"
                  style={{ background: "var(--custom-white)" }}
                >
                  <tr>
                    <th colSpan={3} scope="row">
                      Selected ({selected.length})
                    </th>
                    <td className="text-end">
                      {quantity(sum(selected, "quantity"))}
                    </td>
                    <td className="text-end">
                      {money(sum(selected, "netSalesCents"))}
                    </td>
                  </tr>
                  <tr>
                    <th colSpan={3} scope="row">
                      xFormity
                    </th>
                    <td className="text-end">
                      {report ? quantity(report.quantity) : "—"}
                    </td>
                    <td className="text-end">
                      {report ? money(report.netSalesCents) : "—"}
                    </td>
                  </tr>
                </tfoot>
              </Table>
            </div>
            {results?.hasMore && (
              <p className="small text-muted mb-0">
                Refine your search to see more matches.
              </p>
            )}
          </>
        ) : (
          <p>This product is no longer awaiting review.</p>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" disabled={saving} onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!item || !selected.length || saving}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
