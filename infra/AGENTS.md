# Infrastructure Agent Guidance

This directory contains version-controlled AWS infrastructure and deployment
code. Treat changes here as production-impacting even when deployment is
manual.

## Required Practices

- Keep infrastructure source, IAM policy templates, deployment scripts, and
  tests in Git.
- Never commit credentials, access keys, session tokens, `.env` files,
  generated deployment packages, or command output containing secrets.
- Do not deploy, invoke a production backfill, modify IAM, or change an AWS
  schedule without explicit user approval.
- Preserve account and region safety checks in deployment scripts.
- Use least-privilege IAM permissions and document why new permissions are
  required.
- Keep application changes compatible with the deployed infrastructure, or
  clearly document the required deployment order.

## Documentation

Every behavioral infrastructure change must update the affected package's
`README.md`. Document:

- AWS resources created or modified
- Data flow and storage locations
- Schedule, timezone, and retry behavior
- Required IAM roles and permissions
- Deployment, bootstrap, backfill, and rollback steps
- Operational risks, expected cost impact, and validation steps

For Rusty Taco Silver materialization, use
`rusty-silver-materialization/README.md` as the operational source of truth.

## Validation

Run the package's documented tests before committing. For Rusty Taco Silver
materialization:

```bash
cd infra/rusty-silver-materialization
python3 -m unittest discover -s tests -v
python3 -m py_compile src/materialization_sql.py src/handler.py
```

Confirm that no generated archives, temporary responses, local state, or
credentials are included in the diff.
