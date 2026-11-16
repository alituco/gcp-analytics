import React from "react";
import Link from "next/link";
import Seo from "@/shared/layouts-components/seo/seo";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { selectAccessContext } from "@/src/lib/access/client";

export default function ChooseContextPage() {
  const { checking, user } = useRequireAuth({ redirectIfNoBrand: false });
  if (checking)
    return (
      <p className="p-4" role="status">
        Loading your access…
      </p>
    );
  const contexts = user?.access?.contexts;
  return (
    <>
      <Seo title="Choose a workspace" />
      <section className="container py-5" style={{ maxWidth: 850 }}>
        <h1 className="h3">Choose a workspace</h1>
        <p className="text-muted">
          Each workspace has its own stores, reports, and team permissions.
        </p>
        {!contexts ? (
          <Link href="/app/analytics">Open your dashboard</Link>
        ) : contexts.length === 0 ? (
          <div className="alert alert-info">
            Your account has no active workspace. If you received an invitation,
            open that link to accept it. Otherwise, contact your administrator.
          </div>
        ) : (
          <div className="row g-3 mt-2">
            {contexts.map((context) => (
              <div className="col-md-6" key={context.key}>
                <button
                  className="card w-100 h-100 text-start border shadow-sm"
                  onClick={() =>
                    selectAccessContext(
                      context.key,
                      context.kind === "platform"
                        ? "/app/access"
                        : "/app/analytics",
                    )
                  }
                >
                  <span className="card-body">
                    <strong className="d-block fs-5 mb-2">
                      {context.label}
                    </strong>
                    <span className="text-muted">
                      {context.role.replaceAll("_", " ")}
                    </span>
                  </span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
ChooseContextPage.layout = "ContentLayout";
