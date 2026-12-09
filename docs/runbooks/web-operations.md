# Runbook: Deploy the MNS Suporte Web Console

**Owner:** MNS infrastructure administrator and MNS IT operations

**Status:** Candidate procedure pending an authorized staging rehearsal on the production topology

**Environment / applicability:** Compose deployments with the current MNS schema and existing WhatsApp ingress

**Required access:** Release images, production ingress, API environment secret, database backup and restore

## Preconditions

Follow the [current deployment and recovery runbook](v1-deployment.md) for
authorization, images, secret files, encrypted off-host backup and restore.
Perform the first rehearsal with a separate PostgreSQL database and synthetic
data. Preserve the previous application and migration images and record the
currently deployed versions. Keep the existing Meta callback route and the
single same-origin HTTPS host for the browser and its API proxy. The frontend
uses the existing `VITE_ORION_API_BASE_URL` same-origin path.

## Configure and apply

1. Set `MNS_ADMIN_USERNAME`, `MNS_ADMIN_PASSWORD_HASH`,
   `MNS_ADMIN_SESSION_SECRET` and `MNS_ADMIN_ORIGIN` in the API secret file.
   `MNS_ADMIN_USERNAME` accepts a username or an email address, including
   plus-addressed aliases. Sign in with the value configured in the API. Use the
   exact public HTTPS origin without a trailing slash or path. Generate the
   password hash with `node apps/api/scripts/admin-password.mjs` and a password
   supplied through controlled stdin. The password can contain 6 to 256
   characters, including a value consisting entirely of digits. Generate an
   independent 32-byte
   secret using a password manager or a cryptographic random generator and
   encode it as 64 lowercase hexadecimal characters. Keep the password and
   secret in the approved vault. Optionally set `MNS_ADMIN_GLPI_TICKET_URL` to
   the HTTPS ticket form URL without a query string. Keep existing scoped JWT
   configuration when integrations use it.
2. Produce and verify an encrypted backup using the current runbook. Use the
   migration image to apply `20261204000000_whatsapp_web_operations` and
   `20261204190000_whatsapp_outbound_ticket_reference`, runtime
   grants and the updated maintenance function. The schema change is additive
   and retains the existing inbox, outbox and support data. Start the candidate
   API and run `pnpm -C apps/web build` for the matching frontend. Serve
   `apps/web/dist` from the same HTTPS origin with an `index.html` fallback
   for application routes. Forward the existing `/api` browser prefix to the
   backend with the prefix removed and keep the separate Meta callback route.
3. Confirm API readiness, admin login across a reload, logout, rejection of a
   request from another origin, and link listing. Check both themes, an
   authorized read of the queue and a safe rollback rehearsal. Confirm that
   the bot still accepts signed webhooks and workers drain queued operations
   using synthetic fixtures in staging. A test involving real production
   delivery requires separate authorization.
4. Enter the applicable Brazil rate versions and billing currency after the
   account owner checks the Meta rate card. Enter a reference budget if used.
   Check estimates against supported delivered statuses and reconcile against the
   actual Meta invoice before using the data for financial reporting. See
   [Meta pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)
   and [pricing analytics](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/pricing_analytics/).
   Analytics is an aggregate reconciliation candidate. Account and token access
   still require verification, and the provider invoice remains authoritative.

## Metric definitions and retention

Times and date windows use `America/Sao_Paulo`. The end date includes the full
local day. Interactive period queries accept at most 92 calendar days.
A support session starts when the bot routes the first eligible input for an
identity scope or when the previous session has been idle for 30 minutes.
Record the session, step, reply correlation and associated ticket submission
within the existing processing transactions. Count one session per ID and
distinct identified GLPI users whose sessions began during the period.
Count distinct tickets opened by instrumented GLPI submission confirmations.
Existing ticket updates do not establish the creation date. Older history
retains its original metadata and is not converted into sessions.

Delivery rate uses the outbound creation cohort and the confirmed outcomes
delivered, read and failed. A delivered or read message counts once. Report
inbound volume from accepted webhooks and outbound volume from intents with at
least one attempt. Count failed, uncertain and expired outbound states against
their intent creation day. Queue totals show retained operational records
regardless of the dashboard period.

PostgreSQL is checked with a bounded read. WhatsApp, GLPI and SMTP report
availability from recent observed requests. A successful SMTP relay submission
establishes relay acceptance. Worker health reflects local polling, and an idle
poll confirms processing is running. Provider evidence ages out after one day,
and worker evidence older than five minutes becomes unavailable. A missing
signal is unverified.

