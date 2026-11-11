# 0001 · Stack and boundaries

**Status:** accepted · 2026-11

## Decision
Build on Shopify's React Router app template (TypeScript, Prisma, Polaris web components, App Bridge),
with business logic in plain, tested functions in `app/lib/`, and the AI used only to read documents.

## Why
- The template is Shopify's supported path: OAuth, session tokens, webhook verification and billing
  helpers come built in, which removes the riskiest code from our side.
- TypeScript and React end to end, one deployable service.
- Keeping the AI to extraction makes every decision the merchant sees reproducible and testable: given the
  same extracted lines, `match()` always returns the same flags.

## Alternatives considered
- **Separate API and frontend (e.g. Next.js + a Node API):** more moving parts and our own auth for the
  embedded admin. No gain at this size.
- **AI for matching too:** fewer lines of code, but results would not be reproducible, and errors in money
  would be hard to test or explain.
- **Our own purchase-order model:** Shopify now has native purchase orders. Reading them avoids a sync
  problem and keeps the merchant in one system.

## Consequences
- We follow the template's pinned versions (React Router 7.18.2, Prisma 6), including their known advisories
  (SECURITY.md), until the template moves.
- The PO API is read-only, so reorder output is a CSV import rather than a created PO.
- The Order object is protected customer data; only Reorder needs it.
