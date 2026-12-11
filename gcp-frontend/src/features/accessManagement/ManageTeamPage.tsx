import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Spinner } from "react-bootstrap";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { readAccessContext, readActAsUser } from "@/src/lib/access/client";
import { managementRequest } from "./api";
import { ChangeReview } from "./Controls";
import { TeamEditor } from "./TeamEditor";
import type { Team } from "./model";
import styles from "./TeamEditor.module.css";

export function ManageTeamPage() {
  const { checking, user } = useRequireAuth({ redirectIfNoBrand: false });
  const context = user?.access?.selectedContext ?? null;
  const organizations = user?.access?.managementOrganizations ?? [];
  const [selectedOrganization, setSelectedOrganization] = useState("");
  const selected =
    organizations.find((value) => value.id === selectedOrganization) ??
    organizations[0];
  const allowed =
    !checking &&
    user?.access?.canManageTeam === true &&
    organizations.length > 0;
  const organizationId = allowed && selected ? selected.id : null;
  const actorRole = selected?.role === "owner" ? "owner" : "admin";
  const identity = `${user?.id ?? ""}:${organizationId ?? ""}`;
  const [loaded, setLoaded] = useState<{ identity: string; team: Team } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const loadVersion = useRef<symbol | null>(null);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!organizationId || readAccessContext() !== context) return;
      const version = Symbol("team-load");
      const target = readActAsUser();
      loadVersion.current = version;
      const current = () =>
        !signal?.aborted &&
        loadVersion.current === version &&
        readAccessContext() === context &&
        readActAsUser() === target;
      setLoading(true);
      setError("");
      try {
        const team = await managementRequest<Team>(
          `/organizations/${organizationId}/team`,
          "GET",
          undefined,
          signal,
        );
        if (current()) setLoaded({ identity, team });
      } catch (failure) {
        if (!current()) return;
        setLoaded(null);
        const message =
          failure instanceof Error
            ? failure.message
            : "Unable to load your team.";
        setError(message);
        throw new Error(message);
      } finally {
        if (current()) setLoading(false);
      }
    },
    [organizationId, context, identity],
  );
  useEffect(() => {
    setLoaded(null);
    const controller = new AbortController();
    void load(controller.signal).catch(() => {});
    return () => {
      controller.abort();
      loadVersion.current = null;
    };
  }, [load]);
  if (checking)
    return (
      <div className={styles.page}>
        <Spinner size="sm" /> Checking access…
      </div>
    );
  if (!allowed)
    return (
      <Alert variant="warning" className="m-4">
        Team management is available only for franchisees where you are an owner
        or admin.
      </Alert>
    );
  const team = loaded?.identity === identity ? loaded.team : null;
  const franchiseeControl = (
    <div className={styles.franchiseeControl}>
      {organizations.length > 1 ? (
        <select
          className={styles.roleSelect}
          aria-label="Franchisee"
          value={organizationId ?? ""}
          onChange={(event) => setSelectedOrganization(event.target.value)}
        >
          {organizations.map((organization) => (
            <option key={organization.id} value={organization.id}>
              {organization.label}
            </option>
          ))}
        </select>
      ) : (
        <span className={styles.franchiseeLabel}>{selected?.label}</span>
      )}
      <button
        type="button"
        className={styles.refresh}
        disabled={loading}
        onClick={() => void load().catch(() => {})}
      >
        Refresh
      </button>
    </div>
  );
  return (
    <main className={styles.page}>
      {error && <Alert variant="danger">{error}</Alert>}
      {!team && <div className="mb-3">{franchiseeControl}</div>}
      {loading && !team && (
        <div>
          <Spinner size="sm" /> Loading your team…
        </div>
      )}
      <ChangeReview key={identity} context={context} reload={load}>
        {(review) =>
          team && team.organization.id === organizationId ? (
            <TeamEditor
              key={`${identity}:${team.organization.revision}:${team.modules.map((module) => `${module.brand_key}-${module.module_id}-${module.enabled}-${module.revision}`).join(",")}:${team.members.map((member) => `${member.id}-${member.revision}`).join(",")}:${team.invitations.map((invite) => `${invite.id}-${invite.revision}`).join(",")}`}
              team={team}
              actorRole={actorRole}
              actorUserId={user?.id}
              review={review}
              franchiseeControl={franchiseeControl}
            />
          ) : null
        }
      </ChangeReview>
    </main>
  );
}
