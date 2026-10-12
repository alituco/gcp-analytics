import { useEffect, useRef, useState } from "react";
import { channelApi } from "./channelApi";
import { channelLabel, type ChannelAccount } from "./channelMapping";
import {
  COMPANY_CHANNELS,
  companyName,
  createdCompany,
  sameCompanyName,
} from "./companyPresentation";
import { newCompanyAssignment } from "./customerMappingPresentation";
import {
  customerMappingApi,
  type CustomerListResponse,
} from "./customerMappingApi";
import { Skeleton, SkeletonRows } from "./LoadingSkeleton";
import type { BusinessChannel } from "./types";
import styles from "./Companies.module.css";

function CompanyDetail({
  account,
  onBack,
  onLinkCustomers,
}: {
  account: ChannelAccount;
  onBack: () => void;
  onLinkCustomers: (account: ChannelAccount) => void;
}) {
  const [data, setData] = useState<CustomerListResponse | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    customerMappingApi
      .customers("", page, controller.signal, "mapped", account.id)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((caught) => {
        if (!controller.signal.aborted)
          setError(
            caught instanceof Error
              ? caught.message
              : "Unable to load linked customers.",
          );
      });
    return () => controller.abort();
  }, [account.id, page, refresh]);

  return (
    <section className={styles.page} aria-label="Company details">
      <button type="button" className={styles.link} onClick={onBack}>
        ← Back to companies
      </button>
      <div className={`${styles.heading} ${styles.detailHeading}`}>
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {account.name}
          </h2>
          <p>{channelLabel(account.channel)}</p>
        </div>
        <button
          type="button"
          className={styles.primary}
          onClick={() => onLinkCustomers(account)}
        >
          Link customers
        </button>
      </div>
      <div className={styles.linkedHeading}>
        <h3>Linked customers</h3>
        {data ? (
          <span>{data.total.toLocaleString()}</span>
        ) : !error ? (
          <Skeleton width={25} height={14} />
        ) : null}
      </div>
      {error ? (
        <div className={styles.error} role="alert">
          {error}{" "}
          <button
            type="button"
            className={styles.link}
            onClick={() => setRefresh((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      ) : data?.total === 0 ? (
        <p className={styles.empty}>No customers linked yet.</p>
      ) : (
        <div
          className={`${styles.table} ${styles.linkedTable}`}
          aria-busy={!data}
        >
          <table aria-label="Linked customers">
            <thead>
              <tr>
                <th scope="col">Customer</th>
                <th scope="col">Shopify customer ID</th>
              </tr>
            </thead>
            <tbody>
              {!data ? (
                <SkeletonRows rows={4} columns={2} />
              ) : (
                data.customers.map((customer) => (
                  <tr key={customer.id}>
                    <td>
                      <strong>
                        {customer.name === customer.id
                          ? "Name unavailable"
                          : customer.name}
                      </strong>
                    </td>
                    <td>
                      <span className={styles.customerId}>
                        {customer.id.replace(
                          /^gid:\/\/shopify\/Customer\//,
                          "",
                        )}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {!data && (
            <span className={styles.srOnly} role="status">
              Loading linked customers…
            </span>
          )}
        </div>
      )}
      {data && (data.hasMore || page > 1) && (
        <div className={styles.pagination}>
          <span>Page {page}</span>
          <div>
            <button
              type="button"
              className={styles.secondary}
              disabled={page <= 1}
              onClick={() => setPage((value) => value - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={!data.hasMore}
              onClick={() => setPage((value) => value + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function Companies({
  onLinkCustomers,
  onChanged,
}: {
  onLinkCustomers: (account: ChannelAccount) => void;
  onChanged: () => void;
}) {
  const [accounts, setAccounts] = useState<ChannelAccount[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ChannelAccount | null>(null);
  const companyButtons = useRef(new Map<string, HTMLButtonElement>());
  const lastCompanyId = useRef<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<BusinessChannel | "">("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [createError, setCreateError] = useState("");
  const [unconfirmedName, setUnconfirmedName] = useState<string | null>(null);
  const [success, setSuccess] = useState<{
    account: ChannelAccount;
    created: boolean;
  } | null>(null);
  const mounted = useRef(true);
  const saving = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    channelApi.accounts(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          setAccounts(result.accounts);
          setLoading(false);
        }
      },
      (caught) => {
        if (!controller.signal.aborted) {
          setLoadError(
            caught instanceof Error
              ? caught.message
              : "Unable to load companies.",
          );
          setLoading(false);
        }
      },
    );
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (creating) nameInput.current?.focus();
  }, [creating]);

  useEffect(() => {
    if (!selected && lastCompanyId.current)
      companyButtons.current
        .get(lastCompanyId.current)
        ?.focus({ preventScroll: true });
  }, [selected]);

  const duplicate = accounts?.find((account) =>
    sameCompanyName(account.name, name),
  );
  const normalizedName = companyName(name);
  const valid =
    !!normalizedName &&
    normalizedName.length <= 150 &&
    !!channel &&
    !duplicate &&
    !unconfirmedName &&
    !loading &&
    !loadError &&
    accounts !== null;

  const create = async () => {
    if (!valid || saving.current || !channel) return;
    saving.current = true;
    setBusy(true);
    setCreateError("");
    setSuccess(null);
    const assignment = newCompanyAssignment(
      normalizedName,
      channel,
      "Created company",
    );
    let saveAttempted = false;
    try {
      const preview = await channelApi.preview(assignment);
      if (!mounted.current) return;
      saveAttempted = true;
      const result = await channelApi.save(assignment, preview);
      if (!mounted.current) return;
      const account = createdCompany(result.decision, normalizedName, channel);
      if (!account)
        throw new Error("The company creation could not be confirmed.");
      setAccounts((current) => [...(current ?? []), account]);
      setSuccess({ account, created: true });
      setCreating(false);
      setSearch("");
      setName("");
      setChannel("");
      setRefresh((value) => value + 1);
      onChanged();
    } catch (caught) {
      if (!mounted.current) return;
      const message =
        caught instanceof Error
          ? caught.message
          : "Unable to create this company.";
      if (saveAttempted) {
        setUnconfirmedName(normalizedName);
        setCreateError(`${message} Check companies before trying again.`);
      } else setCreateError(message);
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const checkCreation = async () => {
    if (!unconfirmedName || checking) return;
    setChecking(true);
    try {
      const result = await channelApi.accounts();
      if (!mounted.current) return;
      setAccounts(result.accounts);
      setLoadError("");
      const account = result.accounts.find((item) =>
        sameCompanyName(item.name, unconfirmedName),
      );
      setUnconfirmedName(null);
      if (account) {
        setSuccess({ account, created: false });
        setCreating(false);
        setSearch("");
        setCreateError("");
        setName("");
        setChannel("");
        onChanged();
      } else {
        setCreateError("This company is not listed. You can try again.");
      }
    } catch (caught) {
      if (mounted.current)
        setCreateError(
          caught instanceof Error
            ? caught.message
            : "Unable to check companies. Try checking again.",
        );
    } finally {
      if (mounted.current) setChecking(false);
    }
  };

  const query = search.trim().toLowerCase();
  const visible = (accounts ?? [])
    .filter(
      (account) =>
        !query ||
        `${account.name} ${channelLabel(account.channel)}`
          .toLowerCase()
          .includes(query),
    )
    .sort((left, right) => left.name.localeCompare(right.name));

  if (selected)
    return (
      <CompanyDetail
        key={selected.id}
        account={selected}
        onBack={() => setSelected(null)}
        onLinkCustomers={onLinkCustomers}
      />
    );

  return (
    <section className={styles.page} aria-label="Company mapping">
      <div className={styles.heading}>
        <div>
          <h2>Companies</h2>
          <p>Create a company, then link customers.</p>
        </div>
        {!creating && (
          <button
            type="button"
            className={styles.primary}
            onClick={() => {
              setCreating(true);
              setSuccess(null);
              setCreateError("");
            }}
          >
            + New company
          </button>
        )}
      </div>

      {creating && (
        <form
          className={styles.create}
          aria-label="Create company"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <div className={styles.formHeading}>
            <h3>New company</h3>
            <button
              type="button"
              className={styles.link}
              disabled={busy || checking || !!unconfirmedName}
              onClick={() => {
                setCreating(false);
                setCreateError("");
                setName("");
                setChannel("");
              }}
            >
              Cancel
            </button>
          </div>
          <fieldset
            disabled={busy || checking || !!unconfirmedName}
            className={styles.fields}
          >
            <label>
              Company name
              <input
                ref={nameInput}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setCreateError("");
                }}
                maxLength={150}
                placeholder="e.g. Brown’s Ice Cream"
                required
              />
            </label>
            <label>
              Channel
              <select
                value={channel}
                onChange={(event) => {
                  setChannel(event.target.value as BusinessChannel);
                  setCreateError("");
                }}
                required
              >
                <option value="">Choose channel</option>
                {COMPANY_CHANNELS.map((value) => (
                  <option value={value} key={value}>
                    {channelLabel(value)}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
          {duplicate && !unconfirmedName && (
            <p className={styles.notice}>
              This company already exists.{" "}
              <button
                type="button"
                className={styles.link}
                onClick={() => onLinkCustomers(duplicate)}
              >
                Link customers →
              </button>
            </p>
          )}
          {createError && (
            <p role="alert" className={styles.error}>
              {createError}
            </p>
          )}
          <div className={styles.actions}>
            <span>Creating a company does not change sales.</span>
            {unconfirmedName ? (
              <button
                type="button"
                className={styles.secondary}
                disabled={checking}
                onClick={() => void checkCreation()}
              >
                {checking ? "Checking…" : "Check companies"}
              </button>
            ) : (
              <button
                type="submit"
                className={styles.primary}
                disabled={!valid || busy}
              >
                {busy ? "Creating…" : "Create company"}
              </button>
            )}
          </div>
        </form>
      )}

      {success && (
        <div className={styles.success} role="status">
          <div>
            <strong>
              {success.created ? "Company created" : "Company available"}
            </strong>
            <span>
              {success.account.name} · {channelLabel(success.account.channel)}
            </span>
          </div>
          <button
            type="button"
            className={styles.link}
            onClick={() => onLinkCustomers(success.account)}
          >
            Link customers →
          </button>
        </div>
      )}

      <div className={styles.toolbar}>
        <label>
          Search companies
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Company name or channel"
            type="search"
          />
        </label>
        <span aria-live="polite">
          {loading ? (
            <Skeleton width={84} height={12} />
          ) : (
            `${visible.length.toLocaleString()} ${visible.length === 1 ? "company" : "companies"}`
          )}
        </span>
      </div>
      {loadError && (
        <div className={styles.error} role="alert">
          {loadError}{" "}
          <button
            type="button"
            className={styles.link}
            onClick={() => setRefresh((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      )}
      {!loadError && (
        <div className={styles.table} aria-busy={loading}>
          <table>
            <thead>
              <tr>
                <th scope="col">Company</th>
                <th scope="col">Channel</th>
                <th scope="col">Linked customers</th>
                <th scope="col">
                  <span className={styles.srOnly}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <SkeletonRows rows={6} columns={4} />
              ) : (
                visible.map((account) => (
                  <tr key={account.id}>
                    <td>
                      <button
                        type="button"
                        ref={(button) => {
                          if (button)
                            companyButtons.current.set(account.id, button);
                          else companyButtons.current.delete(account.id);
                        }}
                        className={styles.companyName}
                        onClick={() => {
                          lastCompanyId.current = account.id;
                          setSelected(account);
                        }}
                      >
                        {account.name}
                      </button>
                    </td>
                    <td>{channelLabel(account.channel)}</td>
                    <td className={styles.count}>
                      {(account.customerCount ?? 0).toLocaleString()}
                    </td>
                    <td>
                      <button
                        type="button"
                        className={styles.link}
                        onClick={() => onLinkCustomers(account)}
                      >
                        Link customers →
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {loading && (
            <span className={styles.srOnly} role="status">
              Loading companies…
            </span>
          )}
          {!loading && visible.length === 0 && (
            <p className={styles.empty}>
              {query
                ? "No companies match this search."
                : "No companies yet. Create your first company above."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
