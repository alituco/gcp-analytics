import React, { useEffect, useState } from "react";
import { Alert, Button, Form, Modal, Spinner } from "react-bootstrap";
import { readAccessContext } from "@/src/lib/access/client";
import { managementRequest } from "./api";
import {
  invitationFragmentUrl,
  moduleName,
  roleName,
  type MembershipDraft,
  type Role,
  type Store,
} from "./model";

export type Change = {
  title: string;
  summary: string[];
  path: string;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  body: Record<string, unknown>;
};
export type ReviewChange = (change: Change) => void;
export function CheckList({
  label,
  values,
  options,
  onChange,
}: {
  label: string;
  values: string[];
  options: { value: string; label: string }[];
  onChange: (values: string[]) => void;
}) {
  const idPrefix = React.useId();
  return (
    <fieldset className="mb-3">
      <legend className="fs-14 fw-semibold">{label}</legend>
      <div
        className="border rounded p-3"
        style={{ maxHeight: 220, overflowY: "auto" }}
      >
        {!options.length && (
          <span className="text-muted">
            No choices are currently available.
          </span>
        )}
        {options.map((option) => (
          <Form.Check
            key={option.value}
            id={`${idPrefix}-${option.value}`}
            type="checkbox"
            label={option.label}
            checked={values.includes(option.value)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...values, option.value]
                  : values.filter((value) => value !== option.value),
              )
            }
          />
        ))}
      </div>
    </fieldset>
  );
}
export function ScopeFields({
  draft,
  onChange,
  roles,
  stores,
  modules,
}: {
  draft: MembershipDraft;
  onChange: (draft: MembershipDraft) => void;
  roles: Role[];
  stores: Store[];
  modules: string[];
}) {
  return (
    <>
      <Form.Label>Role</Form.Label>
      <Form.Select
        aria-label="Role"
        className="mb-3"
        value={draft.role}
        onChange={(event) =>
          onChange({ ...draft, role: event.target.value as Role })
        }
      >
        {roles.map((role) => (
          <option key={role} value={role}>
            {roleName(role)}
          </option>
        ))}
      </Form.Select>
      {draft.role !== "viewer" ? (
        <Alert variant="light">
          Owners and admins can view all eligible franchisee stores and approved
          modules. Their team role does not allow editing franchisee data.
        </Alert>
      ) : (
        <>
          <Form.Label>Stores</Form.Label>
          <Form.Select
            aria-label="Stores"
            className="mb-3"
            value={draft.storeMode}
            onChange={(event) =>
              onChange({
                ...draft,
                storeMode: event.target.value as MembershipDraft["storeMode"],
              })
            }
          >
            <option value="selected">Selected stores</option>
            <option value="all_eligible">
              All current and future eligible stores
            </option>
          </Form.Select>
          {draft.storeMode === "selected" && (
            <CheckList
              label="Choose stores"
              options={stores.map((store) => ({
                value: String(store.id),
                label: `${store.display_name} · ${store.store_key}${store.is_active ? "" : " (historical)"}`,
              }))}
              values={draft.selectedStoreIds.map(String)}
              onChange={(values) =>
                onChange({ ...draft, selectedStoreIds: values.map(Number) })
              }
            />
          )}
          <Form.Label>Modules</Form.Label>
          <Form.Select
            aria-label="Modules"
            className="mb-3"
            value={draft.moduleMode}
            onChange={(event) =>
              onChange({
                ...draft,
                moduleMode: event.target.value as MembershipDraft["moduleMode"],
              })
            }
          >
            <option value="selected">Selected modules</option>
            <option value="all_approved">
              All current and future approved modules
            </option>
          </Form.Select>
          {draft.moduleMode === "selected" && (
            <CheckList
              label="Choose modules"
              options={modules.map((id) => ({
                value: id,
                label: moduleName(id),
              }))}
              values={draft.selectedModuleIds}
              onChange={(values) =>
                onChange({ ...draft, selectedModuleIds: values })
              }
            />
          )}
          <p className="text-muted small">
            An empty selection gives no access. Historical reporting follows the
            franchisee&apos;s ownership dates.
          </p>
        </>
      )}
    </>
  );
}
export function ChangeReview({
  context,
  reload,
  children,
}: {
  context: string | null;
  reload: () => Promise<void>;
  children: (review: ReviewChange) => React.ReactNode;
}) {
  const [pending, setPending] = useState<
    (Change & { context: string | null }) | null
  >(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [inviteLink, setInviteLink] = useState("");
  useEffect(() => {
    setPending(null);
    setReason("");
    setInviteLink("");
    setError("");
    setNotice("");
  }, [context]);
  const review: ReviewChange = (change) => {
    setPending({ ...change, context });
    setReason("");
    setError("");
    setNotice("");
    setInviteLink("");
  };
  const save = async () => {
    if (!pending || !reason.trim() || busy) return;
    if (readAccessContext() !== pending.context) {
      setPending(null);
      setError("Your account access changed. Review the change again.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await managementRequest<{ invitationToken?: string }>(
        pending.path,
        pending.method,
        { ...pending.body, reason: reason.trim() },
      );
      setPending(null);
      if (result.invitationToken)
        setInviteLink(
          invitationFragmentUrl(window.location.origin, result.invitationToken),
        );
      setNotice(
        result.invitationToken
          ? "Invitation created. Copy the link for the intended recipient. No email has been sent."
          : "Access changes saved.",
      );
      await reload();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Unable to save access changes.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {error && (
        <Alert variant="danger" role="alert">
          {error}
        </Alert>
      )}
      {notice && <Alert variant="success">{notice}</Alert>}
      {inviteLink && (
        <div className="card card-body mb-3">
          <Form.Label>Invitation link</Form.Label>
          <Form.Control
            aria-label="Invitation link"
            readOnly
            value={inviteLink}
            onFocus={(event) => event.target.select()}
          />
          <div className="mt-2">
            <Button
              variant="outline-primary"
              size="sm"
              onClick={() =>
                navigator.clipboard
                  .writeText(inviteLink)
                  .then(() => setNotice("Invitation link copied."))
                  .catch(() =>
                    setError("Select the link and copy it manually."),
                  )
              }
            >
              Copy link
            </Button>
            <Button variant="link" size="sm" onClick={() => setInviteLink("")}>
              Dismiss link
            </Button>
          </div>
        </div>
      )}
      {children(review)}
      <Modal
        show={Boolean(pending)}
        onHide={() => {
          if (!busy) setPending(null);
        }}
        backdrop="static"
        centered
      >
        <Modal.Header closeButton={!busy}>
          <Modal.Title>{pending?.title}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <ul>
            {pending?.summary.map((line, index) => (
              <li key={`${index}-${line}`}>{line}</li>
            ))}
          </ul>
          <Form.Label htmlFor="access-change-reason">
            Reason for this change
          </Form.Label>
          <Form.Control
            id="access-change-reason"
            as="textarea"
            rows={2}
            maxLength={1000}
            value={reason}
            disabled={busy}
            onChange={(event) => setReason(event.target.value)}
          />
          {error && (
            <Alert variant="danger" className="mt-3">
              {error}
            </Alert>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="light"
            disabled={busy}
            onClick={() => setPending(null)}
          >
            Cancel
          </Button>
          <Button disabled={busy || !reason.trim()} onClick={() => void save()}>
            {busy ? (
              <>
                <Spinner size="sm" /> Saving
              </>
            ) : (
              "Confirm change"
            )}
          </Button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
