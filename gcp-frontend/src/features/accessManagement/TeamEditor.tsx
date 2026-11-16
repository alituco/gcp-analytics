import React, { useState } from "react";
import { Alert, Badge, Button, Card, Form, Table } from "react-bootstrap";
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
  const [adding, setAdding] = useState(false);
  const [addMethod, setAddMethod] = useState<"existing" | "invite">(
    actorRole === "platform" ? "existing" : "invite",
  );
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
    setAdding(false);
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
        <Card.Header className="d-flex justify-content-between align-items-center gap-3">
          <Card.Title>{team.organization.name} · Team</Card.Title>
          <Button
            size="sm"
            onClick={() => {
              setEditing(null);
              setAdding(true);
            }}
          >
            Add person
          </Button>
        </Card.Header>
        <Card.Body>
          <p className="text-muted">
            Available reports:{" "}
            {modules.length
              ? modules.map(moduleName).join(", ")
              : "No reports enabled for this brand yet"}
            .
          </p>
          <Table responsive hover>
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th>Status</th>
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
            <details className="mb-3">
              <summary>Access status</summary>
              <Form.Label className="mt-3" htmlFor="member-status">
                Status
              </Form.Label>
              <Form.Select
                id="member-status"
                aria-label="Membership status"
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
            </details>
            <Button
              onClick={() =>
                review({
                  title: "Review member access",
                  summary: [
                    editing.email,
                    ...scopeSummary(draft, team.stores),
                    `Status: ${draft.status}`,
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
              Save changes
            </Button>
            <Button variant="link" onClick={() => setEditing(null)}>
              Cancel editing
            </Button>
          </Card.Body>
        </Card>
      )}
      {adding && (
        <Card className="custom-card">
          <Card.Header>
            <Card.Title>Add a person</Card.Title>
          </Card.Header>
          <Card.Body>
            <Form
              onSubmit={(event) => {
                event.preventDefault();
                if (addMethod === "invite") {
                  requestInvite();
                  return;
                }
                review({
                  title: "Review new membership",
                  summary: [
                    users.find((user) => String(user.id) === existingUser)
                      ?.email ?? "Selected person",
                    team.organization.name,
                    ...scopeSummary(inviteDraft, team.stores),
                  ],
                  path: `${base}/members`,
                  method: "POST",
                  body: {
                    ...membershipBody(inviteDraft),
                    userId: Number(existingUser),
                    expectedRevision: Number(team.organization.revision),
                  },
                });
              }}
            >
              {actorRole === "platform" && (
                <Form.Group className="mb-3" controlId="team-add-method">
                  <Form.Label>Add person by</Form.Label>
                  <Form.Select
                    value={addMethod}
                    onChange={(event) =>
                      setAddMethod(event.target.value as "existing" | "invite")
                    }
                  >
                    <option value="existing">Existing account</option>
                    <option value="invite">Invite by email</option>
                  </Form.Select>
                </Form.Group>
              )}
              {addMethod === "existing" ? (
                <Form.Group className="mb-3" controlId="team-add-person">
                  <Form.Label>Person</Form.Label>
                  <Form.Select
                    value={existingUser}
                    required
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
                </Form.Group>
              ) : (
                <Form.Group className="mb-3" controlId="team-invite-email">
                  <Form.Label>Email</Form.Label>
                  <Form.Control
                    type="email"
                    required
                    maxLength={254}
                    value={inviteEmail}
                    onChange={(event) => setInviteEmail(event.target.value)}
                  />
                </Form.Group>
              )}
              <ScopeFields
                draft={inviteDraft}
                onChange={setInviteDraft}
                roles={roles}
                stores={team.stores}
                modules={modules}
              />
              <Button
                type="submit"
                disabled={
                  addMethod === "existing" ? !existingUser : !inviteEmail.trim()
                }
              >
                {addMethod === "existing" ? "Add person" : "Create invitation"}
              </Button>
              <Button variant="link" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </Form>
            {addMethod === "invite" && (
              <p className="text-muted small mt-3 mb-0">
                You’ll get an invitation link to share. It expires in seven
                days.
              </p>
            )}
          </Card.Body>
        </Card>
      )}
      <Card className="custom-card">
        <Card.Body>
          <details>
            <summary className="fw-semibold">
              Invitations ·{" "}
              {
                team.invitations.filter((invite) => invite.status === "pending")
                  .length
              }{" "}
              pending
            </summary>
            <Table responsive className="mt-3">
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
          </details>
        </Card.Body>
      </Card>
    </>
  );
}
