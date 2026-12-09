# Web operations implementation plan

[Product implementation plan](implementation-plan.md) · [Human actions](human-actions.md) · [Deployment and rollback](../runbooks/web-operations.md)

The baseline is the published directory-closure implementation on main.
PostgreSQL owns operational records. GLPI remains authoritative for ticket and
requester data. The browser uses the same-origin generated SDK.

| Stage | Implementation and acceptance evidence | Status |
| --- | --- | --- |
| Administrative foundation | Environment-configured scrypt credentials accept username or email and a six-character minimum. The console uses revocable account-wide PostgreSQL sessions, origin validation, shared throttling, login and theme persistence. The previous scoped bearer boundary and link revocation remain available. The API integration tests and Chromium login, reload, logout and theme journeys passed in isolation. | Implemented |
| Observability | Overview, grouped activity charts, period filters, real queue counts and health from recent evidence. PostgreSQL readiness uses a bounded read. Browser journeys verified dashboard values against seeded database records and showed unobserved integrations as unverified. | Implemented |
| Support sessions | Instrumented activity advances with the durable inbound processor. Lists, filters, pagination, retained messages, draft, support steps and submission details are read-only. The list and detail show the observed WhatsApp number and the current GLPI email when available. Administrators can download available inbound attachments and export retained session details as JSON. Downloads and exports are audited. Chromium verifies list, detail and downloads. PostgreSQL tests verify scope, redaction and the existing retention window. | Implemented |
| Delivery and recovery | The outbox monitor shows retained message text and option labels for every purpose, including standalone public replies and ticket notices. The recipient view shows the observed WhatsApp number and current GLPI email when available. GLPI reconciliation checks exact draft reference and requester before recording a confirmed existing ticket. It records audit evidence and preserves attachment outcomes. The guided flow keeps attachments received during earlier draft steps and includes them on confirmation. Signed Meta evidence reconciles outbound statuses. Integration tests covered rejection, successful reconciliation and idempotency. | Implemented |
| Pricing | Signed per-message metadata, decimal estimates, immutable Brazil rates, coverage, and budget views. Repeated status webhooks do not double-count. Estimates remain distinct from the invoice. The production rate card, account currency and analytics access require confirmation under PH-14. | Implemented |
| Operational settings | Contact override, new intake and new suggestions, the approved public reply template, currency and budget. Changes apply on the next eligible operation, use revision checks, and are audited. Tests enforce defaults and in-progress draft behavior. | Implemented |
| Validation and deployment | Additive migration and runtime grants passed PostgreSQL 16 rehearsal. The API suite passed with a disposable native fixture, and 20 Playwright journeys passed. The Chromium dashboard was verified against an isolated API and PostgreSQL in both themes and at desktop and mobile sizes. The repository gate uses Docker for Testcontainers. Staging, official pricing reconciliation and production operations remain under PH-13 and PH-14. | Local evidence recorded, staging pending |

## Architecture and artifacts

- `apps/api/src/features/whatsapp/admin/` owns session verification, operational
  projections, rates, settings, recovery and their executable API contracts.
- The existing WhatsApp feature owns signed webhook processing, queue workers,
  the guided conversation and GLPI authorization. Its retention windows and
  authority over provider-side operations continue to apply.
- `apps/web/src/features/admin/` owns the product shell and operator workflows.
  Internal Orion documentation retains its build-time isolation.
- `20261204000000_whatsapp_web_operations` adds the console schema. `20261204190000_whatsapp_outbound_ticket_reference`
  associates each outgoing reply with its exact ticket when known. `20261209180000_whatsapp_public_reply_template` adds the opt-in template setting for public replies. The
  least-privilege grants and bounded maintenance accompany the release. The
  generated schema, API contract, SDK and local documentation match their
  authoring sources.
- The [browser session ADR](../adr/0019-isolate-browser-administration-from-whatsapp-identity.md)
  records the scoped product decision. The [deployment runbook](../runbooks/web-operations.md)
  defines metric and cost semantics, retention, release preconditions and
  rollback. No live Meta, SMTP or GLPI transactions were used for this validation.
