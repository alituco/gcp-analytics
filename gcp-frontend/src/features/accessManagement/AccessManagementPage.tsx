import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Dropdown,
  Form,
  Modal,
  Offcanvas,
  Spinner,
} from "react-bootstrap";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { readAccessContext } from "@/src/lib/access/client";
import { managementRequest } from "./api";
import { ChangeReview, type ReviewChange } from "./Controls";
import {
  TeamEditor,
  MemberAccessEditor,
  TeamInvitationEditor,
} from "./TeamEditor";
import { BrandModuleSettings } from "./BrandModuleSettings";
import { StaffInvitationEditor, UserAccessEditor } from "./StaffEditor";
import { FranchiseeSettings, StoreTransfers } from "./FranchiseeEditor";
import {
  franchiseeStatus,
  roleName,
  showFranchiseeInAccess,
  type Franchisee,
  type Invitation,
  type Overview,
  type Team,
  type User,
} from "./model";
import {
  filterPeople,
  initials,
  membershipScope,
  personPresentation,
  type PeopleFilter,
} from "./presentation";
import styles from "./AccessManagement.module.css";

export { ManageTeamPage } from "./ManageTeamPage";

const FILTERS: { id: PeopleFilter; label: string }[] = [
  { id: "all", label: "Everyone" },
  { id: "staff", label: "Staff" },
  { id: "franchisees", label: "Franchisee teams" },
  { id: "invited", label: "Invited" },
  { id: "disabled", label: "Disabled" },
];
const TABS = [
  { id: "people", label: "People" },
  { id: "franchisees", label: "Franchisees" },
  { id: "reports", label: "Brand reports" },
  { id: "history", label: "History" },
];

function BrandLabels({
  keys,
  overview,
}: {
  keys: string[];
  overview: Overview;
}) {
  return (
    <span className={styles.brands}>
      {keys.length ? (
        keys.map((key) => (
          <span key={key} className={styles.brand} data-brand={key}>
            <i className={styles.dot} />
            {overview.brands.find((b) => b.brand_key === key)?.display_name ??
              key}
          </span>
        ))
      ) : (
        <span className={styles.muted}>—</span>
      )}
    </span>
  );
}

function TeamLoader({
  franchiseeId,
  context,
  version,
  children,
}: {
  franchiseeId: number;
  context: string | null;
  version: number;
  children: (team: Team) => React.ReactNode;
}) {
  const requestKey = `${franchiseeId}:${context}:${version}`;
  const [state, setState] = useState<{
    key: string;
    team?: Team;
    error?: string;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void managementRequest<Team>(
      `/franchisees/${franchiseeId}/team`,
      "GET",
      undefined,
      controller.signal,
    )
      .then((team) => {
        if (!controller.signal.aborted && readAccessContext() === context)
          setState({ key: requestKey, team });
      })
      .catch((failure) => {
        if (!controller.signal.aborted && readAccessContext() === context)
          setState({
            key: requestKey,
            error:
              failure instanceof Error
                ? failure.message
                : "Unable to load this team.",
          });
      });
    return () => controller.abort();
  }, [franchiseeId, requestKey, context]);
  if (state?.key !== requestKey)
    return (
      <div className={styles.empty} role="status">
        <Spinner size="sm" /> Loading team…
      </div>
    );
  if (state.error) return <Alert variant="danger">{state.error}</Alert>;
  return state.team ? <>{children(state.team)}</> : null;
}

