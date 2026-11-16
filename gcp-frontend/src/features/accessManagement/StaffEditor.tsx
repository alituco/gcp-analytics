import React, { useState } from "react";
import { Alert, Button, Card, Col, Form, Row } from "react-bootstrap";
import { CheckList, type ReviewChange } from "./Controls";
import {
  moduleName,
  type Overview,
  type StaffProfile,
  type User,
} from "./model";

type StaffDraft = {
  profileKind: "corporate_viewer" | "custom_staff";
  brandMode: "all" | "selected";
  brandKeys: string[];
  modules: string[];
  isActive: boolean;
};
const initial = (profile?: StaffProfile): StaffDraft => ({
  profileKind: profile?.profile_kind ?? "corporate_viewer",
  brandMode: profile?.brand_mode ?? "selected",
  brandKeys: profile?.brands ?? [],
  modules: [
    ...new Set(
      profile?.grants
        .filter((grant) => grant.action === "read")
        .map((grant) => grant.moduleId) ?? [],
    ),
  ],
  isActive: profile?.is_active ?? true,
});
const bodyFor = (draft: StaffDraft) => ({
  profileKind: draft.profileKind,
  brandMode: draft.brandMode,
  brandKeys: draft.brandMode === "all" ? [] : draft.brandKeys,
  moduleGrants: draft.modules.flatMap((moduleId) => [
    { moduleId, action: "read" },
    { moduleId, action: "export" },
  ]),
  isActive: draft.isActive,
});
function summary(draft: StaffDraft, overview: Overview): string[] {
  return [
    draft.profileKind === "corporate_viewer"
      ? "Corporate Viewer"
      : "Custom Staff",
    draft.brandMode === "all"
      ? "All current and future brands and stores"
      : `Brands: ${draft.brandKeys.length ? draft.brandKeys.map((key) => overview.brands.find((brand) => brand.brand_key === key)?.display_name ?? key).join(", ") : "none"}`,
    `Reports: ${draft.modules.length ? draft.modules.map(moduleName).join(", ") : "none"}`,
    "Read and download only. Modules must be available for the selected brand.",
  ];
}
function StaffFields({
  draft,
  onChange,
  overview,
}: {
  draft: StaffDraft;
  onChange: (value: StaffDraft) => void;
  overview: Overview;
}) {
  return (
    <>
      <details className="mb-3">
        <summary>Advanced profile settings</summary>
        <Form.Label className="mt-3">Access profile</Form.Label>
        <Form.Select
          aria-label="Access profile"
          className="mb-3"
          value={draft.profileKind}
          onChange={(event) =>
            onChange({
              ...draft,
              profileKind: event.target.value as StaffDraft["profileKind"],
            })
          }
        >
          <option value="corporate_viewer">Corporate Viewer</option>
          <option value="custom_staff">Custom Staff</option>
        </Form.Select>
      </details>
      <Form.Label>Brands</Form.Label>
      <Form.Select
        aria-label="Brand scope"
        className="mb-3"
        value={draft.brandMode}
        onChange={(event) =>
          onChange({
            ...draft,
            brandMode: event.target.value as StaffDraft["brandMode"],
          })
        }
      >
        <option value="selected">Choose brands</option>
        <option value="all">All current and future brands</option>
      </Form.Select>
      {draft.brandMode === "selected" && (
        <CheckList
          label="Brands"
          values={draft.brandKeys}
          options={overview.brands.map((brand) => ({
            value: brand.brand_key,
            label: brand.display_name,
          }))}
          onChange={(brandKeys) => onChange({ ...draft, brandKeys })}
        />
      )}
      <CheckList
        label="Reports"
        values={draft.modules}
        options={Object.entries(overview.modules)
          .filter(([, module]) => module.corporateEligible)
          .map(([id, module]) => ({
            value: id,
            label: `${moduleName(id)}${Object.values(module.readiness).some((state) => state === "ready") ? "" : " (not available yet)"}`,
          }))}
        onChange={(modules) => onChange({ ...draft, modules })}
      />
    </>
  );
}
export function UserAccessEditor({
  user,
  profile,
  overview,
  review,
}: {
  user: User;
  profile?: StaffProfile;
  overview: Overview;
  review: ReviewChange;
}) {
  const [draft, setDraft] = useState(() => initial(profile));
  const [dbac, setDbac] = useState(user.dbac_access ?? "none");
  return (
    <Row>
      <Col xl={6}>
        <Card className="custom-card">
          <Card.Header>
            <Card.Title>{user.email}</Card.Title>
          </Card.Header>
          <Card.Body>
            {user.authorization_version !== 2 && (
              <Alert variant="warning">
                This account needs its reviewed access setup before staff or
                team permissions can be assigned.
              </Alert>
            )}
            <details className="mb-3">
              <summary>
                Account status · {user.is_active ? "Active" : "Disabled"}
              </summary>
              <p className="small text-muted mt-3">
                Disabling an account blocks sign-in and all its access.
              </p>
              <Button
                variant={user.is_active ? "outline-danger" : "outline-primary"}
                className="mb-3"
                onClick={() =>
                  review({
                    title: user.is_active
                      ? "Disable account"
                      : "Enable account",
                    summary: [
                      user.email,
                      user.is_active
                        ? "Block sign-in and access across every franchisee and staff role."
                        : "Restore this account's currently assigned access.",
                    ],
                    path: `/admin/users/${user.id}`,
                    method: "PATCH",
                    body: {
                      expectedRevision: Number(user.access_revision),
                      isActive: !user.is_active,
                    },
                  })
                }
              >
                {user.is_active ? "Disable account" : "Enable account"}
              </Button>
            </details>
            <details className="mb-3">
              <summary>
                Platform administrator ·{" "}
                {user.platform_admin ? "Enabled" : "Not assigned"}
              </summary>
              <p className="small text-muted mt-3">
                Platform administrators can manage all people, franchisees and
                reporting access.
              </p>
              <Button
                variant="outline-primary"
                disabled={!user.is_active || user.authorization_version !== 2}
                onClick={() =>
                  review({
                    title: user.platform_admin
                      ? "Remove platform administration"
                      : "Assign platform administration",
                    summary: [
                      user.email,
                      user.platform_admin
                        ? "Remove platform-wide people and franchisee management authority."
                        : "Allow platform-wide administration, including owners, staff and franchisees.",
                    ],
                    path: `/admin/users/${user.id}/platform`,
                    method: "PUT",
                    body: {
                      expectedRevision: Number(user.platform_revision ?? 0),
                      isActive: !user.platform_admin,
                    },
                  })
                }
              >
                {user.platform_admin
                  ? "Remove platform administrator"
                  : "Grant platform administrator"}
              </Button>
            </details>
            <details>
              <summary>
                DBAC ·{" "}
                {user.dbac_access === "manage"
                  ? "Manage"
                  : user.dbac_access === "read"
                    ? "View"
                    : "No access"}
              </summary>
              <Form.Label className="mt-3">DBAC access</Form.Label>
              <Form.Select
                aria-label="DBAC access"
                className="mb-3"
                value={dbac}
                onChange={(event) =>
                  setDbac(event.target.value as "none" | "read" | "manage")
                }
              >
                <option value="none">No access</option>
                <option value="read">View</option>
                <option value="manage">Manage</option>
              </Form.Select>
              <p className="small text-muted">
                DBAC access is separate from restaurant reports and franchisee
                roles.
              </p>
              <Button
                disabled={!user.is_active}
                onClick={() =>
                  review({
                    title: "Review DBAC access",
                    summary: [
                      user.email,
                      `DBAC: ${dbac === "none" ? "No access" : dbac === "read" ? "View" : "Manage"}`,
                      "Restaurant permissions stay separate.",
                    ],
                    path: `/admin/users/${user.id}/dbac`,
                    method: "PUT",
                    body: {
                      expectedRevision: Number(user.dbac_revision ?? 0),
                      accessLevel: dbac,
                    },
                  })
                }
              >
                Save DBAC access
              </Button>
            </details>
          </Card.Body>
        </Card>
      </Col>
      <Col xl={6}>
        <Card className="custom-card">
          <Card.Header>
            <Card.Title>Corporate reporting</Card.Title>
          </Card.Header>
          <Card.Body>
            <details>
              <summary>
                {profile?.is_active
                  ? `Edit corporate reports · ${profile.brands.length ? profile.brands.length + " selected brands" : profile.brand_mode === "all" ? "All brands" : "No brands"}`
                  : "Add corporate reporting access"}
              </summary>
              <div className="mt-3">
                <StaffFields
                  draft={draft}
                  onChange={setDraft}
                  overview={overview}
                />
                <Form.Check
                  className="mb-3"
                  id={`staff-active-${user.id}`}
                  type="checkbox"
                  label="Corporate reporting enabled"
                  checked={draft.isActive}
                  onChange={(event) =>
                    setDraft({ ...draft, isActive: event.target.checked })
                  }
                />
                <Button
                  disabled={!user.is_active || user.authorization_version !== 2}
                  onClick={() =>
                    review({
                      title: "Review staff reporting access",
                      summary: [
                        user.email,
                        ...summary(draft, overview),
                        draft.isActive
                          ? "Corporate reporting enabled"
                          : "Corporate reporting disabled",
                      ],
                      path: `/admin/users/${user.id}/staff`,
                      method: "PUT",
                      body: {
                        ...bodyFor(draft),
                        expectedRevision: Number(profile?.revision ?? 0),
                      },
                    })
                  }
                >
                  Save corporate reporting
                </Button>
              </div>
            </details>
          </Card.Body>
        </Card>
      </Col>
    </Row>
  );
}
export function StaffInvitationEditor({
  overview,
  review,
}: {
  overview: Overview;
  review: ReviewChange;
}) {
  const [email, setEmail] = useState("");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<StaffDraft>(() => initial());
  const [dbac, setDbac] = useState("none");
  if (!open)
    return (
      <Button variant="outline-primary" onClick={() => setOpen(true)}>
        Invite staff
      </Button>
    );
  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title>Invite a staff member</Card.Title>
      </Card.Header>
      <Card.Body>
        <Form
          onSubmit={(event) => {
            event.preventDefault();
            const staff = bodyFor(draft);
            review({
              title: "Review staff invitation",
              summary: [
                email,
                ...summary(draft, overview),
                `New DBAC grant: ${dbac === "none" ? "None" : dbac === "read" ? "View" : "Manage"}`,
                "No franchisee membership is created. The recipient must verify this email.",
              ],
              path: "/admin/invitations",
              method: "POST",
              body: {
                email,
                profileKind: staff.profileKind,
                brandMode: staff.brandMode,
                brandKeys: staff.brandKeys,
                moduleGrants: staff.moduleGrants,
                dbacAccess: dbac === "none" ? null : dbac,
                expectedRevision: 0,
              },
            });
          }}
        >
          <Form.Label htmlFor="staff-invite-email">Email</Form.Label>
          <Form.Control
            className="mb-3"
            id="staff-invite-email"
            type="email"
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <StaffFields draft={draft} onChange={setDraft} overview={overview} />
          <details className="mb-3">
            <summary>Optional DBAC access</summary>
            <Form.Label className="mt-3">DBAC access</Form.Label>
            <Form.Select
              aria-label="Optional DBAC access"
              className="mb-3"
              value={dbac}
              onChange={(event) => setDbac(event.target.value)}
            >
              <option value="none">No new DBAC grant</option>
              <option value="read">View</option>
              <option value="manage">Manage</option>
            </Form.Select>
          </details>
          <Button type="submit" disabled={!email.trim()}>
            Create invitation
          </Button>
          <Button variant="link" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </Form>
      </Card.Body>
    </Card>
  );
}
