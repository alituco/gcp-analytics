import { useEffect, useRef, useState } from "react";
import { channelApi } from "./channelApi";
import { CustomerOrderRouting } from "./CustomerOrderRouting";
import {
  CHANNEL_LABELS,
  auditActor,
  channelLabel,
  type ChannelAccount,
  type ChannelAssignment,
  type ChannelAuditEvent,
  type ChannelPreview,
} from "./channelMapping";
import { customerMappingApi, type MappedCustomer } from "./customerMappingApi";
import {
  customerAssignment,
  newCompanyAssignment,
  removeCustomerAssignment,
} from "./customerMappingPresentation";
import { reviewActor } from "./workbookReviewPresentation";
import { formatDate, formatMoney } from "./utils";
import type { BusinessChannel } from "./types";
import { Skeleton } from "./LoadingSkeleton";
import { useDashboardResource } from "./dashboardSession";
import styles from "./Customers.module.css";

type CustomerChange = "company" | "mapping" | "order";
const categories = Object.entries(CHANNEL_LABELS).filter(
  ([value]) => value !== "unclassified",
);
const money = (value: number | null, currency?: string | null) =>
  value === null ? "Unavailable" : formatMoney(value, currency ?? "USD");
const shortId = (id: string) => id.split("/").at(-1) ?? id;
const savedTime = (value: string) =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Chicago",
  }).format(new Date(value));