function PersonDrawer({
  person,
  overview,
  review,
  context,
  version,
  onClose,
  actorUserId,
}: {
  person: User;
  overview: Overview;
  review: ReviewChange;
  context: string | null;
  version: number;
  onClose: () => void;
  actorUserId: string;
}) {
  const presentation = personPresentation(person, overview);
  const [membershipId, setMembershipId] = useState("");
  const membership = presentation.memberships.find(
    (m) => m.id === membershipId,
  );
  return (
    <Offcanvas
      show
      onHide={onClose}
      placement="end"
      className={styles.drawer}
      aria-labelledby="person-access-title"
    >
      <Offcanvas.Header closeButton>
        <Offcanvas.Title as="h2" id="person-access-title">
          Edit access
        </Offcanvas.Title>
      </Offcanvas.Header>
      <Offcanvas.Body>
        <div className={styles.personHeading}>
          <span className={`${styles.avatar} ${styles.avatarLarge}`}>
            {initials(person.email)}
          </span>
          <div>
            <strong>{person.email}</strong>
            <div className={styles.pills}>
              <span
                className={`${styles.pill} ${person.is_active ? styles.pillGreen : styles.pillRed}`}
              >
                {person.is_active ? "Active account" : "Disabled account"}
              </span>
            </div>
          </div>
        </div>
        <div className={styles.summary}>{presentation.summary}</div>
        {membership && membership.franchisee_id != null ? (
          <>
            <button className={styles.back} onClick={() => setMembershipId("")}>
              ← All access for this person
            </button>
            <h2 className="fs-16 mb-3">{membership.organization_name}</h2>
            <TeamLoader
              franchiseeId={Number(membership.franchisee_id)}
              context={context}
              version={version}
            >
              {(team) => {
                const member = team.members.find((m) => m.id === membership.id);
                return member ? (
                  <MemberAccessEditor
                    key={`${member.id}:${member.revision}`}
                    member={member}
                    team={team}
                    actorRole="platform"
                    actorUserId={actorUserId}
                    basePath={`/franchisees/${membership.franchisee_id}`}
                    review={review}
                    onCancel={() => setMembershipId("")}
                  />
                ) : (
                  <Alert variant="warning">
                    This membership has changed. Refresh the people list.
                  </Alert>
                );
              }}
            </TeamLoader>
          </>
        ) : (
          <>
            {presentation.memberships.length > 0 && (
              <section className={styles.section}>
                <h2>Franchisee access</h2>
                {presentation.memberships.map((member) => (
                  <button
                    key={member.id}
                    className={styles.memberButton}
                    disabled={member.franchisee_id == null}
                    onClick={() => setMembershipId(member.id)}
                  >
                    <span>
                      <strong>{member.organization_name}</strong>
                      <small>{membershipScope(member)}</small>
                    </span>
                    <span className={styles.pill}>{roleName(member.role)}</span>
                  </button>
                ))}
              </section>
            )}
            <UserAccessEditor
              key={`${person.id}:${person.access_revision}:${person.platform_revision}:${person.dbac_revision}:${presentation.profile?.revision}`}
              user={person}
              profile={presentation.profile}
              overview={overview}
              review={review}
            />
          </>
        )}
      </Offcanvas.Body>
    </Offcanvas>
  );
}

