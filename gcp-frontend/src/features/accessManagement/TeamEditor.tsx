import React, { useEffect, useId, useState } from "react";
import { Modal, Offcanvas } from "react-bootstrap";
import { type ReviewChange } from "./Controls";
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
import {
  assignableTeamRoles,
  canEditTeamMember,
  invitationScopeText,
  memberDraft,
  TEAM_ROLE_DESCRIPTIONS,
  teamScopeIsValid,
  teamScopeText,
} from "./teamViewModel";
import styles from "./TeamEditor.module.css";

const emptyDraft = (): MembershipDraft => ({
  role: "viewer",
  status: "active",
  storeMode: "selected",
  moduleMode: "selected",
  selectedStoreIds: [],
  selectedModuleIds: [],
});

function Avatar({
  email,
  pending = false,
}: {
  email: string;
  pending?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={`${styles.avatar} ${pending ? styles.pendingAvatar : ""}`}
    >
      {pending ? "↗" : email.slice(0, 2).toUpperCase()}
    </span>
  );
}

function ScopeEditor({
  draft,
  onChange,
  team,
  actorRole,
}: {
  draft: MembershipDraft;
  onChange: (draft: MembershipDraft) => void;
  team: Team;
  actorRole: "platform" | Role;
}) {
  const roles = assignableTeamRoles(actorRole);
  const modules = [
    ...new Set(
      team.modules
        .filter((module) => module.enabled)
        .map((module) => module.module_id),
    ),
  ];
  const toggleStore = (id: number) =>
    onChange({
      ...draft,
      selectedStoreIds: draft.selectedStoreIds.includes(id)
        ? draft.selectedStoreIds.filter((value) => value !== id)
        : [...draft.selectedStoreIds, id],
    });
  const toggleReport = (id: string) =>
    onChange({
      ...draft,
      selectedModuleIds: draft.selectedModuleIds.includes(id)
        ? draft.selectedModuleIds.filter((value) => value !== id)
        : [...draft.selectedModuleIds, id],
    });
  return (
    <div className={styles.fields}>
      <fieldset className={styles.fieldset}>
        <legend>Role</legend>
        <div className={styles.roleChoices}>
          {roles.map((role) => (
            <button
              type="button"
              key={role}
              aria-pressed={draft.role === role}
              className={`${styles.roleChoice} ${draft.role === role ? styles.selected : ""}`}
              onClick={() => onChange({ ...draft, role })}
            >
              <strong>{roleName(role)}</strong>
              <span>{TEAM_ROLE_DESCRIPTIONS[role]}</span>
            </button>
          ))}
        </div>
      </fieldset>
      {draft.role === "viewer" ? (
        <>
          <fieldset className={styles.fieldset}>
            <legend>Stores</legend>
            <label className={styles.toggle}>
              <span>All stores, including new ones</span>
              <input
                type="checkbox"
                role="switch"
                checked={draft.storeMode === "all_eligible"}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    storeMode: event.target.checked
                      ? "all_eligible"
                      : "selected",
                  })
                }
              />
            </label>
            {draft.storeMode === "selected" && (
              <div className={styles.chips}>
                {team.stores.map((store) => (
                  <button
                    type="button"
                    key={store.id}
                    className={`${styles.chip} ${draft.selectedStoreIds.includes(Number(store.id)) ? styles.selected : ""}`}
                    aria-pressed={draft.selectedStoreIds.includes(
                      Number(store.id),
                    )}
                    onClick={() => toggleStore(Number(store.id))}
                  >
                    {store.display_name}
                    <span>
                      {store.store_key}
                      {!store.is_active ? " · historical" : ""}
                    </span>
                  </button>
                ))}
                {!team.stores.length && (
                  <p className={styles.muted}>No confirmed stores available.</p>
                )}
              </div>
            )}
          </fieldset>
          <fieldset className={styles.fieldset}>
            <legend>Reports</legend>
            <label className={styles.toggle}>
              <span>All approved reports, including new ones</span>
              <input
                type="checkbox"
                role="switch"
                checked={draft.moduleMode === "all_approved"}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    moduleMode: event.target.checked
                      ? "all_approved"
                      : "selected",
                  })
                }
              />
            </label>
            {draft.moduleMode === "selected" && (
              <div className={styles.chips}>
                {modules.map((id) => (
                  <button
                    type="button"
                    key={id}
                    className={`${styles.chip} ${draft.selectedModuleIds.includes(id) ? styles.selected : ""}`}
                    aria-pressed={draft.selectedModuleIds.includes(id)}
                    onClick={() => toggleReport(id)}
                  >
                    {moduleName(id)}
                  </button>
                ))}
                {!modules.length && (
                  <p className={styles.muted}>
                    No reports enabled for this brand yet.
                  </p>
                )}
              </div>
            )}
          </fieldset>
        </>
      ) : (
        <p className={styles.scopeNote}>
          All this franchisee’s stores and approved reports, including future
          additions.
        </p>
      )}
      <p className={styles.scopeNote}>
        Reports and downloads only. Historical access follows the store’s
        ownership dates.
      </p>
    </div>
  );
}

