# Manuals

Manuals helps teams write, review, publish, and find project instructions.

## How publishing works

1. Open Manuals, create a manual, and save at least one page.
2. Submit the draft for review. Reviewers can approve it or return it with a note.
3. Publish the approved draft. The first release is version 1.
4. Edit any page to start a new draft. The last publication stays available in the reader, search, shared links, and exports until the next approval and release.

Changes to the title, description, space, tags, page content, or page order reset approval. Visibility changes apply immediately. Archiving removes reader access. Owners and administrators can perform all workflow steps. Other managers need the corresponding contribution, review, or publishing permission.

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
- Pages: nested page creation, update, delete, reorder.
- Assets: upload, list, download, usages, delete.
- Public reader: published public manuals only.
- Search: permission-aware MySQL-backed manual and asset search abstraction.
- Governance: review queue, audit logs, manual analytics, notification outbox records.

## SSO Configuration

Set `SSO_OIDC_PROVIDERS` to a JSON object keyed by provider id, or use the single-provider `SSO_OIDC_*` variables in `.env.example`. Each provider needs `issuer`, `clientId`, `clientSecret`, and `redirectUri`. SAML 2.0 and LDAP can be added behind the same login UI later, but this implementation ships the OIDC path that covers Google Workspace, Entra ID, Okta, and Keycloak.