function InvitationDetails({
  invitation,
  overview,
  review,
  onClose,
}: {
  invitation: Invitation;
  overview: Overview;
  review: ReviewChange;
  onClose: () => void;
}) {
  const expired = new Date(invitation.expires_at).getTime() <= Date.now();
  const status =
    invitation.status === "pending" && expired ? "Expired" : invitation.status;
  return (
    <Modal
      show
      onHide={onClose}
      centered
      contentClassName={styles.modal}
      aria-labelledby="invitation-detail-title"
    >
      <Modal.Header closeButton>
        <Modal.Title as="h2" id="invitation-detail-title">
          Invitation
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div className={styles.personHeading}>
          <span className={styles.avatar}>{initials(invitation.email)}</span>
          <div>
            <strong>{invitation.email}</strong>
            <div className={styles.pills}>
              <span className={`${styles.pill} ${styles.pillAmber}`}>
                {status}
              </span>
            </div>
          </div>
        </div>
        <p>
          {invitation.target_kind === "staff"
            ? "Corporate staff"
            : `${invitation.organization_name ?? overview.franchisees.find((f) => f.organizationId === invitation.organization_id)?.name ?? "Franchisee team"} · ${roleName(invitation.target_role ?? "viewer")}`}
        </p>
        <p className={styles.invitationMeta}>
          Expires {new Date(invitation.expires_at).toLocaleString()}. The
          recipient must verify this email to accept.
        </p>
        <p className={styles.invitationMeta}>
          The original link is shown only when an invitation is created. To
          replace it, cancel this invitation and invite the person again.
        </p>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onClose}>
          Close
        </Button>
        {invitation.status === "pending" && (
          <Button
            variant="outline-danger"
            onClick={() => {
              onClose();
              review({
                title: "Cancel invitation",
                summary: [
                  invitation.email,
                  "This invitation link will stop working.",
                ],
                path: `/invitations/${invitation.id}/revoke`,
                method: "POST",
                body: { expectedRevision: Number(invitation.revision) },
                onSaved: onClose,
              });
            }}
          >
            Cancel invitation
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
}

function InvitePerson({
  overview,
  context,
  version,
  review,
  onClose,
}: {
  overview: Overview;
  context: string | null;
  version: number;
  review: ReviewChange;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<"franchisee" | "staff">("franchisee");
  const [franchiseeId, setFranchiseeId] = useState("");
  const franchisee = overview.franchisees.find(
    (f) => String(f.id) === franchiseeId,
  );
  return (
    <Modal
      show
      onHide={onClose}
      centered
      scrollable
      contentClassName={styles.modal}
      aria-labelledby="invite-person-title"
    >
      <Modal.Header closeButton>
        <Modal.Title as="h2" id="invite-person-title">
          Invite person
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div className={styles.roleChoice}>
          <button
            aria-pressed={kind === "franchisee"}
            onClick={() => setKind("franchisee")}
          >
            Franchisee team<small>Access to their stores and reports</small>
          </button>
          <button
            aria-pressed={kind === "staff"}
            onClick={() => setKind("staff")}
          >
            Corporate staff<small>Brand reporting and optional DBAC</small>
          </button>
        </div>
        {kind === "staff" ? (
          <StaffInvitationEditor
            embedded
            overview={overview}
            review={review}
            onCancel={onClose}
            onSaved={onClose}
          />
        ) : (
          <>
            <Form.Label htmlFor="invite-franchisee">Franchisee</Form.Label>
            <Form.Select
              id="invite-franchisee"
              className="mb-3"
              value={franchiseeId}
              onChange={(e) => setFranchiseeId(e.target.value)}
            >
              <option value="">Choose a franchisee</option>
              {overview.franchisees.filter(showFranchiseeInAccess).map((f) => (
                <option key={f.id} value={f.id} disabled={!f.grantable}>
                  {f.name}
                  {f.grantable ? "" : ` · ${franchiseeStatus(f)}`}
                </option>
              ))}
            </Form.Select>
            {franchisee?.grantable ? (
              <TeamLoader
                franchiseeId={franchisee.id}
                context={context}
                version={version}
              >
                {(team) => (
                  <TeamInvitationEditor
                    team={team}
                    actorRole="platform"
                    review={review}
                    basePath={`/franchisees/${franchisee.id}`}
                    onCancel={onClose}
                    onSaved={onClose}
                  />
                )}
              </TeamLoader>
            ) : (
              <p className={styles.invitationMeta}>
                Choose the franchisee this person should join. Their stores
                follow that franchisee’s assignments.
              </p>
            )}
          </>
        )}
      </Modal.Body>
    </Modal>
  );
}

export function AccessManagementPage() {
  const { checking, user } = useRequireAuth({ redirectIfNoBrand: false });
  const allowed = user?.access?.canManagePlatform === true;
  const context = user?.access?.selectedContext ?? null;
  const actorUserId = String(user?.id ?? "");
  const [loaded, setLoaded] = useState<{
    actor: string;
    context: string | null;
    data: Overview;
  } | null>(null);
  const overview =
    loaded?.actor === actorUserId && loaded.context === context
      ? loaded.data
      : null;
  const [selectedUser, setSelectedUser] = useState("");
  const [selectedFranchisee, setSelectedFranchisee] = useState("");
  const [selectedInvitation, setSelectedInvitation] = useState("");
  const [activeTab, setActiveTab] = useState("people");
  const [filter, setFilter] = useState<PeopleFilter>("all");
  const [query, setQuery] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const loadVersion = useRef<symbol | null>(null);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!allowed || readAccessContext() !== context) return;
      const token = Symbol("access-load");
      loadVersion.current = token;
      setLoading(true);
      setError("");
      try {
        const data = await managementRequest<Overview>(
          "/admin/overview",
          "GET",
          undefined,
          signal,
        );
        if (
          signal?.aborted ||
          loadVersion.current !== token ||
          readAccessContext() !== context
        )
          return;
        setLoaded({ actor: actorUserId, context, data });
        setVersion((v) => v + 1);
      } catch (failure) {
        if (signal?.aborted || loadVersion.current !== token) return;
        setLoaded(null);
        setError(
          failure instanceof Error
            ? failure.message
            : "Unable to load access settings.",
        );
        throw failure;
      } finally {
        if (!signal?.aborted && loadVersion.current === token)
          setLoading(false);
      }
    },
    [allowed, context, actorUserId],
  );
  useEffect(() => {
    const controller = new AbortController();
    setLoaded(null);
    setSelectedUser("");
    setSelectedFranchisee("");
    setSelectedInvitation("");
    setInviteOpen(false);
    if (allowed) void load(controller.signal).catch(() => undefined);
    return () => {
      controller.abort();
      loadVersion.current = null;
    };
  }, [load, allowed]);
  if (checking)
    return (
      <div className={styles.empty}>
        <Spinner size="sm" /> Checking access…
      </div>
    );
  if (!allowed)
    return (
      <Alert variant="warning">
        Platform administrator access is required.
      </Alert>
    );
  const person = overview?.users.find((u) => String(u.id) === selectedUser);
  const franchisee = overview?.franchisees.find(
    (f) => String(f.id) === selectedFranchisee,
  );
  const invitation = overview?.invitations?.find(
    (i) => i.id === selectedInvitation,
  );
  const people = overview ? filterPeople(overview, filter, query) : [];
  const pending = (overview?.invitations ?? []).filter(
    (i) => i.status === "pending",
  );
  const displayedInvites = ["all", "invited"].includes(filter)
    ? pending.filter((i) =>
        `${i.email} ${i.organization_name ?? ""}`
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      )
    : [];
  return (
    <main className={styles.page} aria-label="Access administration">
      <div className={styles.heading}>
        <div>
          <h1>Access</h1>
          <p>Everyone who can sign in, and what they can see.</p>
        </div>
        <div className={styles.actions}>
          <Button
            size="sm"
            variant="outline-secondary"
            disabled={loading}
            onClick={() => void load().catch(() => undefined)}
            aria-label="Refresh access"
          >
            ↻
          </Button>
          <Button
            disabled={!overview || loading}
            onClick={() => setInviteOpen(true)}
          >
            + Invite person
          </Button>
        </div>
      </div>
      <div className={styles.tabBar}>
        <div
          className={styles.tabs}
          role="tablist"
          aria-label="Access sections"
        >
          {TABS.map((tab) => (
            <button
              key={tab.id}
              className={styles.tab}
              role="tab"
              id={`access-tab-${tab.id}`}
              aria-controls="access-panel"
              tabIndex={
                activeTab === tab.id ||
                (!TABS.some((item) => item.id === activeTab) &&
                  tab.id === "people")
                  ? 0
                  : -1
              }
              aria-selected={activeTab === tab.id}
              onKeyDown={(event) => {
                const index = TABS.findIndex((item) => item.id === tab.id);
                const next =
                  event.key === "ArrowRight"
                    ? (index + 1) % TABS.length
                    : event.key === "ArrowLeft"
                      ? (index - 1 + TABS.length) % TABS.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? TABS.length - 1
                          : null;
                if (next == null) return;
                event.preventDefault();
                setActiveTab(TABS[next].id);
                setSelectedFranchisee("");
                document.getElementById(`access-tab-${TABS[next].id}`)?.focus();
              }}
              onClick={() => {
                setActiveTab(tab.id);
                setSelectedFranchisee("");
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <Dropdown className={styles.tools}>
          <Dropdown.Toggle size="sm" variant="outline-secondary">
            More
          </Dropdown.Toggle>
          <Dropdown.Menu>
            <Dropdown.Item onClick={() => setActiveTab("transfers")}>
              Store transfers &amp; history
            </Dropdown.Item>
            <Dropdown.Item onClick={() => setActiveTab("invitations")}>
              All invitations
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown>
      </div>
      {error && <Alert variant="danger">{error}</Alert>}
      {!overview && loading && (
        <div className={styles.empty} role="status">
          <Spinner size="sm" /> Loading access…
        </div>
      )}
      <ChangeReview
        key={`${actorUserId}:${context}`}
        context={context}
        reload={load}
      >
        {(review) =>
          overview ? (
            <section
              id="access-panel"
              role="tabpanel"
              aria-labelledby={
                TABS.some((tab) => tab.id === activeTab)
                  ? `access-tab-${activeTab}`
                  : undefined
              }
              aria-label={
                activeTab === "transfers"
                  ? "Store transfers and history"
                  : activeTab === "invitations"
                    ? "All invitations"
                    : undefined
              }
            >
              {activeTab === "people" && (
                <>
                  <div className={styles.toolbar}>
                    <label className={styles.search}>
                      <span aria-hidden>⌕</span>
                      <input
                        aria-label="Search people"
                        placeholder="Search email, role, or franchisee"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </label>
                    <div className={styles.filters} aria-label="Filter people">
                      {FILTERS.map((f) => (
                        <button
                          key={f.id}
                          aria-pressed={filter === f.id}
                          onClick={() => setFilter(f.id)}
                        >
                          {f.label}
                          <span className={styles.count}>
                            {f.id === "invited"
                              ? pending.length
                              : filterPeople(overview, f.id, "").length +
                                (f.id === "all" ? pending.length : 0)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className={styles.list} aria-label="People list">
                    <div
                      className={`${styles.row} ${styles.rowHead}`}
                      aria-hidden
                    >
                      <span>Person</span>
                      <span>Access</span>
                      <span>Brands</span>
                      <span>Franchisee</span>
                      <span />
                    </div>
                    {people.map((p) => {
                      const info = personPresentation(p, overview);
                      return (
                        <button
                          key={p.id}
                          className={styles.row}
                          onClick={() => setSelectedUser(String(p.id))}
                          aria-label={`Edit access for ${p.email}`}
                        >
                          <span className={styles.person}>
                            <span className={styles.avatar}>
                              {initials(p.email)}
                            </span>
                            <span className={styles.personText}>
                              <strong>{p.email}</strong>
                              <small>
                                {!p.is_active
                                  ? "Disabled account"
                                  : p.authorization_version !== 2
                                    ? "Access setup needed"
                                    : "Active account"}
                              </small>
                            </span>
                          </span>
                          <span className={styles.pills}>
                            {info.roles.length ? (
                              info.roles.map((role) => (
                                <span key={role} className={styles.pill}>
                                  {role}
                                </span>
                              ))
                            ) : (
                              <span className={styles.scope}>
                                No active role
                              </span>
                            )}
                          </span>
                          <BrandLabels
                            keys={info.brandKeys}
                            overview={overview}
                          />
                          <span className={styles.scope}>
                            {info.franchiseeNames.join(", ") || "—"}
                          </span>
                          <span className={styles.chevron}>›</span>
                        </button>
                      );
                    })}
                    {displayedInvites.map((i) => (
                      <button
                        key={i.id}
                        className={styles.row}
                        onClick={() => setSelectedInvitation(i.id)}
                        aria-label={`Invitation for ${i.email}`}
                      >
                        <span className={styles.person}>
                          <span className={styles.avatar}>@</span>
                          <span className={styles.personText}>
                            <strong>{i.email}</strong>
                            <small>
                              {new Date(i.expires_at).getTime() <= Date.now()
                                ? "Invitation expired"
                                : "Invitation pending"}
                            </small>
                          </span>
                        </span>
                        <span className={styles.pills}>
                          <span
                            className={`${styles.pill} ${styles.pillAmber}`}
                          >
                            {i.target_kind === "staff"
                              ? "Staff invite"
                              : roleName(i.target_role ?? "viewer")}
                          </span>
                        </span>
                        <span className={styles.brands}>—</span>
                        <span className={styles.scope}>
                          {i.organization_name ?? "Corporate staff"}
                        </span>
                        <span className={styles.chevron}>›</span>
                      </button>
                    ))}
                    {!people.length && !displayedInvites.length && (
                      <div className={styles.empty}>
                        No people match this search.
                      </div>
                    )}
                  </div>
                </>
              )}
              {activeTab === "franchisees" &&
                (franchisee ? (
                  <>
                    <button
                      className={styles.back}
                      onClick={() => setSelectedFranchisee("")}
                    >
                      ← All franchisees
                    </button>
                    <TeamLoader
                      franchiseeId={franchisee.id}
                      context={context}
                      version={version}
                    >
                      {(team) => (
                        <>
                          {(franchisee.grantable ||
                            team.organization.is_active) &&
                          franchisee.isActive ? (
                            <TeamEditor
                              key={`${franchisee.id}:${version}`}
                              team={team}
                              actorRole="platform"
                              actorUserId={actorUserId}
                              review={review}
                              users={overview.users}
                              basePath={`/franchisees/${franchisee.id}`}
                            />
                          ) : (
                            <Alert variant="warning">
                              {franchisee.name}: {franchiseeStatus(franchisee)}.
                              Restore access before managing this team.
                            </Alert>
                          )}
                          <FranchiseeSettings
                            team={team}
                            franchisee={franchisee}
                            overview={overview}
                            review={review}
                          />
                        </>
                      )}
                    </TeamLoader>
                  </>
                ) : (
                  <FranchiseeList
                    overview={overview}
                    onSelect={(f) => setSelectedFranchisee(String(f.id))}
                  />
                ))}
              {activeTab === "reports" && (
                <BrandModuleSettings
                  key={overview.brandModules.revision}
                  overview={overview}
                  review={review}
                />
              )}
              {activeTab === "history" && (
                <div className={`${styles.list} ${styles.feed}`}>
                  {overview.audit.length ? (
                    overview.audit.map((event) => (
                      <div key={event.id} className={styles.event}>
                        <time>
                          {new Date(event.created_at).toLocaleString()}
                        </time>
                        <div>
                          {event.action.replace(/[_.]/g, " ")}
                          <p>{event.reason}</p>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className={styles.empty}>
                      No access changes recorded.
                    </div>
                  )}
                </div>
              )}
              {activeTab === "transfers" && (
                <StoreTransfers overview={overview} review={review} />
              )}
              {activeTab === "invitations" && (
                <div className={styles.list}>
                  {overview.invitations?.map((i) => (
                    <button
                      key={i.id}
                      className={`${styles.row} ${styles.fullRow}`}
                      onClick={() => setSelectedInvitation(i.id)}
                    >
                      <strong>{i.email}</strong>
                      <span className={styles.scope}>
                        {i.organization_name ?? "Corporate staff"}
                      </span>
                      <span className={styles.scope}>
                        {new Date(i.expires_at).toLocaleDateString()}
                      </span>
                      <span className={styles.pill}>{i.status}</span>
                      <span className={styles.chevron}>›</span>
                    </button>
                  ))}
                  {!overview.invitations?.length && (
                    <div className={styles.empty}>No invitations yet.</div>
                  )}
                </div>
              )}
              {person && (
                <PersonDrawer
                  key={person.id}
                  person={person}
                  overview={overview}
                  review={review}
                  context={context}
                  version={version}
                  actorUserId={actorUserId}
                  onClose={() => setSelectedUser("")}
                />
              )}
              {invitation && (
                <InvitationDetails
                  invitation={invitation}
                  overview={overview}
                  review={review}
                  onClose={() => setSelectedInvitation("")}
                />
              )}
              {inviteOpen && (
                <InvitePerson
                  overview={overview}
                  context={context}
                  version={version}
                  review={review}
                  onClose={() => setInviteOpen(false)}
                />
              )}
            </section>
          ) : null
        }
      </ChangeReview>
    </main>
  );
}

function FranchiseeList({
  overview,
  onSelect,
}: {
  overview: Overview;
  onSelect: (franchisee: Franchisee) => void;
}) {
  const [query, setQuery] = useState("");
  const franchisees = overview.franchisees
    .filter(showFranchiseeInAccess)
    .filter((f) => f.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      <div className={styles.toolbar}>
        <label className={styles.search}>
          <span aria-hidden>⌕</span>
          <input
            aria-label="Search franchisees"
            placeholder="Search franchisees"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className={styles.list} aria-label="Franchisees">
        <div
          className={`${styles.row} ${styles.rowHead} ${styles.fullRow}`}
          aria-hidden
        >
          <span>Franchisee</span>
          <span>Stores</span>
          <span>People</span>
          <span>Status</span>
          <span />
        </div>
        {franchisees.map((f) => {
          const members =
            overview.memberships?.filter(
              (m) => Number(m.franchisee_id) === f.id && m.status !== "revoked",
            ) ?? [];
          return (
            <button
              className={`${styles.row} ${styles.fullRow}`}
              key={f.id}
              onClick={() => onSelect(f)}
            >
              <span className={styles.person}>
                <span className={styles.avatar}>{initials(f.name)}</span>
                <strong>{f.name}</strong>
              </span>
              <span className={styles.scope}>
                {f.currentStoreCount} current
                {f.historicalStoreCount > 0
                  ? ` · ${f.historicalStoreCount} historical`
                  : ""}
              </span>
              <span className={styles.scope}>{members.length} people</span>
              <span
                className={`${styles.pill} ${f.grantable ? styles.pillGreen : styles.pillAmber}`}
              >
                {f.grantable
                  ? "Active"
                  : !f.isActive
                    ? "Inactive"
                    : f.unavailableReason === "access_suspended"
                      ? "Suspended"
                      : "Needs ownership"}
              </span>
              <span className={styles.chevron}>›</span>
            </button>
          );
        })}
        {!franchisees.length && (
          <div className={styles.empty}>No franchisees match this search.</div>
        )}
      </div>
    </>
  );
}