function ReasonField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <label className={styles.reason} htmlFor={id}>
      <span>Reason for this change</span>
      <input
        id={id}
        className={styles.input}
        required
        maxLength={1000}
        placeholder="Saved to change history"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function MemberAccessEditor({
  member,
  team,
  actorRole,
  review,
  basePath,
  onCancel,
  actorUserId,
  initialRole,
}: {
  member: Membership;
  team: Team;
  actorRole: "platform" | Role;
  review: ReviewChange;
  basePath?: string;
  onCancel?: () => void;
  actorUserId?: string | number;
  initialRole?: Role;
}) {
  const [draft, setDraft] = useState<MembershipDraft>(() => ({
    ...memberDraft(member, team),
    ...(initialRole && assignableTeamRoles(actorRole).includes(initialRole)
      ? { role: initialRole }
      : {}),
  }));
  const [reason, setReason] = useState("");
  const canEdit =
    canEditTeamMember(actorRole, member, actorUserId) && member.account_active;
  const base = basePath ?? `/organizations/${team.organization.id}`;
  if (!canEdit)
    return (
      <p className={styles.muted}>You can’t change this person’s access.</p>
    );
  return (
    <form
      className={styles.editor}
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason.trim()) return;
        review({
          title: "Save member access",
          summary: [
            member.email,
            ...scopeSummary(draft, team.stores),
            `Status: ${draft.status}`,
          ],
          path: `${base}/members/${member.id}`,
          method: "PUT",
          body: {
            ...membershipBody(draft),
            expectedRevision: Number(member.revision),
            reason: reason.trim(),
          },
          onSaved: onCancel,
        });
      }}
    >
      <div className={styles.editorBody}>
        <div className={styles.summary}>
          <strong>{member.email}</strong> · {team.organization.name}
          <span>
            {scopeSummary(draft, team.stores).slice(1, 3).join(". ")}.
          </span>
        </div>
        <ScopeEditor
          draft={draft}
          onChange={setDraft}
          team={team}
          actorRole={actorRole}
        />
        <details className={styles.statusDetails}>
          <summary>
            Access status ·{" "}
            {draft.status === "revoked"
              ? "Removed"
              : draft.status === "suspended"
                ? "Suspended"
                : "Active"}
          </summary>
          <label className={styles.reason}>
            <span>Membership status</span>
            <select
              className={styles.input}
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
            </select>
          </label>
          <p className={styles.scopeNote}>
            Changes apply to this franchisee membership. Other access stays as
            assigned.
          </p>
        </details>
      </div>
      <div className={styles.editorFooter}>
        <ReasonField value={reason} onChange={setReason} />
        <div className={styles.actions}>
          <button
            type="submit"
            className={styles.primaryButton}
            disabled={!reason.trim()}
          >
            Save changes
          </button>
          {onCancel && (
            <button
              type="button"
              className={styles.ghostButton}
              onClick={onCancel}
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

export function TeamInvitationEditor({
  team,
  actorRole,
  review,
  basePath,
  onCancel,
  onSaved,
  users = [],
}: {
  team: Team;
  actorRole: "platform" | Role;
  review: ReviewChange;
  basePath?: string;
  onCancel?: () => void;
  onSaved?: () => void;
  users?: User[];
}) {
  const [addMethod, setAddMethod] = useState<"existing" | "invite">("invite");
  const [inviteDraft, setInviteDraft] = useState<MembershipDraft>(emptyDraft);
  const [inviteEmail, setInviteEmail] = useState("");
  const [existingUser, setExistingUser] = useState("");
  const [reason, setReason] = useState("");
  const base = basePath ?? `/organizations/${team.organization.id}`;
  if (!assignableTeamRoles(actorRole).length)
    return (
      <p className={styles.muted}>You can’t invite people to this team.</p>
    );
  return (
    <form
      className={styles.editor}
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason.trim() || !teamScopeIsValid(inviteDraft)) return;
        const p = membershipBody(inviteDraft);
        if (addMethod === "invite") {
          review({
            title: "Create invitation",
            summary: [
              inviteEmail,
              team.organization.name,
              ...scopeSummary(inviteDraft, team.stores),
              "The recipient must verify this email before joining.",
            ],
            path: `${base}/invitations`,
            method: "POST",
            body: {
              email: inviteEmail.trim(),
              role: p.role,
              storeMode: p.storeMode,
              moduleMode: p.moduleMode,
              selectedStoreIds: p.selectedStoreIds,
              selectedModuleIds: p.selectedModuleIds,
              expectedRevision: Number(team.organization.revision),
              reason: reason.trim(),
            },
            onSaved: onSaved ?? onCancel,
          });
        } else {
          review({
            title: "Add team member",
            summary: [
              users.find((user) => String(user.id) === existingUser)?.email ??
                "Selected person",
              team.organization.name,
              ...scopeSummary(inviteDraft, team.stores),
            ],
            path: `${base}/members`,
            method: "POST",
            body: {
              ...p,
              userId: Number(existingUser),
              expectedRevision: Number(team.organization.revision),
              reason: reason.trim(),
            },
            onSaved: onSaved ?? onCancel,
          });
        }
      }}
    >
      <div className={styles.invitationBody}>
        {actorRole === "platform" && users.length > 0 && (
          <div className={styles.methodToggle}>
            <button
              type="button"
              aria-pressed={addMethod === "invite"}
              className={addMethod === "invite" ? styles.methodActive : ""}
              onClick={() => setAddMethod("invite")}
            >
              Invite by email
            </button>
            <button
              type="button"
              aria-pressed={addMethod === "existing"}
              className={addMethod === "existing" ? styles.methodActive : ""}
              onClick={() => setAddMethod("existing")}
            >
              Existing account
            </button>
          </div>
        )}
        {addMethod === "existing" ? (
          <label className={styles.reason}>
            <span>Person</span>
            <select
              className={styles.input}
              required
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
                      (member) => String(member.user_id) === String(user.id),
                    ),
                )
                .map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.email}
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <label className={styles.reason}>
            <span>Email</span>
            <input
              className={styles.input}
              type="email"
              required
              autoComplete="email"
              placeholder="name@company.com"
              maxLength={254}
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
            />
          </label>
        )}
        <p className={styles.inviteFranchisee}>{team.organization.name}</p>
        <ScopeEditor
          draft={inviteDraft}
          onChange={setInviteDraft}
          team={team}
          actorRole={actorRole}
        />
        <div className={styles.summary}>
          {scopeSummary(inviteDraft, team.stores).slice(0, 3).join(" · ")}
        </div>
      </div>
      <div className={styles.editorFooter}>
        <ReasonField value={reason} onChange={setReason} />
        <div className={styles.actions}>
          <button
            type="submit"
            className={styles.primaryButton}
            disabled={
              !reason.trim() ||
              !teamScopeIsValid(inviteDraft) ||
              (addMethod === "existing" ? !existingUser : !inviteEmail.trim())
            }
          >
            {addMethod === "invite" ? "Create invite link" : "Add person"}
          </button>
          {onCancel && (
            <button
              type="button"
              className={styles.ghostButton}
              onClick={onCancel}
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

export function TeamEditor({
  team,
  actorRole,
  review,
  users = [],
  basePath,
  actorUserId,
  selectedMemberId,
  onSelectedMemberChange,
  hideHeading = false,
  heading,
  franchiseeControl,
}: {
  team: Team;
  actorRole: "platform" | Role;
  review: ReviewChange;
  users?: User[];
  basePath?: string;
  actorUserId?: string | number;
  selectedMemberId?: string | null;
  onSelectedMemberChange?: (id: string | null) => void;
  hideHeading?: boolean;
  heading?: string;
  franchiseeControl?: React.ReactNode;
}) {
  const [editing, setEditing] = useState<Membership | null>(null);
  const [initialRole, setInitialRole] = useState<Role | undefined>();
  const [adding, setAdding] = useState(false);
  const roles = assignableTeamRoles(actorRole);
  const base = basePath ?? `/organizations/${team.organization.id}`;
  const pendingInvitations = team.invitations.filter(
    (invite) => invite.status === "pending",
  );
  const previousInvitations = team.invitations.filter(
    (invite) => invite.status !== "pending",
  );
  const closeEditor = () => {
    setEditing(null);
    setInitialRole(undefined);
    onSelectedMemberChange?.(null);
  };
  const openMember = (member: Membership, role?: Role) => {
    if (
      !member.account_active ||
      !canEditTeamMember(actorRole, member, actorUserId)
    )
      return;
    setAdding(false);
    setInitialRole(role);
    setEditing(member);
    onSelectedMemberChange?.(member.id);
  };
  useEffect(() => {
    if (selectedMemberId === null) {
      setEditing(null);
      return;
    }
    if (!selectedMemberId) return;
    const member = team.members.find(
      (candidate) => candidate.id === selectedMemberId,
    );
    if (
      member?.account_active &&
      canEditTeamMember(actorRole, member, actorUserId)
    )
      setEditing(member);
  }, [selectedMemberId, team, actorRole, actorUserId]);
  const openInvite = () => {
    closeEditor();
    setAdding(true);
  };
  const removeMember = (member: Membership) =>
    review({
      title: "Remove franchisee access",
      summary: [
        member.email,
        `Remove membership in ${team.organization.name}. Other franchisee memberships stay active.`,
      ],
      path: `${base}/members/${member.id}`,
      method: "DELETE",
      body: { expectedRevision: Number(member.revision) },
    });
  return (
    <section className={styles.team}>
      <div className={styles.heading}>
        <div>
          {franchiseeControl}
          {!hideHeading && (
            <h1>
              {heading ??
                (actorRole === "platform"
                  ? team.organization.name
                  : "Your team")}
            </h1>
          )}
          <p>
            {
              team.members.filter((member) => member.status !== "revoked")
                .length
            }{" "}
            people · {team.stores.length} stores
            {pendingInvitations.length > 0
              ? ` · ${pendingInvitations.length} pending ${pendingInvitations.length === 1 ? "invitation" : "invitations"}`
              : ""}
          </p>
        </div>
        {roles.length > 0 && (
          <button
            type="button"
            className={styles.primaryButton}
            onClick={openInvite}
          >
            <span aria-hidden="true">＋</span> Invite
          </button>
        )}
      </div>
      {!team.organization.is_active && (
        <div role="status" className={styles.notice}>
          Access through this franchisee is suspended. Existing settings are
          kept.
        </div>
      )}
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th>Can see</th>
              <th>
                <span className={styles.srOnly}>Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {team.members.map((member) => {
              const isSelf = String(member.user_id) === String(actorUserId);
              const canManage = canEditTeamMember(
                actorRole,
                member,
                actorUserId,
              );
              const [stores, reports] = teamScopeText(member, team);
              return (
                <tr
                  key={member.id}
                  className={
                    !member.account_active || member.status !== "active"
                      ? styles.inactiveRow
                      : undefined
                  }
                >
                  <td>
                    <div className={styles.person}>
                      <Avatar email={member.email} />
                      <div>
                        <strong>
                          {member.email}
                          {isSelf && <span className={styles.you}> (you)</span>}
                        </strong>
                        <small>
                          {!member.account_active
                            ? "Account disabled"
                            : member.status === "revoked"
                              ? "Removed from team"
                              : member.status === "suspended"
                                ? "Access suspended"
                                : "Active"}
                        </small>
                      </div>
                    </div>
                  </td>
                  <td>
                    {canManage && member.account_active && roles.length > 1 ? (
                      <select
                        className={styles.roleSelect}
                        aria-label={`Role for ${member.email}`}
                        value={member.role}
                        onChange={(event) =>
                          openMember(member, event.target.value as Role)
                        }
                      >
                        {roles.map((role) => (
                          <option key={role} value={role}>
                            {roleName(role)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className={styles.pill}>
                        {roleName(member.role)}
                      </span>
                    )}
                  </td>
                  <td>
                    {canManage && member.account_active ? (
                      <button
                        type="button"
                        className={styles.scopeButton}
                        onClick={() => openMember(member)}
                        aria-label={`Edit access for ${member.email}`}
                      >
                        <span>{stores}</span>
                        <small>{reports}</small>
                      </button>
                    ) : (
                      <div className={styles.scopeText}>
                        <span>{stores}</span>
                        <small>{reports}</small>
                      </div>
                    )}
                  </td>
                  <td className={styles.rowActions}>
                    {canManage && member.status !== "revoked" && (
                      <button
                        type="button"
                        className={styles.removeButton}
                        onClick={() => removeMember(member)}
                      >
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {pendingInvitations.map((invite) => (
              <tr key={`invitation-${invite.id}`}>
                <td>
                  <div className={styles.person}>
                    <Avatar email={invite.email} pending />
                    <div>
                      <strong>{invite.email}</strong>
                      <small className={styles.invited}>
                        Invited · expires{" "}
                        {new Date(invite.expires_at).toLocaleDateString()}
                      </small>
                    </div>
                  </div>
                </td>
                <td>
                  <span className={styles.pill}>
                    {invite.target_role
                      ? roleName(invite.target_role)
                      : "Member"}
                  </span>
                </td>
                <td className={styles.scopeText}>
                  <span>{invitationScopeText(invite, team)[0]}</span>
                  <small>{invitationScopeText(invite, team)[1]}</small>
                </td>
                <td className={styles.rowActions}>
                  {invite.target_role &&
                    canManageMember(actorRole, invite.target_role) && (
                      <button
                        type="button"
                        className={styles.removeButton}
                        onClick={() =>
                          review({
                            title: "Cancel invitation",
                            summary: [
                              invite.email,
                              "This invitation link will stop working.",
                            ],
                            path: `/invitations/${invite.id}/revoke`,
                            method: "POST",
                            body: { expectedRevision: Number(invite.revision) },
                          })
                        }
                      >
                        Cancel invite
                      </button>
                    )}
                </td>
              </tr>
            ))}
            {!team.members.length && !pendingInvitations.length && (
              <tr>
                <td colSpan={4} className={styles.empty}>
                  No one on this team yet. Invite a person to get started.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className={styles.roleGuide}>
        {(["owner", "admin", "viewer"] as Role[]).map((role) => (
          <div key={role}>
            <strong>{roleName(role)}</strong>
            <p>{TEAM_ROLE_DESCRIPTIONS[role]}</p>
          </div>
        ))}
      </div>
      {previousInvitations.length > 0 && (
        <details className={styles.history}>
          <summary>Past invitations · {previousInvitations.length}</summary>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Expires</th>
                </tr>
              </thead>
              <tbody>
                {previousInvitations.map((invite) => (
                  <tr key={invite.id}>
                    <td>{invite.email}</td>
                    <td>
                      {invite.target_role
                        ? roleName(invite.target_role)
                        : "Staff"}
                    </td>
                    <td>{invite.status}</td>
                    <td>{new Date(invite.expires_at).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      <Offcanvas
        show={Boolean(editing)}
        placement="end"
        onHide={closeEditor}
        className={styles.drawer}
        aria-labelledby="team-member-title"
      >
        <Offcanvas.Header closeButton>
          <div className={styles.person}>
            {editing && <Avatar email={editing.email} />}
            <div>
              <Offcanvas.Title as="h2" id="team-member-title">
                Edit access
              </Offcanvas.Title>
              <small>{editing?.email}</small>
            </div>
          </div>
        </Offcanvas.Header>
        <Offcanvas.Body className={styles.drawerBody}>
          {editing && (
            <MemberAccessEditor
              key={`${editing.id}:${editing.revision}:${initialRole ?? ""}`}
              member={editing}
              team={team}
              actorRole={actorRole}
              actorUserId={actorUserId}
              initialRole={initialRole}
              review={review}
              basePath={basePath}
              onCancel={closeEditor}
            />
          )}
        </Offcanvas.Body>
      </Offcanvas>
      <Modal
        show={adding}
        onHide={() => setAdding(false)}
        centered
        contentClassName={styles.inviteModal}
        aria-labelledby="team-invite-title"
      >
        <Modal.Header closeButton>
          <div>
            <Modal.Title as="h2" id="team-invite-title">
              Invite someone
            </Modal.Title>
            <p>You’ll get a link to share. It expires in seven days.</p>
          </div>
        </Modal.Header>
        {adding && (
          <TeamInvitationEditor
            team={team}
            actorRole={actorRole}
            review={review}
            basePath={basePath}
            users={users}
            onCancel={() => setAdding(false)}
          />
        )}
      </Modal>
    </section>
  );
}
