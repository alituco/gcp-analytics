import React, { useEffect, useRef, useState } from "react";
import { Alert, Button, Form, Modal, Spinner } from "react-bootstrap";
import { readAccessContext, readActAsUser } from "@/src/lib/access/client";
import { managementRequest } from "./api";
import styles from "./AccessManagement.module.css";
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
  onSaved?: () => void;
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
          Owners and admins can manage the team and view all this franchisee’s
          stores and available reports. Reports remain read-only.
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
            <option value="selected">Choose stores</option>
            <option value="all_eligible">All current and future stores</option>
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
          <Form.Label>Reports</Form.Label>
          <Form.Select
            aria-label="Reports"
            className="mb-3"
            value={draft.moduleMode}
            onChange={(event) =>
              onChange({
                ...draft,
                moduleMode: event.target.value as MembershipDraft["moduleMode"],
              })
            }
          >
            <option value="selected">Choose reports</option>
            <option value="all_approved">
              All current and future available reports
            </option>
          </Form.Select>
          {draft.moduleMode === "selected" && (
            <CheckList
              label="Choose reports"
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
            Choose at least one store and report, or use an “All” option.
            Former-owner reporting stays limited to its ownership dates.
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
    (Change & { context: string | null; target: string | null }) | null
  >(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorTitle, setErrorTitle] = useState("Unable to save");
  const [notice, setNotice] = useState("");
  const [inviteLink, setInviteLink] = useState("");
  const saving = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    generation.current += 1;
    setPending(null);
    setReason("");
    setInviteLink("");
    setError("");
    setNotice("");
    setBusy(false);
    return () => {
      generation.current += 1;
    };
  }, [context]);
  const review: ReviewChange = (change) => {
    if (saving.current || readAccessContext() !== context) return;
    if (typeof change.body.reason === "string" && change.body.reason.trim()) {
      void saveChange(change, change.body.reason, readActAsUser());
      return;
    }
    setPending({ ...change, context, target: readActAsUser() });
    setReason("");
    setError("");
    setNotice("");
    setInviteLink("");
  };
  const saveChange = async (
    change: Change,
    changeReason: string,
    target: string | null,
  ) => {
    if (!changeReason.trim() || saving.current) return;
    if (readAccessContext() !== context || readActAsUser() !== target) {
      setPending(null);
      setError("Your account access changed. Review the change again.");
      return;
    }
    const version = generation.current;
    const current = () =>
      version === generation.current &&
      readAccessContext() === context &&
      readActAsUser() === target;
    saving.current = true;
    setBusy(true);
    setError("");
    setErrorTitle("Unable to save");
    setNotice("");
    setInviteLink("");
    try {
      const result = await managementRequest<{ invitationToken?: string }>(
        change.path,
        change.method,
        { ...change.body, reason: changeReason.trim() },
      );
      if (!current()) return;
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
      change.onSaved?.();
      try {
        await reload();
      } catch {
        if (current()) {
          setErrorTitle("Saved — refresh needed");
          setError(
            "Your change was saved, but the updated list could not load. Refresh the page before making another change. You do not need to submit this change again.",
          );
        }
      }
    } catch (failure) {
      if (!current()) return;
      setError(
        failure instanceof Error
          ? failure.message
          : "Unable to save access changes.",
      );
    } finally {
      saving.current = false;
      if (current()) setBusy(false);
    }
  };
  return (
    <>
      {notice && (
        <Alert variant="success" dismissible onClose={() => setNotice("")}>
          {notice}
        </Alert>
      )}
      <Modal
        show={Boolean(error) && !pending && !inviteLink}
        aria-labelledby="access-change-error-title"
        onHide={() => setError("")}
        centered
        contentClassName={styles.modal}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" id="access-change-error-title">
            {errorTitle}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p role="alert">{error}</p>
        </Modal.Body>
        <Modal.Footer>
          <Button onClick={() => setError("")}>Back to editing</Button>
        </Modal.Footer>
      </Modal>
      <Modal
        show={Boolean(inviteLink)}
        aria-labelledby="access-invitation-ready-title"
        onHide={() => {
          setInviteLink("");
          setError("");
        }}
        centered
        contentClassName={styles.modal}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" id="access-invitation-ready-title">
            Invitation ready
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p>
            Copy this link and share it with the intended recipient. No email
            has been sent.
          </p>
          {error && <Alert variant="warning">{error}</Alert>}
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
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                setInviteLink("");
                setError("");
              }}
            >
              Dismiss link
            </Button>
          </div>
        </Modal.Body>
      </Modal>
      {busy && (
        <div className={styles.saving} role="status">
          <Spinner size="sm" /> Saving access…
        </div>
      )}
      {children(review)}
      <Modal
        show={Boolean(pending)}
        aria-labelledby="access-change-review-title"
        onHide={() => {
          if (!busy) setPending(null);
        }}
        backdrop="static"
        centered
        contentClassName={styles.modal}
      >
        <Modal.Header closeButton={!busy}>
          <Modal.Title as="h2" id="access-change-review-title">
            {pending?.title}
          </Modal.Title>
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
          <Button
            disabled={busy || !reason.trim()}
            onClick={() =>
              pending && void saveChange(pending, reason, pending.target)
            }
          >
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
