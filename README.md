# Manuals

Manuals helps teams write, review, publish, and find project instructions.

## How publishing works

1. Open Manuals, choose New manual, and enter a title. If you have several spaces, choose one. New manuals default to Internal.
2. Write in one continuous document. Use headings for the outline and Insert to add blocks or reuse an image from Files. The editor automatically saves after a pause. Use Ctrl+S or Cmd+S to save immediately. If saving fails, keep the tab open and retry.
3. Preview and submit a draft with text or media. Reviewers can approve it or return it with a required note.
4. Confirm the version and audience to publish. The first release is version 1. Later edits start a new draft while the last release stays available in the reader, search, shared links and exports.

Changes to the title, description, space, tags or content reset approval. Visibility changes apply immediately. Archiving removes reader access. Owners and administrators can perform all workflow steps by default. Set `REQUIRE_INDEPENDENT_REVIEW=true` on the API to require a reviewer other than the submitter. Other managers need the corresponding contribution, review or publishing permission.

## Upgrading existing manuals

The editor presents old sections as headings. On the first content save it stores a continuous draft alongside the original records so comments and links can be retained. No schema migration is needed for this change.

Run this once from the repository root before accepting edits on an older installation. Check the dry run first. The linking command treats referenced legacy uploads as manual attachments, sets their standalone visibility to private, and grants readers access through active published manuals. This can restrict previously public standalone links. Unlinked files keep their existing visibility.

```sh
npm run build --workspace @manualflow/api
node --env-file=.env apps/api/scripts/link-manual-files.cjs
node --env-file=.env apps/api/scripts/link-manual-files.cjs --apply
```

New editor uploads start private. Files uploaded separately through Files keep their own visibility when reused. A file linked to multiple published manuals is available to readers of any of them. Remove the file from all drafts and publish the changes before deleting it.

## Stack

- `apps/api`: NestJS REST API, Prisma, MySQL, JWT auth, RBAC.
- `apps/web`: Next.js App Router, Tailwind, React Query, lucide icons.
- `packages/shared`: shared roles, statuses, visibility values, and API types.

## Local Setup

1. Copy `.env.example` to `.env`.
2. Install dependencies with `npm ci` from the committed lockfile.
3. Start MySQL with `docker compose up -d mysql` or point `DATABASE_URL` at an existing MySQL 8 database.
4. Generate the Prisma client with `npm run db:generate`.
5. Apply existing migrations with `npm run db:migrate`, then run `npm run db:seed`.
6. Run API with `npm run dev:api`.
7. Run web with `npm run dev`.

For local schema changes, create a migration with `npm run db:migrate:dev`. In CI/CD pipelines, use `npm run db:migrate`. It maps to non-interactive `prisma migrate deploy`.

The seeded admin defaults to `admin@manualflow.local` / `Manuals123!`.

## Implemented MVP Surface

- Auth: login, logout, current user, admin user creation.
- SSO: generic OIDC sign-in for Google Workspace, Microsoft Entra ID, Okta, and Keycloak via environment-configured providers.
- Manuals: create, update, list, read, delete, submit review, approve, request changes, publish, archive.
- Authoring supports continuous writing, heading navigation, comments and preview. Legacy page routes remain for manuals that have not yet switched to a continuous draft.
- Assets: upload, list, download, usages, delete.
- Public reader: published public manuals only.
- Search: permission-aware MySQL-backed manual and asset search abstraction.
- Governance: review queue, audit logs, manual analytics, notification outbox records.

## SSO Configuration

Set `SSO_OIDC_PROVIDERS` to a JSON object keyed by provider id, or use the single-provider `SSO_OIDC_*` variables in `.env.example`. Each provider needs `issuer`, `clientId`, `clientSecret`, and `redirectUri`. SAML 2.0 and LDAP can be added behind the same login UI later, but this implementation ships the OIDC path that covers Google Workspace, Entra ID, Okta, and Keycloak.
