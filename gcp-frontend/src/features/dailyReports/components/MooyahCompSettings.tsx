import { useEffect, useState } from "react";
import { Alert, Button, Card, Form, Spinner } from "react-bootstrap";
import { accessFetch } from "@/src/lib/access/client";
import {
  getMooyahReportStores,
  mooyahStoreSettingsPath,
  type MooyahReportStore,
} from "../mooyahStoreSettingsApi";
import ReportStoreChecklist from "./ReportStoreChecklist";

type StoreDraft = Partial<Pick<MooyahReportStore, "comp" | "included">>;

type StoreCompResponse = {
  stores: MooyahReportStore[];
  updatedCount?: number;
};

export default function MooyahCompSettings() {
  const [stores, setStores] = useState<MooyahReportStore[]>([]);
  const [draft, setDraft] = useState<Record<number, StoreDraft>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    getMooyahReportStores(controller.signal)
      .then(({ stores }) => {
        if (!controller.signal.aborted) setStores(stores);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(
            "Could not load MOOYAH store settings. Refresh and try again.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  const selectedStoreIds = new Set(
    stores
      .filter((store) => draft[store.storeIdNum]?.included ?? store.included)
      .map((store) => store.storeIdNum),
  );
  const changes = stores.flatMap(({ storeIdNum, comp, included }) => {
    const next = draft[storeIdNum];
    if (!next) return [];
    const change: StoreDraft = {};
    if (next.comp !== undefined && next.comp !== comp) change.comp = next.comp;
    if (next.included !== undefined && next.included !== included)
      change.included = next.included;
    return Object.keys(change).length ? [{ storeIdNum, ...change }] : [];
  });

  function setStoreSelection(storeIds: number[], included: boolean) {
    setDraft((previous) => {
      const next = { ...previous };
      for (const storeId of storeIds) {
        next[storeId] = { ...previous[storeId], included };
      }
      return next;
    });
    setMessage("");
  }

  async function save() {
    if (saving || changes.length === 0) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const response = await accessFetch(mooyahStoreSettingsPath, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stores: changes }),
      });
      if (!response.ok) throw new Error("Store settings update failed");
      const updated: StoreCompResponse = await response.json();
      setStores(updated.stores);
      setDraft({});
      setMessage("Store checklist saved.");
    } catch {
      setError("Could not save MOOYAH store settings. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="custom-card mt-3">
      <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
        <Card.Title className="mb-0">Store Checklist</Card.Title>
        <Button
          size="sm"
          variant="primary"
          onClick={() => void save()}
          disabled={loading || saving || changes.length === 0}
        >
          {saving ? (
            <Spinner animation="border" size="sm" className="me-2" />
          ) : (
            <i className="ri-save-line me-2" aria-hidden="true" />
          )}
          Save Settings
        </Button>
      </Card.Header>
      <Card.Body className="p-0">
        {error && (
          <Alert variant="danger" className="m-3 mb-0">
            {error}
          </Alert>
        )}
        {message && (
          <Alert variant="success" className="m-3 mb-0" role="status">
            {message}
          </Alert>
        )}
        <ReportStoreChecklist
          idPrefix="mooyah-report"
          stores={stores}
          selectedStoreIds={selectedStoreIds}
          onToggleStore={(storeId) =>
            setStoreSelection([storeId], !selectedStoreIds.has(storeId))
          }
          onSetStoreSelection={setStoreSelection}
          disabled={saving}
          getStoreId={(store) => store.storeIdNum}
          getSearchText={(store) =>
            `${store.storeIdNum} ${store.storeKey} ${store.displayName}`
          }
          renderStore={(store) => (
            <div className="fw-semibold">
              #{store.storeIdNum} {store.displayName}
            </div>
          )}
          columns={[
            {
              key: "comp",
              label: "Comp classification",
              width: 180,
              render: (store) => {
                const comp = draft[store.storeIdNum]?.comp ?? store.comp;
                return (
                  <Form.Check
                    id={`mooyah-comp-${store.storeIdNum}`}
                    type="switch"
                    checked={comp}
                    onChange={(event) => {
                      const nextComp = event.target.checked;
                      setDraft((previous) => ({
                        ...previous,
                        [store.storeIdNum]: {
                          ...previous[store.storeIdNum],
                          comp: nextComp,
                        },
                      }));
                      setMessage("");
                    }}
                    disabled={saving}
                    aria-label={`${store.displayName} #${store.storeIdNum} comp classification`}
                    label={comp ? "Comp" : "Non-comp"}
                  />
                );
              },
            },
          ]}
          loading={loading}
          emptyText="No MOOYAH stores available."
        />
      </Card.Body>
    </Card>
  );
}
