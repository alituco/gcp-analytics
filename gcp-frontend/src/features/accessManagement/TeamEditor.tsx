import React, { useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Form,
  Row,
  Table,
} from "react-bootstrap";
import { ScopeFields, type ReviewChange } from "./Controls";
import {
  canManageMember,
  membershipBody,
  moduleName,
  roleName,
  scopeSummary,
  type Membership,
  type MembershipDraft,
  type Role,
  type Team,
  type User,
} from "./model";

const emptyDraft = (): MembershipDraft => ({
  role: "viewer",
  status: "active",
  storeMode: "selected",
  moduleMode: "selected",
  selectedStoreIds: [],
  selectedModuleIds: [],
});
export function TeamEditor({
  team,
  actorRole,
  review,
  users = [],
  basePath,
}: {
  team: Team;
  actorRole: "platform" | Role;
  review: ReviewChange;
  users?: User[];
  basePath?: string;
}) {
  const [editing, setEditing] = useState<Membership | null>(null);
  const [draft, setDraft] = useState<MembershipDraft>(emptyDraft);
  const [inviteDraft, setInviteDraft] = useState<MembershipDraft>(emptyDraft);
  const [inviteEmail, setInviteEmail] = useState("");
  const [existingUser, setExistingUser] = useState("");
  const roles: Role[] =
    actorRole === "platform"
      ? ["owner", "admin", "viewer"]
      : actorRole === "owner"
        ? ["admin", "viewer"]
        : ["viewer"];
  const modules = [
    ...new Set(
      team.modules
        .filter((module) => module.enabled)
        .map((module) => module.module_id),
    ),
  ];
  const base = basePath ?? `/organizations/${team.organization.id}`;
  const edit = (member: Membership) => {
    setEditing(member);
    setDraft({
      role: member.role,
      status: member.status,
      storeMode: member.store_mode,
      moduleMode: member.module_mode,
      selectedStoreIds: member.selected_store_ids
        .map(Number)
        .filter((id) => team.stores.some((store) => Number(store.id) === id)),
      selectedModuleIds: member.selected_module_ids.filter((id) =>
        modules.includes(id),
      ),
    });
  };
  const requestInvite = () => {
    const p = membershipBody(inviteDraft);
    review({
      title: "Review invitation",
      summary: [
        inviteEmail,
        team.organization.name,
        ...scopeSummary(inviteDraft, team.stores),
        "The recipient must verify this email before joining.",
      ],
      path: `${base}/invitations`,
      method: "POST",
      body: {
        email: inviteEmail,
        role: p.role,
        storeMode: p.storeMode,
        moduleMode: p.moduleMode,
        selectedStoreIds: p.selectedStoreIds,
        selectedModuleIds: p.selectedModuleIds,
        expectedRevision: Number(team.organization.revision),
      },
    });
  };
  return (
    <>
      <Card className="custom-card">
        <Card.Header>
          <Card.Title>{team.organization.name} · Team</Card.Title>
        </Card.Header>
        <Card.Body>
          <p className="text-muted">
            Approved reporting:{" "}
            {modules.length
              ? modules.map(moduleName).join(", ")
              : "No modules approved yet"}
            .
          </p>
          <Table responsive hover>
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th>Membership</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {team.members.map((member) => (
                <tr key={member.id}>
                  <td>
                    {member.email}
                    {!member.account_active && (
                      <Badge bg="secondary" className="ms-2">
                        Account disabled
                      </Badge>
                    )}
                  </td>
                  <td>{roleName(member.role)}</td>
                  <td>{member.status}</td>
                  <td>
                    {canManageMember(actorRole, member.role) && (
                      <>
                        <Button
                          variant="outline-primary"
                          size="sm"
                          className="me-2"
                          disabled={!member.account_active}
                          onClick={() => edit(member)}
                        >
                          Edit access
                        </Button>
                        <Button
                          variant="outline-danger"
                          size="sm"
                          disabled={member.status === "revoked"}
                          onClick={() =>
                            review({
                              title: "Remove franchisee access",
                              summary: [
                                member.email,
                                `Remove membership in ${team.organization.name}. Other franchisee memberships stay active.`,
                              ],
                              path: `${base}/members/${member.id}`,
                              method: "DELETE",
                              body: {
                                expectedRevision: Number(member.revision),
                              },
                            })
                          }
                        >
                          Remove
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          {!team.members.length && (
            <p className="text-muted">No team members yet.</p>
          )}
        </Card.Body>
      </Card>
      <Row>
        <Col xl={6}>
          {editing && (
            <Card className="custom-card">
              <Card.Header>
                <Card.Title>Edit {editing.email}</Card.Title>
              </Card.Header>
              <Card.Body>
                <ScopeFields
                  draft={draft}
                  onChange={setDraft}
                  roles={roles}
                  stores={team.stores}
                  modules={modules}
                />
                <Form.Label>Membership status</Form.Label>
                <Form.Select
                  className="mb-3"
                  value={draft.status}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      status: event.target.value as MembershipDraft["status"],
                    })
                  }
                >
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                  <option value="revoked">Removed</option>
                </Form.Select>
                <Button
                  onClick={() =>
                    review({
                      title: "Review member access",
                      summary: [
                        editing.email,
                        ...scopeSummary(draft, team.stores),
                        `Membership: ${draft.status}`,
                      ],
                      path: `${base}/members/${editing.id}`,
                      method: "PUT",
                      body: {
                        ...membershipBody(draft),
                        expectedRevision: Number(editing.revision),
                      },
                    })
                  }
                >
                  Review changes
                </Button>
                <Button variant="link" onClick={() => setEditing(null)}>
                  Cancel editing
                </Button>
              </Card.Body>
            </Card>
          )}
          {actorRole === "platform" && (
            <Card className="custom-card">
              <Card.Header>
                <Card.Title>Add an existing account</Card.Title>
              </Card.Header>
              <Card.Body>
                <Form.Label htmlFor="team-add-person">Person</Form.Label>
                <Form.Select
                  id="team-add-person"
                  className="mb-3"
                  value={existingUser}
                  onChange={(event) => setExistingUser(event.target.value)}
                >
                  <option value="">Choose a person</option>
                  {users
                    .filter(
                      (user) =>
                        user.is_active &&
                        user.authorization_version === 2 &&
                        !team.members.some(
                          (member) =>
                            String(member.user_id) === String(user.id),
                        ),
                    )
                    .map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.email}
                      </option>
                    ))}
                </Form.Select>
                <ScopeFields
                  draft={inviteDraft}
                  onChange={setInviteDraft}
                  roles={roles}
                  stores={team.stores}
                  modules={modules}
                />
                <Button
                  disabled={!existingUser}
                  onClick={() =>
                    review({
                      title: "Review new membership",
                      summary: [
                        users.find((user) => String(user.id) === existingUser)
                          ?.email ?? "Selected person",
                        ...scopeSummary(inviteDraft, team.stores),
                      ],
                      path: `${base}/members`,
                      method: "POST",
                      body: {
                        ...membershipBody(inviteDraft),
                        userId: Number(existingUser),
                        expectedRevision: Number(team.organization.revision),
                      },
                    })
                  }
                >
                  Review membership
                </Button>
              </Card.Body>
            </Card>
          )}
        </Col>
        <Col xl={6}>
          <Card className="custom-card">
            <Card.Header>
              <Card.Title>Invite a person</Card.Title>
            </Card.Header>
            <Card.Body>
              <Form
                onSubmit={(event) => {
                  event.preventDefault();
                  requestInvite();
                }}
              >
                <Form.Label htmlFor="team-invite-email">Email</Form.Label>
                <Form.Control
                  id="team-invite-email"
                  className="mb-3"
                  type="email"
                  required
                  maxLength={254}
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                />
                <ScopeFields
                  draft={inviteDraft}
                  onChange={setInviteDraft}
                  roles={roles}
                  stores={team.stores}
                  modules={modules}
                />
                <Button type="submit" disabled={!inviteEmail.trim()}>
                  Review invitation
                </Button>
              </Form>
              <p className="text-muted small mt-3">
                Invitations expire after seven days. You can copy a link after
                creating one.
              </p>
            </Card.Body>
          </Card>
        </Col>
      </Row>
      <Card className="custom-card">
        <Card.Header>
          <Card.Title>Invitations</Card.Title>
        </Card.Header>
        <Card.Body>
          <Table responsive>
            <thead>
              <tr>
                <th>Email</th>
                <th>Role</th>
                <th>Status</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {team.invitations.map((invite) => (
                <tr key={invite.id}>
                  <td>{invite.email}</td>
                  <td>
                    {invite.target_role
                      ? roleName(invite.target_role)
                      : "Staff"}
                  </td>
                  <td>{invite.status}</td>
                  <td>{new Date(invite.expires_at).toLocaleDateString()}</td>
                  <td>
                    {invite.status === "pending" &&
                      invite.target_role &&
                      canManageMember(actorRole, invite.target_role) && (
                        <Button
                          variant="outline-danger"
                          size="sm"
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
                                expectedRevision: Number(invite.revision),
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
          {!team.invitations.length && (
            <Alert variant="light">No invitations yet.</Alert>
          )}
        </Card.Body>
      </Card>
    </>
  );
}