export function CustomerMappingForm({
  customer,
  accounts,
  onCancel,
  onSaved,
  onNewCompany,
  preferredAccountId,
  removing = false,
}: {
  customer?: MappedCustomer;
  accounts: ChannelAccount[];
  onCancel: () => void;
  onSaved: (companyName?: string) => void;
  onNewCompany?: () => void;
  preferredAccountId?: string;
  removing?: boolean;
}) {
  const [kind, setKind] = useState<"company" | "channel">(
    customer?.mapping?.channel && !customer.mapping.accountId
      ? "channel"
      : "company",
  );
  const [accountId, setAccountId] = useState(
    customer?.mapping?.accountId ?? "",
  );
  useEffect(() => {
    if (preferredAccountId) {
      setAccountId(preferredAccountId);
      setKind("company");
      setPreview(null);
    }
  }, [preferredAccountId]);
  const [channel, setChannel] = useState<BusinessChannel | "">(
    customer?.mapping?.channel ?? "",
  );
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [review, setReview] = useState(
    customer?.mapping?.requireReview ?? false,
  );
  const [preview, setPreview] = useState<{
    key: string;
    value: ChannelPreview;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedAccount =
    accounts.find((account) => account.id === accountId) ?? null;
  const assignment: ChannelAssignment = customer
    ? removing
      ? removeCustomerAssignment(customer, reason)
      : customerAssignment(
          customer,
          kind === "company" ? selectedAccount : null,
          channel,
          review,
          reason,
        )
    : newCompanyAssignment(name, channel as BusinessChannel, reason);
  const key = JSON.stringify(assignment);
  const currentPreview = preview?.key === key ? preview.value : null;
  const valid =
    reason.trim().length >= 3 &&
    reason.trim().length <= 500 &&
    (customer
      ? removing
        ? !!customer.mapping
        : kind === "company"
          ? !!selectedAccount
          : !!channel
      : name.trim().length > 0 && !!channel);
  const run = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      if (currentPreview) {
        await channelApi.save(assignment, currentPreview);
        onSaved(customer ? undefined : name.trim());
      } else {
        const value = await channelApi.preview(assignment);
        setPreview({ key, value });
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to save this mapping.",
      );
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className={`${styles.page} ${styles.mapping}`}
      aria-label={
        removing
          ? "Remove customer mapping"
          : customer
            ? "Link customer"
            : "Create company"
      }
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      <div className={styles.sectionHeading}>
        <h3>
          {removing
            ? "Remove customer mapping"
            : customer
              ? "Link to company"
              : "New company"}
        </h3>
        <button
          className={styles.link}
          type="button"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
      <fieldset disabled={busy} className={styles.fields}>
        {!customer && (
          <label>
            Company name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={150}
              placeholder="e.g. Brown’s Ice Cream"
              required
            />
          </label>
        )}
        {customer && !removing && (
          <label>
            Link to
            <select
              aria-label="Link to"
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as "company" | "channel")
              }
            >
              <option value="company">Company</option>
              <option value="channel">Channel directly</option>
            </select>
          </label>
        )}
        {removing ? null : customer && kind === "company" ? (
          <label>
            Company
            <select
              aria-label="Company"
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              required
            >
              <option value="">Choose company</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {channelLabel(account.channel)}
                </option>
              ))}
            </select>
            {onNewCompany && (
              <button
                type="button"
                className={styles.link}
                onClick={onNewCompany}
              >
                + Create company
              </button>
            )}
          </label>
        ) : (
          <label>
            Channel
            <select
              aria-label="Channel"
              value={channel}
              onChange={(event) =>
                setChannel(event.target.value as BusinessChannel)
              }
              required
            >
              <option value="">Choose channel</option>
              {categories.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={styles.wide}>
          Reason
          <input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            minLength={3}
            maxLength={500}
            placeholder={
              removing
                ? "Why remove this customer’s mapping?"
                : "e.g. Confirmed company for this customer"
            }
            required
          />
        </label>
        {!removing && customer?.mapping?.requireReview && (
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={review}
              onChange={(event) => setReview(event.target.checked)}
            />
            Review each order
          </label>
        )}
      </fieldset>
      {customer && (
        <p className={styles.muted}>
          {removing
            ? `This customer will no longer be linked to ${customer.accountName || "a saved channel"}. Existing and future orders return to automatic classification.`
            : kind === "company" && selectedAccount?.requireReview
              ? "This company requires individual order review."
              : review
                ? "This customer requires individual order review."
                : "Existing and future orders follow this mapping."}{" "}
          Saved order exclusions and historical workbook flags stay in place.
        </p>
      )}
      {currentPreview && (
        <section className={styles.preview} aria-label="Mapping preview">
          <h4>{customer ? "Before you save" : "Company ready to create"}</h4>
          <p>
            {currentPreview.affectedOrders} existing orders affected ·{" "}
            {currentPreview.preservedOverrides} individual order assignments
            kept
          </p>
          {currentPreview.moves.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>From</th>
                  <th>To</th>
                  <th>Orders</th>
                  <th>Products before discounts</th>
                </tr>
              </thead>
              <tbody>
                {currentPreview.moves.map((move, index) => (
                  <tr key={index}>
                    <td>{channelLabel(move.from)}</td>
                    <td>{channelLabel(move.to)}</td>
                    <td>{move.orders}</td>
                    <td>{money(move.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className={styles.muted}>
            {removing
              ? "The preview shows each order’s automatic channel after removal. Product values are before discounts; sales recalculate using each channel’s pricing rules."
              : "Sales recalculate using the selected channel’s pricing rules."}
          </p>
        </section>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <span>
          {!customer
            ? "Creates a company in this dashboard."
            : "Only this customer’s mapping changes."}
        </span>
        <button
          className={styles.primary}
          type="submit"
          disabled={!valid || busy}
        >
          {busy
            ? "Working…"
            : currentPreview
              ? customer
                ? removing
                  ? "Save removal"
                  : "Save mapping"
                : "Create company"
              : removing
                ? "Preview removal"
                : "Preview changes"}
        </button>
      </div>
    </form>
  );
}

function CustomerDetail({
  customer,
  accounts,
  onBack,
  onChanged,
  preferredCompany,
  accountsReady,
}: {
  customer: MappedCustomer;
  accounts: ChannelAccount[];
  accountsReady: boolean;
  onBack: () => void;
  onChanged: (kind?: CustomerChange) => void;
  preferredCompany?: ChannelAccount | null;
}) {
  const [page, setPage] = useState(1);
  const {
    data,
    error: ordersError,
    refresh,
  } = useDashboardResource(`customer-orders:${customer.id}:${page}`, (signal) =>
    customerMappingApi.orders(customer.id, page, signal),
  );
  const [editing, setEditing] = useState(
    !customer.mapping || !!preferredCompany,
  );
  const [removing, setRemoving] = useState(false);
  const [preferredConsumed, setPreferredConsumed] = useState(false);
  const [creatingCompany, setCreatingCompany] = useState(false);
  const [createdCompanyName, setCreatedCompanyName] = useState<string>();
  const [review, setReview] = useState<{
    orderId: string;
  } | null>(null);
  const [historyError, setHistoryError] = useState("");
  const error = ordersError || historyError;
  const [history, setHistory] = useState<ChannelAuditEvent[] | null>(null);
  const [success, setSuccess] = useState("");
  const current = data?.customer ?? customer;
  const changed = (kind: CustomerChange = "mapping") => {
    setHistory(null);
    setHistoryError("");
    onChanged(kind);
  };
  if (review)
    return (
      <CustomerOrderRouting
        orderId={review.orderId}
        onBack={() => setReview(null)}
        onSaved={() => {
          setReview(null);
          setSuccess("Order sales updated.");
          changed("order");
        }}
      />
    );
  return (
    <section className={styles.detail} aria-label="Customer details">
      <button className={styles.back} onClick={onBack}>
        ← All customers
      </button>
      <div className={styles.sectionHeading}>
        <div>
          <h2>{current.name || "Unnamed customer"}</h2>
          <p>{current.email || current.company || "Shopify customer"}</p>
          <small>Customer ID {shortId(current.id)}</small>
        </div>
        <div className={styles.mappingActions}>
          <button
            className={styles.secondary}
            onClick={() => {
              setCreatingCompany(false);
              setRemoving(false);
              setEditing((value) => removing || !value);
            }}
          >
            {current.mapping ? "Edit mapping" : "Link to company"}
          </button>
          {current.mapping && (
            <button
              className={styles.removeMapping}
              onClick={() => {
                setCreatingCompany(false);
                setRemoving(true);
                setEditing(true);
              }}
            >
              Remove mapping
            </button>
          )}
        </div>
      </div>
      <div className={styles.mappingSummary}>
        <div>
          <span>Company</span>
          <strong>{current.accountName ?? "Not linked"}</strong>
        </div>
        <div>
          <span>Channel</span>
          <strong>
            {current.channel ? channelLabel(current.channel) : "Not mapped"}
          </strong>
        </div>
        <div>
          <span>Captured orders</span>
          <strong>{current.orderCount.toLocaleString()}</strong>
        </div>
      </div>
      {success && (
        <p className={styles.success} role="status">
          ✓ {success}
        </p>
      )}
      {editing && !accountsReady && <Skeleton width="100%" height={160} />}
      {editing && accountsReady && (
        <>
          {creatingCompany && (
            <CustomerMappingForm
              accounts={accounts}
              onCancel={() => setCreatingCompany(false)}
              onSaved={(name) => {
                setCreatedCompanyName(name);
                setCreatingCompany(false);
                setSuccess("Company created. Save the customer link below.");
                onChanged("company");
              }}
            />
          )}
          <div hidden={creatingCompany}>
            <CustomerMappingForm
              key={`${current.id}:${current.accountId}:${current.channel}:${current.mapping?.requireReview}:${removing}`}
              customer={current}
              accounts={accounts}
              removing={removing}
              onNewCompany={
                removing ? undefined : () => setCreatingCompany(true)
              }
              preferredAccountId={
                accounts.find((account) => account.name === createdCompanyName)
                  ?.id ?? (preferredConsumed ? undefined : preferredCompany?.id)
              }
              onCancel={() => {
                setEditing(false);
                setRemoving(false);
              }}
              onSaved={() => {
                setEditing(false);
                setRemoving(false);
                setCreatedCompanyName(undefined);
                setPreferredConsumed(true);
                setSuccess(
                  removing
                    ? "Customer mapping removed."
                    : "Customer mapping saved.",
                );
                changed();
              }}
            />
          </div>
        </>
      )}
      <div className={styles.sectionHeading}>
        <h3>Orders</h3>
        <span>All captured dates</span>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}{" "}
          <button
            className={styles.link}
            onClick={() => {
              setHistoryError("");
              refresh();
            }}
          >
            Retry
          </button>
        </p>
      ) : !data ? (
        <Skeleton width="100%" height={200} />
      ) : (
        <>
          <div className={styles.orderTable}>
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Channel</th>
                  <th>If included</th>
                  <th>Counted</th>
                  <th>Status</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <a
                        href={order.shopifyUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {order.number} ↗
                      </a>
                      <small>{formatDate(order.date)}</small>
                    </td>
                    <td>{channelLabel(order.channel)}</td>
                    <td>{money(order.recordedSales, order.currency)}</td>
                    <td className={styles.amount}>
                      {money(order.countedSales, order.currency)}
                    </td>
                    <td>
                      <span
                        className={
                          order.state === "included"
                            ? styles.included
                            : styles.excluded
                        }
                      >
                        {order.state === "included"
                          ? "Counted"
                          : order.state === "pending"
                            ? "Needs review"
                            : "Not counted"}
                      </span>
                      <small>
                        {order.reviewSource === "workbook"
                          ? "Workbook flag"
                          : order.reviewSource === "order"
                            ? "Order override"
                            : "Automatic"}
                      </small>
                      {order.savedAt && (
                        <small>
                          {order.actor
                            ? reviewActor(order.actor)
                            : "Administrator"}{" "}
                          · {formatDate(order.savedAt.slice(0, 10))}
                        </small>
                      )}
                    </td>
                    <td>
                      <div className={styles.orderActions}>
                        <button
                          className={styles.link}
                          aria-label={`Review ${order.number}`}
                          onClick={() => setReview({ orderId: order.id })}
                        >
                          Review sales
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.orders.length && (
            <p className={styles.empty}>
              No captured orders for this customer.
            </p>
          )}
          <Pagination
            page={page}
            total={data.total}
            hasMore={data.hasMore}
            onPage={setPage}
          />
        </>
      )}
      <details
        className={styles.history}
        onToggle={async (event) => {
          if (event.currentTarget.open && history === null) {
            try {
              const result = await channelApi.audit(undefined, current.id);
              setHistory(
                result.events.filter(
                  (item) =>
                    item.after?.customerId === current.id ||
                    item.before?.customerId === current.id,
                ),
              );
            } catch (caught) {
              setHistoryError(
                caught instanceof Error
                  ? caught.message
                  : "Unable to load mapping history.",
              );
            }
          }
        }}
      >
        <summary>Mapping history</summary>
        {history === null ? (
          <p>Loading…</p>
        ) : history.length ? (
          history.map((item) => (
            <div key={item.id}>
              <strong>
                {item.action === "customer"
                  ? item.after
                    ? "Customer mapping updated"
                    : "Customer mapping removed"
                  : item.action === "customer_order_routing"
                    ? "Order sales destination updated"
                    : item.action === "order_shipping"
                      ? "Order shipping updated"
                      : item.action}
              </strong>
              <span>{item.reason}</span>
              <small>
                Changed by {auditActor(item)} · {savedTime(item.createdAt)} CT
              </small>
            </div>
          ))
        ) : (
          <p>No recent saved mapping changes.</p>
        )}
      </details>
    </section>
  );
}

function Pagination({
  page,
  total,
  hasMore,
  onPage,
}: {
  page: number;
  total: number;
  hasMore: boolean;
  onPage: (page: number) => void;
}) {
  return (
    <div className={styles.pagination}>
      <span>
        {total.toLocaleString()} total · Page {page}
      </span>
      <div>
        <button
          className={styles.secondary}
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          Previous
        </button>
        <button
          className={styles.secondary}
          disabled={!hasMore}
          onClick={() => onPage(page + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}

export function Customers({
  onChanged,
  preferredCompany,
  onClearCompany,
  initialSearch,
  autoOpenCustomer = false,
}: {
  onChanged: (kind?: CustomerChange) => void;
  preferredCompany?: ChannelAccount | null;
  onClearCompany?: () => void;
  initialSearch?: string;
  autoOpenCustomer?: boolean;
}) {
  const [selected, setSelected] = useState<MappedCustomer | null>(null);
  const [query, setQuery] = useState(initialSearch ?? "");
  const [search, setSearch] = useState(initialSearch ?? "");
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<"unmapped" | "mapped" | "all">(
    "unmapped",
  );
  const [success, setSuccess] = useState("");
  const autoOpened = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const { data, error, refresh } = useDashboardResource(
    `customers:${JSON.stringify([search.trim(), page, filter])}`,
    (signal) => customerMappingApi.customers(search, page, signal, filter),
  );
  const companyResource = useDashboardResource("accounts", channelApi.accounts);
  const accounts = companyResource.data?.accounts ?? [];
  useEffect(() => {
    if (
      autoOpenCustomer &&
      !autoOpened.current &&
      data?.customers.length === 1
    ) {
      setSelected(data.customers[0]);
      autoOpened.current = true;
    }
  }, [data, autoOpenCustomer]);
  const changed = (kind: CustomerChange = "mapping") => onChanged(kind);
  return (
    <section className={styles.page} aria-label="Customer mapping">
      <div className={styles.sectionHeading}>
        <div>
          <h2 ref={heading} tabIndex={-1}>
            Customers
          </h2>
          <p>Link a customer once. Review individual orders when needed.</p>
        </div>
      </div>
      {success && (
        <p className={styles.success} role="status">
          ✓ {success}
        </p>
      )}
      {preferredCompany && (
        <div className={styles.linkingCompany} role="status">
          <span>
            Linking customers to <strong>{preferredCompany.name}</strong> ·{" "}
            {channelLabel(preferredCompany.channel)}
          </span>
          <button
            type="button"
            className={styles.link}
            onClick={onClearCompany}
          >
            Clear
          </button>
        </div>
      )}
      {companyResource.error && (
        <p className={styles.error} role="alert">
          Companies unavailable.{" "}
          <button className={styles.link} onClick={companyResource.refresh}>
            Retry
          </button>
        </p>
      )}
      {selected ? (
        <CustomerDetail
          key={selected.id}
          customer={selected}
          accounts={accounts}
          accountsReady={!!companyResource.data}
          onBack={() => setSelected(null)}
          onChanged={changed}
          preferredCompany={preferredCompany}
        />
      ) : (
        <>
          <div
            className={styles.filters}
            role="group"
            aria-label="Customer filter"
          >
            {(["unmapped", "mapped", "all"] as const).map((value) => (
              <button
                key={value}
                className={styles.secondary}
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value);
                  setPage(1);
                  setQuery("");
                  setSearch("");
                }}
              >
                {value === "unmapped"
                  ? "Unmapped"
                  : value === "mapped"
                    ? "Mapped"
                    : "All customers"}
              </button>
            ))}
          </div>
          <form
            className={styles.search}
            onSubmit={(event) => {
              event.preventDefault();
              setPage(1);
              setSearch(query.trim());
            }}
          >
            <label htmlFor="shopify-customer-search">
              Name, email, customer ID or order number
            </label>
            <div>
              <input
                id="shopify-customer-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search customers or an order, e.g. #44596"
              />
              <button className={styles.primary}>Search</button>
              {search && (
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => {
                    setQuery("");
                    setSearch("");
                    setPage(1);
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </form>
          <p className={styles.muted}>
            {search
              ? "Search results · all captured customers"
              : filter === "unmapped"
                ? "Customers ready to link"
                : filter === "mapped"
                  ? "Mapped customers"
                  : "All captured customers"}
          </p>
          {error ? (
            <p role="alert" className={styles.error}>
              {error}{" "}
              <button className={styles.link} onClick={refresh}>
                Retry
              </button>
            </p>
          ) : !data ? (
            <Skeleton width="100%" height={260} />
          ) : (
            <>
              <div className={styles.customerTable}>
                <table>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Shopify ID</th>
                      <th>Company</th>
                      <th>Channel</th>
                      <th>Orders</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.customers.map((customer) => (
                      <tr key={customer.id}>
                        <td>
                          <strong>{customer.name || "Unnamed customer"}</strong>
                          <small>
                            {customer.email ?? customer.company ?? ""}
                          </small>
                        </td>
                        <td>{shortId(customer.id)}</td>
                        <td>{customer.accountName ?? "—"}</td>
                        <td>
                          {customer.channel
                            ? channelLabel(customer.channel)
                            : "Not mapped"}
                          {customer.requireReview && (
                            <small>Review required</small>
                          )}
                        </td>
                        <td>{customer.orderCount.toLocaleString()}</td>
                        <td>
                          <button
                            className={styles.link}
                            onClick={() => {
                              setSelected(customer);
                              setSuccess("");
                            }}
                          >
                            {customer.mapping
                              ? "View customer →"
                              : "Link to company →"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!data.customers.length && (
                <p className={styles.empty}>
                  No customers found. Search by name, email, customer ID or
                  order number.
                </p>
              )}
              <Pagination
                page={page}
                total={data.total}
                hasMore={data.hasMore}
                onPage={setPage}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}
