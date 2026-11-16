import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Form,
  Spinner,
  Table,
  Tab,
  Nav,
  Dropdown,
} from "react-bootstrap";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { readAccessContext } from "@/src/lib/access/client";
import { managementRequest } from "./api";
import { ChangeReview } from "./Controls";
import { TeamEditor } from "./TeamEditor";
import { BrandModuleSettings } from "./BrandModuleSettings";
import { StaffInvitationEditor, UserAccessEditor } from "./StaffEditor";
import { FranchiseeSettings, StoreTransfers } from "./FranchiseeEditor";
import {
  franchiseeStatus,
  showFranchiseeInAccess,
  type Overview,
  type Team,
} from "./model";

export function AccessManagementPage() {
  const { checking, user } = useRequireAuth({ redirectIfNoBrand: false });
  const allowed = user?.access?.canManagePlatform === true;
  const context = user?.access?.selectedContext ?? null;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [selectedUser, setSelectedUser] = useState("");
  const [activeTab, setActiveTab] = useState("franchisees");
  const [selectedFranchisee, setSelectedFranchisee] = useState("");
  const [team, setTeam] = useState<Team | null>(null);
  const [teamFranchiseeId, setTeamFranchiseeId] = useState("");
  const loadVersion = useRef<symbol | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!allowed || readAccessContext() !== context) return;
      const version = Symbol("franchisee-load");
      loadVersion.current = version;
      setLoading(true);
      setError("");
      try {
        const next = await managementRequest<Overview>(
          "/admin/overview",
          "GET",
          undefined,
          signal,
        );
        const nextTeam = selectedFranchisee
          ? await managementRequest<Team>(
              `/franchisees/${selectedFranchisee}/team`,
              "GET",
              undefined,
              signal,
            )
          : null;
        if (signal?.aborted || version !== loadVersion.current) return;
        setOverview(next);
        setTeam(nextTeam);
        setTeamFranchiseeId(selectedFranchisee);
      } catch (failure) {
        if (signal?.aborted || version !== loadVersion.current) return;
        setOverview(null);
        setTeam(null);
        const message =
          failure instanceof Error
            ? failure.message
            : "Unable to load access settings.";
        setError(message);
        throw new Error(message);
      } finally {
        if (!signal?.aborted && version === loadVersion.current)
          setLoading(false);
      }
    },
    [allowed, selectedFranchisee, context],
  );
  useEffect(() => {
    setOverview(null);
    setTeam(null);
    const controller = new AbortController();
    void load(controller.signal).catch(() => {});
    return () => {
      controller.abort();
      loadVersion.current = null;
    };
  }, [load]);
  if (checking)
    return (
      <div className="p-4">
        <Spinner size="sm" /> Checking access…
      </div>
    );
  if (!allowed)
    return (
      <Alert variant="warning" className="m-4">
        Platform administration is not available for this account.
      </Alert>
    );
  const account = overview?.users.find(
    (candidate) => String(candidate.id) === selectedUser,
  );
  const profile = overview?.staffProfiles.find(
    (candidate) => String(candidate.user_id) === selectedUser,
  );
  const franchisee = overview?.franchisees.find(
    (candidate) => String(candidate.id) === selectedFranchisee,
  );
  return (
    <div className="container-fluid py-4">
      <div className="d-flex justify-content-between align-items-center mb-3">
        <div>
          <h1 className="h3 mb-1">Access administration</h1>
          <p className="text-muted mb-0">
            Choose a franchisee to manage its team, or set reports for an entire
            brand.
          </p>
        </div>
        <Button
          variant="outline-primary"
          disabled={loading}
          onClick={() => void load().catch(() => {})}
        >
          Refresh
        </Button>
      </div>
      {error && <Alert variant="danger">{error}</Alert>}
      {loading && (
        <div className="py-3">
          <Spinner size="sm" /> Loading access settings…
        </div>
      )}
      {overview && (
        <ChangeReview context={context} reload={load}>
          {(review) => (
            <Tab.Container
              activeKey={activeTab}
              onSelect={(key) => {
                if (key) setActiveTab(key);
              }}
            >
              <div className="d-flex align-items-center justify-content-between gap-3 flex-wrap mb-4">
                <Nav variant="tabs" aria-label="Access settings">
                  <Nav.Item>
                    <Nav.Link eventKey="franchisees">Franchisees</Nav.Link>
                  </Nav.Item>
                  <Nav.Item>
                    <Nav.Link eventKey="people">People</Nav.Link>
                  </Nav.Item>
                  <Nav.Item>
                    <Nav.Link eventKey="brand-modules">Brand modules</Nav.Link>
                  </Nav.Item>
                </Nav>
                <Dropdown>
                  <Dropdown.Toggle variant="outline-secondary" size="sm">
                    More
                  </Dropdown.Toggle>
                  <Dropdown.Menu>
                    <Dropdown.Item
                      as="button"
                      onClick={() => setActiveTab("transfers")}
                    >
                      Store transfers
                    </Dropdown.Item>
                    <Dropdown.Item
                      as="button"
                      onClick={() => setActiveTab("invitations")}
                    >
                      Invitations
                    </Dropdown.Item>
                    <Dropdown.Item
                      as="button"
                      onClick={() => setActiveTab("audit")}
                    >
                      Recent changes
                    </Dropdown.Item>
                  </Dropdown.Menu>
                </Dropdown>
              </div>
              <Tab.Content>
                <Tab.Pane eventKey="people">
                  <Card className="custom-card">
                    <Card.Header>
                      <Card.Title>Existing accounts</Card.Title>
                    </Card.Header>
                    <Card.Body>
                      <Form.Label htmlFor="access-person">
                        Manage a person
                      </Form.Label>
                      <Form.Select
                        id="access-person"
                        value={selectedUser}
                        onChange={(event) =>
                          setSelectedUser(event.target.value)
                        }
                      >
                        <option value="">Choose a person</option>
                        {overview.users.map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.email}
                            {candidate.is_active ? "" : " · disabled"}
                          </option>
                        ))}
                      </Form.Select>
                    </Card.Body>
                  </Card>
                  {account && (
                    <UserAccessEditor
                      key={`${account.id}:${account.access_revision}:${account.platform_revision}:${account.dbac_revision}:${profile?.revision}`}
                      user={account}
                      profile={profile}
                      overview={overview}
                      review={review}
                    />
                  )}
                  <StaffInvitationEditor overview={overview} review={review} />
                </Tab.Pane>
                <Tab.Pane eventKey="franchisees">
                  <Card className="custom-card">
                    <Card.Header>
                      <Card.Title>Franchisee access</Card.Title>
                    </Card.Header>
                    <Card.Body>
                      <Form.Label htmlFor="access-franchisee">
                        Franchisee
                      </Form.Label>
                      <Form.Select
                        id="access-franchisee"
                        value={selectedFranchisee}
                        onChange={(event) =>
                          setSelectedFranchisee(event.target.value)
                        }
                      >
                        <option value="">Choose a franchisee</option>
                        {overview.franchisees
                          .filter(showFranchiseeInAccess)
                          .map((candidate) => (
                            <option
                              key={candidate.id}
                              value={candidate.id}
                              disabled={
                                !candidate.isActive ||
                                (!candidate.grantable &&
                                  candidate.unavailableReason !==
                                    "access_suspended")
                              }
                            >
                              {candidate.name} · {franchiseeStatus(candidate)}
                            </option>
                          ))}
                      </Form.Select>
                    </Card.Body>
                  </Card>
                  {team &&
                    franchisee &&
                    teamFranchiseeId === selectedFranchisee && (
                      <>
                        {franchisee.grantable && team.organization.is_active ? (
                          <TeamEditor
                            key={`${team.organization.id}:${team.organization.revision}:${team.modules.map((module) => `${module.brand_key}-${module.module_id}-${module.enabled}-${module.revision}`).join(",")}:${team.members.map((member) => `${member.id}-${member.revision}`).join(",")}`}
                            team={team}
                            actorRole="platform"
                            basePath={`/franchisees/${franchisee.id}`}
                            review={review}
                            users={overview.users}
                          />
                        ) : (
                          <Alert variant="warning">
                            {franchiseeStatus(franchisee)}. Team and report
                            changes are unavailable while access is suspended or
                            ownership is unconfirmed.
                          </Alert>
                        )}
                        <FranchiseeSettings
                          key={`${franchisee.id}:${team.organization.revision}`}
                          team={team}
                          franchisee={franchisee}
                          overview={overview}
                          review={review}
                        />
                      </>
                    )}
                </Tab.Pane>
                <Tab.Pane eventKey="brand-modules">
                  <BrandModuleSettings
                    key={overview.brandModules.revision}
                    overview={overview}
                    review={review}
                  />
                </Tab.Pane>
                <Tab.Pane eventKey="transfers">
                  <h2 className="h5 mb-3">Store transfers</h2>
                  <StoreTransfers
                    key={overview.stores
                      .map((store) => `${store.id}-${store.ownership_revision}`)
                      .join(",")}
                    overview={overview}
                    review={review}
                  />
                </Tab.Pane>
                <Tab.Pane eventKey="invitations">
                  <h2 className="h5 mb-3">Invitations</h2>
                  <Card className="custom-card">
                    <Card.Body>
                      <Table responsive>
                        <thead>
                          <tr>
                            <th>Email</th>
                            <th>Invitation</th>
                            <th>Status</th>
                            <th>Expires</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {overview.invitations?.map((invite) => (
                            <tr key={invite.id}>
                              <td>{invite.email}</td>
                              <td>
                                {invite.target_kind === "staff"
                                  ? "Staff"
                                  : `Franchisee ${invite.target_role}`}
                              </td>
                              <td>{invite.status}</td>
                              <td>
                                {new Date(
                                  invite.expires_at,
                                ).toLocaleDateString()}
                              </td>
                              <td>
                                {invite.status === "pending" && (
                                  <Button
                                    size="sm"
                                    variant="outline-danger"
                                    onClick={() =>
                                      review({
                                        title: "Cancel invitation",
                                        summary: [
                                          invite.email,
                                          "This invitation link will stop working.",
                                        ],
                                        path: `/invitations/${invite.id}/revoke`,
                                        method: "POST",
                                        body: {
                                          expectedRevision: Number(
                                            invite.revision,
                                          ),
                                        },
                                      })
                                    }
                                  >
                                    Cancel
                                  </Button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    </Card.Body>
                  </Card>
                </Tab.Pane>
                <Tab.Pane eventKey="audit">
                  <h2 className="h5 mb-3">Recent changes</h2>
                  <Card className="custom-card">
                    <Card.Body>
                      <Table responsive>
                        <thead>
                          <tr>
                            <th>When</th>
                            <th>Change</th>
                            <th>Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {overview.audit.map((event) => (
                            <tr key={event.id}>
                              <td>
                                {new Date(event.created_at).toLocaleString()}
                              </td>
                              <td>{event.action.replaceAll(".", " ")}</td>
                              <td>{event.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    </Card.Body>
                  </Card>
                </Tab.Pane>
              </Tab.Content>
            </Tab.Container>
          )}
        </ChangeReview>
      )}
    </div>
  );
}

export function ManageTeamPage() {
  const { checking, user } = useRequireAuth({ redirectIfNoBrand: false });
  const context = user?.access?.selectedContext ?? null;
  const organizations = user?.access?.managementOrganizations ?? [];
  const [selectedOrganization, setSelectedOrganization] = useState("");
  const selected =
    organizations.find((value) => value.id === selectedOrganization) ??
    organizations[0];
  const allowed =
    user?.access?.canManageTeam === true && organizations.length > 0;
  const organizationId = allowed && selected ? selected.id : null;
  const actorRole = selected?.role === "owner" ? "owner" : "admin";
  const [team, setTeam] = useState<Team | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!organizationId) return;
      setLoading(true);
      setError("");
      try {
        const next = await managementRequest<Team>(
          `/organizations/${organizationId}/team`,
          "GET",
          undefined,
          signal,
        );
        if (!signal?.aborted) setTeam(next);
      } catch (failure) {
        if (signal?.aborted) return;
        setTeam(null);
        const message =
          failure instanceof Error
            ? failure.message
            : "Unable to load your team.";
        setError(message);
        throw new Error(message);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [organizationId],
  );
  useEffect(() => {
    setTeam(null);
    const controller = new AbortController();
    void load(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [load]);
  if (checking)
    return (
      <div className="p-4">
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
  return (
    <div className="container-fluid py-4">
      <div className="d-flex justify-content-between mb-3">
        <div>
          <h1 className="h3">Manage team</h1>
          <p className="text-muted">
            Invite people and manage access for this franchisee.
          </p>
        </div>
        <Button
          variant="outline-primary"
          disabled={loading}
          onClick={() => void load().catch(() => {})}
        >
          Refresh
        </Button>
      </div>
      {organizations.length > 1 ? (
        <Form.Group className="mb-3" controlId="team-franchisee-selector">
          <Form.Label>Franchisee</Form.Label>
          <Form.Select
            value={organizationId ?? ""}
            onChange={(event) => setSelectedOrganization(event.target.value)}
          >
            {organizations.map((organization) => (
              <option key={organization.id} value={organization.id}>
                {organization.label}
              </option>
            ))}
          </Form.Select>
        </Form.Group>
      ) : (
        <p className="fw-semibold">{selected?.label}</p>
      )}
      {error && <Alert variant="danger">{error}</Alert>}
      {loading && <Spinner size="sm" />}
      {team && team.organization.id === organizationId && (
        <ChangeReview key={organizationId} context={context} reload={load}>
          {(review) => (
            <TeamEditor
              key={`${team.organization.id}:${team.organization.revision}:${team.modules.map((module) => `${module.brand_key}-${module.module_id}-${module.enabled}-${module.revision}`).join(",")}:${team.members.map((member) => `${member.id}-${member.revision}`).join(",")}`}
              team={team}
              actorRole={actorRole}
              review={review}
            />
          )}
        </ChangeReview>
      )}
    </div>
  );
}
