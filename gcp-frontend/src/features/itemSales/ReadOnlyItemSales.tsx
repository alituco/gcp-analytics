import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Form, Table } from "react-bootstrap";
import {
  createItemSalesApi,
  type ItemSalesBootstrap,
} from "./api/itemSalesApi";
import type { ItemSalesBrand } from "./brands";

export default function ReadOnlyItemSales({
  brand,
}: {
  brand: ItemSalesBrand;
}) {
  const api = useMemo(() => createItemSalesApi(brand), [brand]);
  const [data, setData] = useState<ItemSalesBootstrap | null>(null);
  const [groupId, setGroupId] = useState("");
  const [storeIds, setStoreIds] = useState<number[]>([]);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const group = data?.groups.find((value) => value.id === Number(groupId));
  useEffect(() => {
    let current = true;
    api
      .fetchItemSalesBootstrap()
      .then((value) => {
        if (!current) return;
        setData(value);
        setStoreIds(value.stores.map((store) => store.id));
        if (value.availableThrough) {
          setStartDate(value.availableThrough);
          setEndDate(value.availableThrough);
        }
      })
      .catch((reason) => {
        if (current && reason?.name !== "AbortError")
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to load item groups.",
          );
      });
    return () => {
      current = false;
      api.cancelPendingRequests();
    };
  }, [api]);
  async function download() {
    if (!group) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api.downloadItemSalesCsv({
        groupId: group.id,
        groupVersion: group.version,
        startDate,
        endDate,
        storeIds,
      });
      setNotice(
        result.warnings.length
          ? result.warnings.join(" ")
          : "Your download is ready.",
      );
    } catch (reason) {
      if (!(reason instanceof Error && reason.name === "AbortError"))
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to download this group. Refresh the page and try again.",
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="custom-card">
      <Card.Body>
        <h1 className="fs-20">Item Sales</h1>
        <p className="text-muted">
          View saved item groups and download their sales.
        </p>
        {error && (
          <Alert variant="danger" role="alert">
            {error}
          </Alert>
        )}
        {notice && <Alert variant="info">{notice}</Alert>}
        {!data ? (
          <p>Loading saved groups…</p>
        ) : (
          <>
            <Form.Group controlId="saved-item-group" className="mb-3">
              <Form.Label>Saved group</Form.Label>
              <Form.Select
                value={groupId}
                onChange={(event) => {
                  setGroupId(event.target.value);
                  setNotice("");
                }}
              >
                <option value="">Choose a group</option>
                {data.groups
                  .filter((value) => !value.archivedAt)
                  .map((value) => (
                    <option key={value.id} value={value.id}>
                      {value.name}
                    </option>
                  ))}
              </Form.Select>
            </Form.Group>
            {group && (
              <Table responsive size="sm">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Item ID</th>
                  </tr>
                </thead>
                <tbody>
                  {group.items.map((item) => (
                    <tr key={item.itemId}>
                      <td>{item.itemName}</td>
                      <td>{item.itemId}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            <div className="d-flex gap-3 flex-wrap mb-3">
              <Form.Group controlId="item-start">
                <Form.Label>Start date</Form.Label>
                <Form.Control
                  type="date"
                  value={startDate}
                  max={endDate || undefined}
                  onChange={(event) => setStartDate(event.target.value)}
                />
              </Form.Group>
              <Form.Group controlId="item-end">
                <Form.Label>End date</Form.Label>
                <Form.Control
                  type="date"
                  value={endDate}
                  min={startDate || undefined}
                  max={data.availableThrough || undefined}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </Form.Group>
            </div>
            <fieldset className="mb-3">
              <legend className="fs-14">Stores</legend>
              <Form.Check
                id="item-all-stores"
                label="All accessible stores"
                checked={
                  data.stores.length > 0 &&
                  storeIds.length === data.stores.length
                }
                onChange={(event) =>
                  setStoreIds(
                    event.target.checked
                      ? data.stores.map((store) => store.id)
                      : [],
                  )
                }
              />
              {data.stores.map((store) => (
                <Form.Check
                  id={`item-store-${store.id}`}
                  key={store.id}
                  label={store.name}
                  checked={storeIds.includes(store.id)}
                  onChange={(event) =>
                    setStoreIds((previous) =>
                      event.target.checked
                        ? [...previous, store.id]
                        : previous.filter((id) => id !== store.id),
                    )
                  }
                />
              ))}
            </fieldset>
            <Button
              disabled={
                busy ||
                !group ||
                !startDate ||
                !endDate ||
                startDate > endDate ||
                !storeIds.length
              }
              onClick={() => void download()}
            >
              {busy ? "Preparing…" : "Download CSV"}
            </Button>
          </>
        )}
      </Card.Body>
    </Card>
  );
}
