import { useEffect, useState } from "react";
import { channelApi } from "./channelApi";
import {
  CHANNELS,
  auditDescription,
  type ChannelAuditEvent,
  CHANNEL_LABELS,
  channelLabel,
  reviewReason,
  type ChannelAccount,
  type ChannelAssignment,
  type ChannelOrder,
  type ChannelPreview,
  type ChannelReviewResponse,
} from "./channelMapping";
import type { BusinessChannel, DbacFilters, DbacSalesResponse } from "./types";
import { formatMoney } from "./utils";
import { Skeleton } from "./LoadingSkeleton";
import styles from "./ChannelReview.module.css";

export function BusinessCategories({
  data,
  filters,
  onChange,
}: {
  data: DbacSalesResponse;
  filters: DbacFilters;
  onChange: (c: "all" | BusinessChannel) => void;
}) {
  if (!data.capabilities.channelMapping) return null;
  return (
    <section className={styles.categories} aria-label="Business categories">
      <div className={styles.sectionHeading}>
        <h2>Business categories</h2>
        <button className={styles.link} onClick={() => onChange("all")}>
          All categories
        </button>
      </div>
      <div className={styles.categoryGrid}>
        {data.channels?.map((c) => (
          <button
            key={c.channel}
            className={`${styles.category} ${filters.businessChannel === c.channel ? styles.selected : ""}`}
            aria-pressed={filters.businessChannel === c.channel}
            onClick={() =>
              onChange(
                filters.businessChannel === c.channel ? "all" : c.channel,
              )
            }
          >
            <span>{c.label}</span>
            <strong>{formatMoney(c.netSales, data.currency)}</strong>
            <small>
              {c.orders.toLocaleString()} orders
              {c.share !== null ? ` · ${(c.share * 100).toFixed(1)}%` : ""}
            </small>
          </button>
        ))}
      </div>
    </section>
  );
}
export function ChannelReview({ onChanged }: { onChanged: () => void }) {
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]),
    [data, setData] = useState<ChannelReviewResponse | null>(null),
    [page, setPage] = useState(1),
    [query, setQuery] = useState(""),
    [search, setSearch] = useState(""),
    [lookup, setLookup] = useState(""),
    [looked, setLooked] = useState<ChannelOrder[] | null>(null),
    [lookupBusy, setLookupBusy] = useState(false),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<ChannelOrder | null>(null),
    [editAccount, setEditAccount] = useState<ChannelAccount | null | undefined>(
      undefined,
    ),
    [history, setHistory] = useState<ChannelAuditEvent[] | null>(null);
  useEffect(() => {
    const c = new AbortController();
    setBusy(true);
    setData(null);
    setError("");
    Promise.all([
      channelApi.accounts(c.signal),
      channelApi.review(page, search, c.signal),
    ])
      .then(([a, r]) => {
        if (!c.signal.aborted) {
          setAccounts(a.accounts);
          setData(r);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [page, search, refresh]);
  const changed = () => {
    setSelected(null);
    setEditAccount(undefined);
    setLooked(null);
    setHistory(null);
    setRefresh((x) => x + 1);
    onChanged();
  };
  const find = async () => {
    if (!lookup.trim() || lookupBusy) return;
    setLookupBusy(true);
    setError("");
    setLooked(null);
    try {
      setLooked((await channelApi.lookup(lookup)).orders);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLookupBusy(false);
    }
  };
  return (
    <section className={styles.review} aria-label="Category review">
      <div className={styles.sectionHeading}>
        <div>
          <h2>Unclassified &amp; needs review</h2>
          <p>
            Review a customer once to classify future orders. Invoice amount
            flags remain separate.
          </p>
        </div>
        <button className={styles.button} onClick={() => setEditAccount(null)}>
          New account
        </button>
      </div>
      <div className={styles.toolbar}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <label htmlFor="channel-order-lookup">Find any order</label>
          <div className={styles.inline}>
            <input
              id="channel-order-lookup"
              value={lookup}
              onChange={(e) => setLookup(e.target.value)}
              placeholder="#43166"
              autoComplete="off"
            />
            <button className={styles.button} disabled={lookupBusy}>
              {lookupBusy ? "Finding…" : "Look up"}
            </button>
          </div>
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setSearch(query);
          }}
        >
          <label htmlFor="channel-review-search">Search review queue</label>
          <div className={styles.inline}>
            <input
              id="channel-review-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Customer, account or order"
            />
            <button className={styles.button}>Search</button>
          </div>
        </form>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {looked && (
        <div className={styles.lookupResult}>
          <div className={styles.sectionHeading}>
            <h3>Order lookup</h3>
            <button className={styles.link} onClick={() => setLooked(null)}>
              Close
            </button>
          </div>
          {!looked.length ? (
            <p>No captured order found with that number.</p>
          ) : (
            looked.map((o) => (
              <OrderRow
                key={o.orderId}
                order={o}
                onSelect={() => setSelected(o)}
              />
            ))
          )}
        </div>
      )}
      {busy ? (
        <div aria-label="Loading review queue">
          {[1, 2, 3].map((i) => (
            <div className={styles.loading} key={i}>
              <Skeleton width="35%" height={24} />
              <Skeleton width="100%" height={60} />
            </div>
          ))}
        </div>
      ) : (
        data && (
          <>
            <p className={styles.muted}>
              {data.total.toLocaleString()} customers or guest orders need
              review · all captured dates
            </p>
            {!data.groups.length && (
              <p className={styles.empty}>
                No orders need review in this selection.
              </p>
            )}
            {data.groups.map((g) => (
              <details key={g.key} className={styles.group}>
                <summary>
                  <div>
                    <strong>
                      {g.accountName ||
                        g.company ||
                        g.customerName ||
                        "Guest customer"}
                    </strong>
                    <span>
                      {g.orderCount} orders ·{" "}
                      {formatMoney(g.merchandiseValue, "USD")} merchandise
                    </span>
                  </div>
                  <div className={styles.badges}>
                    {g.priority && (
                      <span className={styles.priority}>Priority</span>
                    )}
                    <span>{channelLabel(g.channel)}</span>
                    <span>Review ↓</span>
                  </div>
                </summary>
                <div className={styles.groupBody}>
                  <p className={styles.muted}>
                    {g.reasons.map(reviewReason).join(" · ")}
                  </p>
                  {g.suggestedChannel && (
                    <p>Suggested: {channelLabel(g.suggestedChannel)}</p>
                  )}
                  {g.orders.map((o) => (
                    <OrderRow
                      key={o.orderId}
                      order={o}
                      onSelect={() => setSelected(o)}
                    />
                  ))}
                  {g.orderCount > g.orders.length && (
                    <p>
                      Showing the latest {g.orders.length} orders. Customer
                      assignments apply to all linked orders; use order lookup
                      for older exceptions.
                    </p>
                  )}
                </div>
              </details>
            ))}
            <div className={styles.pagination}>
              <button
                className={styles.button}
                disabled={page === 1}
                onClick={() => setPage((p) => p - 1)}
              >
                Previous
              </button>
              <span>Page {page}</span>
              <button
                className={styles.button}
                disabled={page * 20 >= data.total}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </div>
          </>
        )
      )}
      <details className={styles.group}>
        <summary>Manage accounts ({accounts.length})</summary>
        <div className={styles.accountList}>
          {accounts.map((a) => (
            <button
              className={styles.account}
              key={a.id}
              onClick={() => setEditAccount(a)}
            >
              <strong>{a.name}</strong>
              <span>
                {channelLabel(a.channel)}
                {a.requireReview ? " · Review each order" : ""}
              </span>
              <span>Edit →</span>
            </button>
          ))}
        </div>
      </details>
      <button
        className={styles.link}
        onClick={async () => {
          try {
            setHistory((await channelApi.audit()).events);
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        View mapping history
      </button>
      {history && (
        <div className={styles.history}>
          <div className={styles.sectionHeading}>
            <h3>Recent mapping changes</h3>
            <button className={styles.link} onClick={() => setHistory(null)}>
              Close
            </button>
          </div>
          {history.map((e) => (
            <p key={e.id}>
              <time>{new Date(e.createdAt).toLocaleString()}</time> ·{" "}
              {auditDescription(e)} · {e.reason} <small>By {e.actor}</small>
            </p>
          ))}
        </div>
      )}
      {(selected || editAccount !== undefined) && (
        <AssignmentEditor
          order={selected}
          account={editAccount}
          accounts={accounts}
          onClose={() => {
            setSelected(null);
            setEditAccount(undefined);
          }}
          onSaved={changed}
        />
      )}
    </section>
  );
}
function OrderRow({
  order: o,
  onSelect,
}: {
  order: ChannelOrder;
  onSelect: () => void;
}) {
  return (
    <div className={styles.orderRow}>
      <div>
        <strong>{o.orderNumber}</strong>
        <span>
          {o.date} · {o.customerName || "Guest"}
        </span>
      </div>
      <div>
        <strong>{formatMoney(o.merchandiseValue, "USD")}</strong>
        <span>{channelLabel(o.channel)}</span>
      </div>
      <button className={styles.button} onClick={onSelect}>
        Review
      </button>
    </div>
  );
}
function AssignmentEditor({
  order,
  account,
  accounts,
  onClose,
  onSaved,
}: {
  order: ChannelOrder | null;
  account: ChannelAccount | null | undefined;
  accounts: ChannelAccount[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isAccount = account !== undefined;
  const [target, setTarget] = useState<ChannelAssignment["target"]>(
    isAccount
      ? "account"
      : order?.customerId && !order.requireReview
        ? "customer"
        : "order",
  );
  const customerAccount =
    order?.customerMapping?.accountId ?? order?.suggestedAccountId ?? "";
  const customerChannel = order?.customerMapping
    ? (order.customerMapping.channel ?? "")
    : customerAccount
      ? ""
      : (order?.suggestedChannel ??
        (order?.channel === "unclassified" ? "" : order?.channel) ??
        "");
  const orderChannel =
    (order?.channel === "unclassified"
      ? order?.suggestedChannel
      : order?.channel) ?? "";
  const [accountId, setAccountId] = useState(
      target === "customer"
        ? customerAccount
        : (order?.accountId ?? order?.suggestedAccountId ?? ""),
    ),
    [channel, setChannel] = useState<BusinessChannel | "">(
      isAccount
        ? (account?.channel ?? "")
        : target === "customer"
          ? customerChannel
          : orderChannel,
    ),
    [name, setName] = useState(account?.name ?? ""),
    [reason, setReason] = useState(""),
    [review, setReview] = useState(
      account?.requireReview ?? order?.customerMapping?.requireReview ?? false,
    ),
    [clear, setClear] = useState(false),
    [preview, setPreview] = useState<ChannelPreview | null>(null),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const changeTarget = (value: ChannelAssignment["target"]) => {
    setTarget(value);
    setClear(false);
    setAccountId(
      value === "customer" ? customerAccount : (order?.accountId ?? ""),
    );
    setChannel(value === "customer" ? customerChannel : orderChannel);
    setReview(order?.customerMapping?.requireReview ?? false);
  };
  const assignment: ChannelAssignment = {
    target,
    reason,
    ...(target === "customer"
      ? {
          customerId: order?.customerId ?? undefined,
          accountId: accountId || undefined,
          channel: channel || null,
          requireReview: review,
        }
      : target === "account"
        ? {
            accountId: account?.id,
            name,
            channel: channel || null,
            requireReview: review,
          }
        : {
            orderId: order?.orderId,
            accountId: accountId || undefined,
            channel: channel || null,
          }),
    ...(clear ? { clear: true } : {}),
  };
  const key = JSON.stringify(assignment);
  useEffect(() => setPreview(null), [key]);
  useEffect(() => {
    const focus = document.activeElement as HTMLElement | null;
    const box = document.getElementById("channel-assignment-dialog");
    box?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) onClose();
      if (e.key === "Tab") {
        const nodes = box?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
        );
        if (!nodes?.length) return;
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        if (
          e.shiftKey &&
          (document.activeElement === first || document.activeElement === box)
        ) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    return () => {
      document.removeEventListener("keydown", handler);
      focus?.focus();
    };
  }, [onClose, pending]);
  const run = async (save: boolean) => {
    setError("");
    setPending(true);
    try {
      if (save && preview) {
        await channelApi.save(assignment, preview);
        onSaved();
      } else setPreview(await channelApi.preview(assignment));
    } catch (e) {
      setError((e as Error).message);
      setPreview(null);
    } finally {
      setPending(false);
    }
  };
  return (
    <div className={styles.backdrop}>
      <div
        id="channel-assignment-dialog"
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="assignment-title"
        tabIndex={-1}
      >
        <div className={styles.sectionHeading}>
          <h2 id="assignment-title">
            {isAccount
              ? account
                ? "Edit account"
                : "New account"
              : `Review ${order?.orderNumber}`}
          </h2>
          <button
            className={styles.button}
            disabled={pending}
            onClick={onClose}
          >
            Close
          </button>
        </div>
        {order && (
          <>
            <p>
              {order.accountName ||
                order.company ||
                order.customerName ||
                "Guest customer"}{" "}
              · {formatMoney(order.merchandiseValue, "USD")} merchandise
            </p>
            <p className={styles.muted}>
              {order.reasons.map(reviewReason).join(" · ")}
            </p>
            <details>
              <summary>Customer &amp; order details</summary>
              <dl>
                <dt>Customer ID</dt>
                <dd>{order.customerId || "No linked customer"}</dd>
                <dt>Company</dt>
                <dd>{order.company || "—"}</dd>
                <dt>Shipping</dt>
                <dd>{order.shippingAddress || "—"}</dd>
                <dt>Billing</dt>
                <dd>{order.billingAddress || "—"}</dd>
                <dt>Customer tags</dt>
                <dd>{order.customerTags.join(", ") || "None"}</dd>
                <dt>Order tags</dt>
                <dd>{order.orderTags.join(", ") || "None"}</dd>
                <dt>Products</dt>
                <dd>{order.productTitles.join(", ")}</dd>
              </dl>
              <a
                href={order.shopifyUrl ?? undefined}
                target="_blank"
                rel="noreferrer"
              >
                Open in Shopify ↗
              </a>
            </details>
          </>
        )}
        <fieldset disabled={pending} className={styles.form}>
          {!isAccount && (
            <label>
              Apply to
              <select
                aria-label="Apply to"
                value={target}
                onChange={(e) => {
                  changeTarget(e.target.value as ChannelAssignment["target"]);
                }}
              >
                <option value="customer" disabled={!order?.customerId}>
                  This customer — existing and future orders
                </option>
                <option value="order">This order only</option>
                {order?.channel !== "unclassified" && (
                  <option value="acknowledge">
                    Acknowledge / reopen remaining review flag
                  </option>
                )}
              </select>
            </label>
          )}
          {target === "account" && (
            <label>
              Business account name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={150}
              />
            </label>
          )}
          {target !== "account" && target !== "acknowledge" && (
            <label>
              Business account
              <select
                aria-label="Business account"
                value={accountId}
                onChange={(e) => {
                  setAccountId(e.target.value);
                  setChannel(
                    target === "customer"
                      ? ""
                      : (accounts.find((a) => a.id === e.target.value)
                          ?.channel ?? ""),
                  );
                }}
              >
                <option value="">No account — assign category directly</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {target !== "acknowledge" && (
            <label>
              Category
              <select
                aria-label="Category"
                value={channel}
                onChange={(e) =>
                  setChannel(e.target.value as BusinessChannel | "")
                }
              >
                <option value="">
                  {target === "customer" && accountId
                    ? "Use account default"
                    : "Choose a category"}
                </option>
                {CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABELS[c]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(target === "account" || target === "customer") && (
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={review}
                onChange={(e) => setReview(e.target.checked)}
              />
              Review each order for this {target}, including existing orders
            </label>
          )}
          {!isAccount && (
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={clear}
                onChange={(e) => setClear(e.target.checked)}
              />
              {target === "acknowledge"
                ? "Reopen this review"
                : "Remove saved assignment and use the remaining rules"}
            </label>
          )}
          <label>
            Reason
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              placeholder="Why this assignment is correct"
              rows={2}
            />
          </label>
        </fieldset>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        {preview && (
          <div className={styles.preview} role="status">
            <strong>{preview.affectedOrders} existing orders affected</strong>
            <p>
              {formatMoney(preview.merchandiseValue, "USD")} captured
              merchandise · {preview.preservedOverrides} order overrides
              preserved
            </p>
            {preview.moves.map((m) => (
              <p key={m.from + m.to}>
                {channelLabel(m.from)} → {channelLabel(m.to)}: {m.orders} orders
              </p>
            ))}
            <small>
              Category changes do not change sales amounts. Customer mappings
              also apply to future orders.
            </small>
          </div>
        )}
        <div className={styles.actions}>
          <button
            className={styles.button}
            disabled={pending || !reason.trim()}
            onClick={() => void run(false)}
          >
            {pending ? "Working…" : "Preview changes"}
          </button>
          <button
            className={styles.primary}
            disabled={pending || !preview}
            onClick={() => void run(true)}
          >
            Save assignment
          </button>
        </div>
      </div>
    </div>
  );
}
