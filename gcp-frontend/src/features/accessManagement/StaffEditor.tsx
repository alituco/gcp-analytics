import React, { useEffect, useId, useState } from "react";
import { Alert, Button, Card, Form } from "react-bootstrap";
import { CheckList, type ReviewChange } from "./Controls";
import styles from "./AccessManagement.module.css";
import { corporateGrants } from "./presentation";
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
  moduleGrants: StaffProfile["grants"];
  isActive: boolean;
};
const initial = (
  modules: Overview["modules"],
  profile?: StaffProfile,
): StaffDraft => ({
  profileKind: profile?.profile_kind ?? "corporate_viewer",
  brandMode: profile?.brand_mode ?? "selected",
  brandKeys: profile?.brands ?? [],
  moduleGrants: corporateGrants(profile?.grants ?? [], modules),
  isActive: profile?.is_active ?? true,
});
const selectedModules = (draft: StaffDraft, modules: Overview["modules"]) => [
  ...new Set(
    corporateGrants(draft.moduleGrants, modules).map((grant) => grant.moduleId),
  ),
];
const bodyFor = (draft: StaffDraft, modules: Overview["modules"]) => ({
  profileKind: draft.profileKind,
  brandMode: draft.brandMode,
  brandKeys: draft.brandMode === "all" ? [] : draft.brandKeys,
  moduleGrants: corporateGrants(draft.moduleGrants, modules),
  isActive: draft.isActive,
});
function summary(draft: StaffDraft, overview: Overview): string[] {
  const modules = selectedModules(draft, overview.modules);
  return [
    draft.profileKind === "corporate_viewer"
      ? "Corporate Viewer"
      : "Custom Staff",
    draft.brandMode === "all"
      ? "All current and future brands and stores"
      : `Brands: ${draft.brandKeys.length ? draft.brandKeys.map((key) => overview.brands.find((brand) => brand.brand_key === key)?.display_name ?? key).join(", ") : "none"}`,
    `Reports: ${modules.length ? modules.map(moduleName).join(", ") : "none"}`,
    "Access stays limited to the selected reports and brands.",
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
  const modules = selectedModules(draft, overview.modules);
  return (
    <>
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
          label="Choose brands"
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
        values={modules}
        options={Object.entries(overview.modules)
          .filter(([, module]) => module.corporateEligible)
          .map(([id, module]) => ({
            value: id,
            label: `${moduleName(id)}${Object.values(module.readiness).some((state) => state === "ready") ? "" : " (not available yet)"}`,
          }))}
        onChange={(nextModules) =>
          onChange({
            ...draft,
            // Preserve existing read/download grants when other fields change.
            moduleGrants: [
              ...draft.moduleGrants.filter((grant) =>
                nextModules.includes(grant.moduleId),
              ),
              ...nextModules
                .filter((id) => !modules.includes(id))
                .flatMap((moduleId) =>
                  overview.modules[moduleId].actions
                    .filter(
                      (action) => action === "read" || action === "export",
                    )
                    .map((action) => ({ moduleId, action })),
                ),
            ],
          })
        }
      />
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
    </>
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
    <Form.Group className="mt-3" controlId={`${id}-reason`}>
      <Form.Label>Reason for this change</Form.Label>
      <Form.Control
        as="textarea"
        rows={2}
        maxLength={1000}
        required
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Form.Group>
  );
}
export function UserAccessEditor({
  user,
  profile,
  overview,
  review,
  onSaved,
  onCancel,
}: {
  user: User;
  profile?: StaffProfile;
  overview: Overview;
  review: ReviewChange;
  onSaved?: () => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState(() => initial(overview.modules, profile));
  const [dbac, setDbac] = useState(user.dbac_access ?? "none");
  const [reportingReason, setReportingReason] = useState("");
  const [dbacReason, setDbacReason] = useState("");
  useEffect(() => {
    setDraft(initial(overview.modules, profile));
    setReportingReason("");
  }, [user.id, profile, overview.modules]);
  useEffect(() => {
    setDbac(user.dbac_access ?? "none");
    setDbacReason("");
  }, [user.id, user.dbac_access, user.dbac_revision]);
  const staffAvailable = user.is_active && user.authorization_version === 2;
  const profileStatus = !profile
    ? "Not assigned"
    : !profile.is_active
      ? "Disabled"
      : profile.brand_mode === "all"
        ? "All brands"
        : `${profile.brands.length} ${profile.brands.length === 1 ? "brand" : "brands"}`;
  return (
    <div>
      {user.authorization_version !== 2 && (
        <Alert variant="warning">
          This account needs its reviewed access setup before staff or team
          permissions can be assigned.
        </Alert>
      )}
      <section className={styles.section}>
        <details>
          <summary>Corporate reporting · {profileStatus}</summary>
          <Form
            onSubmit={(event) => {
              event.preventDefault();
              if (!staffAvailable || !reportingReason.trim()) return;
              review({
                title: "Save corporate reporting",
                summary: [user.email, ...summary(draft, overview)],
                path: `/admin/users/${user.id}/staff`,
                method: "PUT",
                body: {
                  ...bodyFor(draft, overview.modules),
                  expectedRevision: Number(profile?.revision ?? 0),
                  reason: reportingReason.trim(),
                },
                onSaved: () => {
                  setReportingReason("");
                  onSaved?.();
                },
              });
            }}
          >
            <p>Choose which brands and reports this person can access.</p>
            <StaffFields
              draft={draft}
              onChange={setDraft}
              overview={overview}
            />
            <Form.Check
              className="mb-3"
              id={`staff-active-${user.id}`}
              type="switch"
              label="Corporate reporting enabled"
              checked={draft.isActive}
              onChange={(event) =>
                setDraft({ ...draft, isActive: event.target.checked })
              }
            />
            <ReasonField
              value={reportingReason}
              onChange={setReportingReason}
            />
            <div className={styles.editFooter}>
              {onCancel && (
                <Button variant="light" onClick={onCancel}>
                  Cancel
                </Button>
              )}
              <Button
                type="submit"
                disabled={!staffAvailable || !reportingReason.trim()}
              >
                Save reporting access
              </Button>
            </div>
          </Form>
        </details>
      </section>
      <section className={styles.section}>
        <details>
          <summary>
            DBAC ·{" "}
            {user.dbac_access === "manage"
              ? "Manage"
              : user.dbac_access === "read"
                ? "View"
                : "No access"}
          </summary>
          <Form
            onSubmit={(event) => {
              event.preventDefault();
              if (!user.is_active || !dbacReason.trim()) return;
              review({
                title: "Save DBAC access",
                summary: [
                  user.email,
                  `DBAC: ${dbac === "none" ? "No access" : dbac === "read" ? "View" : "Manage"}`,
                ],
                path: `/admin/users/${user.id}/dbac`,
                method: "PUT",
                body: {
                  expectedRevision: Number(user.dbac_revision ?? 0),
                  accessLevel: dbac,
                  reason: dbacReason.trim(),
                },
                onSaved: () => {
                  setDbacReason("");
                  onSaved?.();
                },
              });
            }}
          >
            <p>DBAC has its own access, separate from restaurant reporting.</p>
            <Form.Label>DBAC access</Form.Label>
            <Form.Select
              aria-label="DBAC access"
              value={dbac}
              onChange={(event) =>
                setDbac(event.target.value as "none" | "read" | "manage")
              }
            >
              <option value="none">No access</option>
              <option value="read">View</option>
              <option value="manage">Manage</option>
            </Form.Select>
            <ReasonField value={dbacReason} onChange={setDbacReason} />
            <div className={styles.editFooter}>
              {onCancel && (
                <Button variant="light" onClick={onCancel}>
                  Cancel
                </Button>
              )}
              <Button
                type="submit"
                disabled={!user.is_active || !dbacReason.trim()}
              >
                Save DBAC access
              </Button>
            </div>
          </Form>
        </details>
      </section>
      <section className={styles.section}>
        <details>
          <summary>
            Platform admin · {user.platform_admin ? "Enabled" : "Not assigned"}
          </summary>
          <p>
            Platform admins can manage all accounts, franchisees and reporting
            access.
          </p>
          <Button
            variant={user.platform_admin ? "outline-danger" : "outline-primary"}
            disabled={!staffAvailable}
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
                onSaved,
              })
            }
          >
            {user.platform_admin
              ? "Remove platform admin"
              : "Make platform admin"}
          </Button>
        </details>
      </section>
      <section className={styles.section}>
        <details>
          <summary>
            Account status · {user.is_active ? "Active" : "Disabled"}
          </summary>
          <p>Disabling an account blocks sign-in and all its access.</p>
          <Button
            variant={user.is_active ? "outline-danger" : "outline-primary"}
            onClick={() =>
              review({
                title: user.is_active ? "Disable account" : "Enable account",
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
                onSaved,
              })
            }
          >
            {user.is_active ? "Disable account" : "Enable account"}
          </Button>
        </details>
      </section>
    </div>
  );
}
export function StaffInvitationEditor({
  overview,
  review,
  embedded = false,
  onCancel,
  onSaved,
}: {
  overview: Overview;
  review: ReviewChange;
  embedded?: boolean;
  onCancel?: () => void;
  onSaved?: () => void;
}) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<StaffDraft>(() =>
    initial(overview.modules),
  );
  const [dbac, setDbac] = useState("none");
  const [reason, setReason] = useState("");
  const close = () => {
    setOpen(false);
    onCancel?.();
  };
  if (!embedded && !open)
    return (
      <Button variant="outline-primary" onClick={() => setOpen(true)}>
        Invite staff
      </Button>
    );
  const form = (
    <Form
      onSubmit={(event) => {
        event.preventDefault();
        if (!email.trim() || !reason.trim()) return;
        const staff = bodyFor(draft, overview.modules);
        review({
          title: "Create staff invitation",
          summary: [
            email,
            ...summary(draft, overview),
            `New DBAC grant: ${dbac === "none" ? "None" : dbac === "read" ? "View" : "Manage"}`,
            "The recipient must verify this email.",
          ],
          path: "/admin/invitations",
          method: "POST",
          body: {
            email: email.trim(),
            profileKind: staff.profileKind,
            brandMode: staff.brandMode,
            brandKeys: staff.brandKeys,
            moduleGrants: staff.moduleGrants,
            dbacAccess: dbac === "none" ? null : dbac,
            expectedRevision: 0,
            reason: reason.trim(),
          },
          onSaved: () => {
            setOpen(false);
            setEmail("");
            setDraft(initial(overview.modules));
            setDbac("none");
            setReason("");
            onSaved?.();
          },
        });
      }}
    >
      <Form.Group className="mb-3" controlId={`${id}-email`}>
        <Form.Label>Email</Form.Label>
        <Form.Control
          type="email"
          required
          maxLength={254}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </Form.Group>
      <StaffFields draft={draft} onChange={setDraft} overview={overview} />
      <details className="mb-3">
        <summary>Optional DBAC access</summary>
        <Form.Label className="mt-3">DBAC access</Form.Label>
        <Form.Select
          aria-label="Optional DBAC access"
          value={dbac}
          onChange={(event) => setDbac(event.target.value)}
        >
          <option value="none">No new DBAC grant</option>
          <option value="read">View</option>
          <option value="manage">Manage</option>
        </Form.Select>
      </details>
      <ReasonField value={reason} onChange={setReason} />
      <div className={styles.editFooter}>
        <Button variant="light" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={!email.trim() || !reason.trim()}>
          Create invitation
        </Button>
      </div>
    </Form>
  );
  return embedded ? (
    form
  ) : (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title>Invite a staff member</Card.Title>
      </Card.Header>
      <Card.Body>{form}</Card.Body>
    </Card>
  );
}
