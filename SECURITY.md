# Security

## Reporting a vulnerability
Please report vulnerabilities privately to the repository owner. Don't open a public issue for security problems.

## How the app handles data
- **Authentication:** Shopify session tokens and OAuth through `@shopify/shopify-app-react-router`. Webhooks
  are HMAC-verified with `authenticate.webhook`.
- **Scopes:** least privilege, read-only by default (`shopify.app.toml`). The only planned write is an item's
  unit cost after the merchant approves it.
- **Isolation:** every table we own carries `shopId`, and every query filters by it.
- **Customer data:** none stored. Order data is read only as aggregated sales counts for reorder suggestions.
- **Invoices:** uploaded files are processed for the check and kept only as long as the merchant needs them.
  Retention and deletion are handled by the compliance webhooks (`shop/redact`) and on uninstall.
- **Supplier links:** a random token per link; only its hash is stored; links open one purchase order and expire.
- **AI:** the Claude API receives only the document being checked. Its output is schema-validated and never
  executed or trusted for arithmetic.
- **Secrets:** environment variables only, never in the repository. `.env` is git-ignored.

## Supply chain
- `package-lock.json` is committed and CI installs with `npm ci`.
- GitHub Actions are pinned to commit SHAs. Dependabot updates npm packages and actions weekly, with a
  cooldown before new releases are proposed.
- CI fails on critical advisories in production dependencies.
- CI scans the full git history for secrets (gitleaks) on every push and pull request.

## Known accepted advisories
| Package | Severity | Why accepted | Revisit when |
|---|---|---|---|
| `prisma`, `@prisma/config`, `deepmerge-ts` (via Prisma 6) | high | Required by `@shopify/shopify-app-session-storage-prisma`, which needs Prisma ^6.19. The affected code runs in Prisma's CLI and config loading, not in request handling. | Shopify's session storage supports Prisma 7 |
| `react-router` family pinned at 7.18.2 | n/a | Pinned by the Shopify template: 7.18.3+ breaks form actions behind the dev tunnel. Dependabot ignores these packages, so react-router advisories must be checked by hand. | The template adopts `allowedActionOrigins` |
| `effect` (via `@prisma/config`) | high, patched | `@prisma/config@6.19.3` pins `effect@3.21.0`; `package.json` overrides it to `3.22.1`, the first fixed version. | Prisma ships a fixed `effect`; then drop the override |
| `minimatch`, `@react-router/fs-routes` | moderate | Build-time route discovery only. | Next template update |