The session transcript has a two-day content window. In **Mensagens**, use
**Ver conteúdo** to read the prepared text and option labels of any outbound
operation, including public replies and ticket notices without a support
session. Text remains available while the outbox record is retained, up to 90
days after its dispatch deadline. For messages sent using a Meta template,
the preview shows the prepared text recorded by MNS Suporte.

**Atendimentos** and **Mensagens** show the full WhatsApp number when present
in the retained conversation or delivery destination. The panel reads the
current email from the GLPI account for the displayed user ID. If the
provider supplies only an opaque identifier or GLPI has no readable email,
the corresponding field may be unavailable. These details require an
administrator session. The API omits verification inputs, media identifiers
and provider error bodies, and masks common credential and contact patterns
in free text. Sessions retain steps and the phone suffix for 30 days of
inactivity. Admin audit events retain IDs, action and time for 180 days. Cookie
digests expire after eight hours. The hourly bounded maintenance job prunes
expired digests, inactive support sessions and old audit events.

## Attachment recovery and support exports

In **Atendimentos**, select the relevant session. Use **Baixar anexo** on an
incoming document, image or audio message to fetch the original bytes from
WhatsApp. This works even if the file was never sent to GLPI, provided the
message reference is still within two days of processing and Meta still serves
the file. The panel supports WhatsApp documents up to 100 MB, common WhatsApp
audio up to 16 MB, and JPEG or PNG images. If needed, attach the downloaded file
manually to the intended ticket in GLPI.

The bot keeps supported media sent during an open draft, including while it
waits for the title or description. Automatic GLPI submission accepts the
existing formats and limits: up to five photos, audio files or PDFs of up to
10 MB each. Confirmation still starts GLPI submission.

Use **Exportar JSON** to download a versioned, chronological copy of the
retained conversation, draft and ticket submission outcomes. The export
excludes verification inputs, contact identifiers from the structured session
fields, and attachment files and references. Free text uses the redaction
applied to the session transcript. If the session exceeds 1,000 messages or 100 submissions, the
export keeps the most recent records and marks the corresponding list as
truncated. Review the file before sharing it as support evidence.

## Operating settings and recovery

Apply the additive `20261209180000_whatsapp_public_reply_template` migration
before deploying the API with the public reply setting. In **Configurações**,
choose **Modelo de resposta pública fora de 24 horas** and save. The selection
starts disabled. When enabled, new eligible public replies outside the service
window can send a template prompting the opted-in requester to reply. Check
the notice in **Mensagens**. When the requester responds, the worker sends
the retained public reply as text on the next eligible poll. Select
**Desativado** to stop new template notifications, including pending ones at
dispatch. The closure template continues to read `WHATSAPP_CLOSURE_TEMPLATE_NAME`.

A contact override takes effect on the next eligible routing or ticket
processing operation. Clearing it restores the environment default. Turning
off new intake leaves current drafts and pending submissions usable. Turning
off new suggestions leaves a suggestion already offered usable. The default
enables intake and suggestions. The default currency is BRL and the budget
starts unset. The budget is informational. Settings writes use a revision
check and price versions are immutable, with a local effective date.

Estimate delivery charges from signed Meta PMP classification and the first
recorded delivery evidence. Unknown classifications and missing rates remain
visible. The calculator uses decimal amounts and Brazil recipient evidence
from the provider. Single-rate estimates omit account-specific discounts,
taxes, volume tiers and international charges without an applicable rate.
Projections and averages require priced coverage. Historic delivery status
without pricing is classified as unknown.

For an uncertain ticket creation, enter the existing ticket number in the
message monitor. The API confirms the requester and exact original draft marker
in GLPI before committing an audited link. The operation creates no GLPI ticket,
schedules no data transfer and sends no outbound notice. If the result is lost,
reload the submission and inspect the mapped ticket. Existing attachments and
unconfirmed outcomes remain visible. Reconciling a message remains dependent
on signed Meta evidence. For other outcomes, use the manual procedures in the
[current runbook](v1-deployment.md).

## Rollback and escalation

If the console alone fails, withdraw its public application deployment or
disable the console credentials and verify the bot still operates. Revert to
the previous compatible application image with the migrated database when
rolling back the release. Keep the additive schema and verify readiness, grants,
webhook health, queued records, and existing link authorization. Use data
restoration only under the current recovery procedure and reconcile provider
effects before reopening ingress. Stop if schema or migration checks fail,
or if GLPI or Meta indicates an uncertain operation the panel cannot confirm.
