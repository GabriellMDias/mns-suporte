import { randomUUID } from "node:crypto";
import { normalizeSupportContact } from "../../../config.js";
import type { createGlpiClient } from "../../../integrations/glpi/client.js";
import type { Database } from "../../../database.js";
import {
  Prisma,
  type WhatsAppOutboundState,
  type WhatsAppTicketSubmission,
  type WhatsAppTicketSubmissionState,
} from "../../../generated/prisma/client.js";
import { readConversationState } from "../conversation.js";
import { isOutboundPayload } from "../outbound-contract.js";
import { supportIdleMs } from "./activity.js";
import { localDay, startOfDay, type ReportPeriod } from "./overview.js";
import { pricingCategories } from "./pricing.js";
import { adminActor } from "./session.js";

const pageSize = 25;
const offset = (page = 1) => (page - 1) * pageSize;
function paged<T>(items: T[]) {
  return { items: items.slice(0, pageSize), next: items.length > pageSize };
}

export type ReadUserEmails = ReturnType<
  typeof createGlpiClient
>["readUserEmails"];

async function identifyCollaborators<T extends { userId: number | null }>(
  items: T[],
  readUserEmails?: ReadUserEmails,
) {
  const ids = [
    ...new Set(
      items.flatMap(({ userId }) => (userId === null ? [] : [userId])),
    ),
  ];
  const emails = ids.length ? await readUserEmails?.(ids) : undefined;
  return items.map((item) => ({
    ...item,
    email: item.userId === null ? null : (emails?.get(item.userId) ?? null),
  }));
}

function asId(value: bigint | null) {
  return value !== null && Number.isSafeInteger(Number(value)) && value > 0n
    ? Number(value)
    : null;
}

function submissionView(row: WhatsAppTicketSubmission, ticketPage?: string) {
  const ticketId = asId(row.ticketId);
  const url = ticketPage && ticketId ? new URL(ticketPage) : null;
  url?.searchParams.set("id", String(ticketId));
  return {
    id: row.draftId,
    userId: Number(row.requesterId),
    ticketId,
    ticketUrl: url?.href ?? null,
    state: row.state,
    attachments: row.attachmentCount,
    attached: row.attachedCount,
    uncertainAttachments: row.uncertainAttachments,
    updatedAt: row.updatedAt.toISOString(),
    sessionId: row.supportSessionId,
  };
}

type SupportRow = {
  id: string;
  scope_key: string;
  glpi_user_id: bigint | null;
  phone_last_four: string | null;
  phone_number: string | null;
  started_at: Date;
  last_at: Date;
  phase: string;
  ticket_id: bigint | null;
  has_issue: boolean;
};

const latestTicket = Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT ticket_id FROM whatsapp_ticket_submissions WHERE support_session_id=s.id AND ticket_id IS NOT NULL
      ORDER BY opened_at DESC NULLS LAST,draft_id DESC LIMIT 1
    ) t ON true
`;
const latestPhone = Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT sender_phone FROM whatsapp_inbound_messages
      WHERE support_session_id=s.id AND business_phone_id=s.business_phone_id
        AND sender_phone ~ '^[1-9][0-9]{5,14}$'
      ORDER BY received_at DESC,message_id DESC LIMIT 1
    ) contact ON true
`;
const problem = Prisma.sql`(
  EXISTS(SELECT FROM whatsapp_ticket_submissions WHERE support_session_id=s.id
    AND (state IN ('FAILED','UNCERTAIN') OR uncertain_attachments>0 OR
         (ticket_id IS NOT NULL AND state <> 'PENDING' AND attached_count < attachment_count)))
  OR EXISTS(SELECT FROM whatsapp_outbound_messages WHERE support_session_id=s.id AND state IN ('FAILED','UNCERTAIN','EXPIRED'))
)`;

function asSupport(row: SupportRow, now: Date) {
  return {
    id: row.id,
    userId: asId(row.glpi_user_id),
    phone: row.phone_last_four,
    phoneNumber: row.phone_number,
    startedAt: row.started_at.toISOString(),
    lastAt: row.last_at.toISOString(),
    active: +now - +row.last_at < supportIdleMs,
    phase: row.phase,
    ticketId: asId(row.ticket_id),
    hasIssue: row.has_issue,
  };
}

export async function supportSessions(
  store: Database,
  phone: string,
  query: {
    userId?: number;
    phone?: string;
    state?: string;
    order?: string;
    page?: number;
  },
  now: Date,
  readUserEmails?: ReadUserEmails,
) {
  const activeSince = new Date(+now - supportIdleMs);
  const direction = query.order === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const rows = await store.$queryRaw<SupportRow[]>`
    SELECT s.*, t.ticket_id, contact.sender_phone AS phone_number, ${problem} AS has_issue
    FROM whatsapp_support_sessions s ${latestTicket} ${latestPhone}
    WHERE s.business_phone_id=${phone}
      ${query.userId === undefined ? Prisma.empty : Prisma.sql`AND s.glpi_user_id=${query.userId}`}
      ${query.phone === undefined ? Prisma.empty : Prisma.sql`AND s.phone_last_four=${query.phone}`}
      ${
        query.state === "active"
          ? Prisma.sql`AND s.last_at>${activeSince}`
          : query.state === "closed"
            ? Prisma.sql`AND s.last_at<=${activeSince}`
            : query.state === "issue"
              ? Prisma.sql`AND ${problem}`
              : Prisma.empty
      }
    ORDER BY s.last_at ${direction},s.id ${direction} LIMIT ${pageSize + 1} OFFSET ${offset(query.page)}
  `;
  const result = paged(rows.map((row) => asSupport(row, now)));
  return {
    ...result,
    items: await identifyCollaborators(result.items, readUserEmails),
  };
}

function safeBody(value: unknown, preserveCredentialMentions = false) {
  if (typeof value !== "string") return null;
  if (
    !preserveCredentialMentions &&
    /\b(?:senha|password|token|secret|segredo|authorization|bearer|credencial)\b/iu.test(
      value,
    )
  )
    return null;
  return value
    .replace(
      /\b(senha|password|token|secret|segredo|authorization|credencial)(?:\s*[:=]\s*|\s+(?:é|is)\s+)[^\r\n]+/giu,
      "$1 [credencial oculta]",
    )
    .replace(/\bbearer\s+\S+/giu, "[credencial oculta]")
    .replace(
      /\b(?:eyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){1,2}|[A-Fa-f0-9]{24,}|(?:sk|EA)[A-Za-z0-9_-]{20,})\b/g,
      "[credencial oculta]",
    )
    .replace(/\b[0-9]{6,}\b/g, "[oculto]")
    .replace(/[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[e-mail oculto]")
    .replace(/https?:\/\/[^\s<]+/gi, "[link oculto]");
}

const retainedSince = (now: Date) => new Date(+now - 2 * 86400000);
const attachmentReference = Prisma.sql`content->>'type' IN ('image','audio','document')
  AND content->>'mediaId' ~ '^[0-9]{1,32}$'`;

export async function supportAttachment(
  store: Database,
  phone: string,
  sessionId: string,
  messageId: string,
  now: Date,
) {
  const [row] = await store.$queryRaw<Array<{ media_id: string }>>`
    SELECT content->>'mediaId' AS media_id FROM whatsapp_inbound_messages
    WHERE support_session_id=${sessionId}::uuid AND business_phone_id=${phone}
      AND md5(message_id)=${messageId} AND ${attachmentReference}
      AND conversation_processed_at > ${retainedSince(now)}
      AND EXISTS (
        SELECT FROM whatsapp_support_sessions s
        WHERE s.id=${sessionId}::uuid AND s.business_phone_id=${phone}
      )
  `;
  return row?.media_id;
}

async function supportRecords(
  store: Database,
  phone: string,
  id: string,
  now: Date,
  limits: { messageOffset: number; messages: number; submissions: number },
  ticketPage?: string,
) {
  const [row] = await store.$queryRaw<SupportRow[]>`
    SELECT s.*,t.ticket_id,contact.sender_phone AS phone_number,${problem} AS has_issue
    FROM whatsapp_support_sessions s ${latestTicket} ${latestPhone}
    WHERE s.id=${id}::uuid AND s.business_phone_id=${phone}
  `;
  if (!row) return null;
  const oldestBody = retainedSince(now);
  const [records, submissionRows, latest] = await Promise.all([
    store.$queryRaw<
      Array<{
        id: string;
        at: Date;
        direction: "inbound" | "outbound";
        type: string;
        body: string | null;
        state: WhatsAppOutboundState | null;
        step: string | null;
        downloadable: boolean;
        ticket_id: bigint | null;
      }>
    >`
      SELECT * FROM (
        SELECT md5(message_id) AS id,received_at AS at,'inbound' AS direction,content->>'type' AS type,
          CASE WHEN conversation_processed_at > ${oldestBody} AND content->>'type'='text'
            AND support_step NOT IN ('email','code') THEN content->>'body' END AS body,
          NULL::text AS state,support_step AS step,
          coalesce(conversation_processed_at > ${oldestBody} AND (${attachmentReference}),false) AS downloadable,
          NULL::bigint AS ticket_id
        FROM whatsapp_inbound_messages WHERE support_session_id=${id}::uuid AND business_phone_id=${phone}
        UNION ALL
        SELECT id::text,created_at,'outbound',payload#>>'{content,type}',
          CASE WHEN created_at > ${oldestBody} THEN payload#>>'{content,body}' END,state::text,NULL::text,
          false,ticket_id
        FROM whatsapp_outbound_messages WHERE support_session_id=${id}::uuid AND business_phone_id=${phone}
      ) m ORDER BY at DESC,id DESC LIMIT ${limits.messages} OFFSET ${limits.messageOffset}
    `,
    store.whatsAppTicketSubmission.findMany({
      where: { supportSessionId: id },
      orderBy: [{ updatedAt: "desc" }, { draftId: "desc" }],
      take: limits.submissions,
    }),
    store.whatsAppSupportSession.findFirst({
      where: { scopeKey: row.scope_key },
      orderBy: [{ lastAt: "desc" }, { id: "desc" }],
      select: { id: true },
    }),
  ]);
  const conversation =
    latest?.id === id && row.glpi_user_id !== null
      ? await store.whatsAppConversation.findUnique({
          where: { scopeKey: row.scope_key },
          select: { state: true },
        })
      : null;
  const current =
    conversation && readConversationState(conversation.state).draft;
  const draft =
    current && current.ownerId === asId(row.glpi_user_id) ? current : null;
  const feedback = await store.whatsAppTroubleshootingFeedback.findUnique({
    where: {
      draftId:
        draft?.id ??
        submissionRows[0]?.draftId ??
        "00000000-0000-0000-0000-000000000000",
    },
    select: { outcome: true },
  });
  return {
    session: asSupport(row, now),
    messages: records.map(({ ticket_id, ...entry }) => ({
      ...entry,
      at: entry.at.toISOString(),
      type: entry.type ?? "unknown",
      body: safeBody(entry.body),
      ticketId: asId(ticket_id),
    })),
    submissions: submissionRows.map((item) => submissionView(item, ticketPage)),
    draft:
      draft || feedback
        ? {
            title: safeBody(draft?.title),
            description: safeBody(draft?.description),
            attachments: draft?.attachments.length ?? 0,
            step: draft?.step ?? "menu",
            feedback: feedback?.outcome ?? null,
          }
        : null,
  };
}

export async function supportDetail(
  store: Database,
  phone: string,
  id: string,
  page: number | undefined,
  now: Date,
  ticketPage?: string,
  readUserEmails?: ReadUserEmails,
) {
  const result = await supportRecords(
    store,
    phone,
    id,
    now,
    {
      messageOffset: offset(page),
      messages: pageSize + 1,
      submissions: pageSize,
    },
    ticketPage,
  );
  if (!result) return null;
  const [session] = await identifyCollaborators(
    [result.session],
    readUserEmails,
  );
  return { ...result, session, messages: paged(result.messages) };
}

export async function supportExport(
  store: Database,
  phone: string,
  id: string,
  now: Date,
) {
  const maxMessages = 1000;
  const maxSubmissions = 100;
  const result = await supportRecords(store, phone, id, now, {
    messageOffset: 0,
    messages: maxMessages + 1,
    submissions: maxSubmissions + 1,
  });
  if (!result) return null;
  const { startedAt, lastAt, active, phase, ticketId, hasIssue } =
    result.session;

  return {
    version: 1 as const,
    exportedAt: now.toISOString(),
    session: { id, startedAt, lastAt, active, phase, ticketId, hasIssue },
    draft: result.draft,
    messages: result.messages
      .slice(0, maxMessages)
      .reverse()
      .map(({ id, at, direction, type, body, state, step, ticketId }) => ({
        id,
        at,
        direction,
        type,
        body,
        state,
        step,
        ticketId,
      })),
    submissions: result.submissions
      .slice(0, maxSubmissions)
      .reverse()
      .map(
        ({
          id,
          ticketId,
          state,
          attachments,
          attached,
          uncertainAttachments,
          updatedAt,
          sessionId,
        }) => ({
          id,
          ticketId,
          state,
          attachments,
          attached,
          uncertainAttachments,
          updatedAt,
          sessionId,
        }),
      ),
    messagesTruncated: result.messages.length > maxMessages,
    submissionsTruncated: result.submissions.length > maxSubmissions,
  };
}

export async function messages(
  store: Database,
  phone: string,
  query: {
    state?: WhatsAppOutboundState;
    purpose?: string;
    userId?: number;
    ticketId?: number;
    page?: number;
    noticeIssue?: boolean;
  },
  period: ReportPeriod,
  readUserEmails?: ReadUserEmails,
) {
  type Row = {
    id: string;
    payload: Prisma.JsonValue;
    state: WhatsAppOutboundState;
    created_at: Date;
    updated_at: Date;
    attempts: number;
    provider_error_code: number | null;
    support_session_id: string | null;
    user_id: bigint | null;
    phone_number: string | null;
    ticket_id: bigint | null;
  };
  const rows = await store.$queryRaw<Row[]>`
    SELECT m.id,m.payload,m.state,m.created_at,greatest(m.created_at,m.attempt_started_at,m.delivery_status_at) AS updated_at,
      m.attempts,m.provider_error_code,m.support_session_id,s.glpi_user_id AS user_id,
      contact.sender_phone AS phone_number,m.ticket_id
    FROM whatsapp_outbound_messages m LEFT JOIN whatsapp_support_sessions s
      ON s.id=m.support_session_id AND s.business_phone_id=m.business_phone_id
    ${latestPhone}
    WHERE m.business_phone_id=${phone} AND m.created_at>=${period.start} AND m.created_at<${period.end}
      ${query.state ? Prisma.sql`AND m.state=${query.state}::"WhatsAppOutboundState"` : Prisma.empty}
      ${
        query.purpose === "closure"
          ? Prisma.sql`AND m.payload ? 'closure' AND (m.payload#>>'{closure,event}') IS DISTINCT FROM 'followup'`
          : query.purpose === "followup"
            ? Prisma.sql`AND m.payload#>>'{closure,event}' = 'followup'`
            : query.purpose === "reply"
              ? Prisma.sql`AND NOT (m.payload ? 'closure')`
              : Prisma.empty
      }
      ${query.noticeIssue ? Prisma.sql`AND (m.payload ? 'closure') AND m.state IN ('FAILED','UNCERTAIN','EXPIRED')` : Prisma.empty}
      ${query.userId ? Prisma.sql`AND (s.glpi_user_id=${query.userId} OR m.payload->>'requiredGlpiUserId'=${String(query.userId)})` : Prisma.empty}
      ${query.ticketId ? Prisma.sql`AND (m.ticket_id=${query.ticketId} OR m.payload#>>'{closure,ticketId}'=${String(query.ticketId)})` : Prisma.empty}
    ORDER BY m.created_at DESC,m.id DESC LIMIT ${pageSize + 1} OFFSET ${offset(query.page)}
  `;
  const result = paged(
    rows.map((row) => {
      const payload = isOutboundPayload(row.payload) ? row.payload : undefined;
      return {
        id: row.id,
        userId: payload?.requiredGlpiUserId ?? asId(row.user_id),
        phone:
          payload?.recipient.kind === "phone"
            ? payload.recipient.value.slice(-4)
            : null,
        phoneNumber:
          payload?.recipient.kind === "phone"
            ? payload.recipient.value
            : row.phone_number,
        kind: payload?.closure?.followupNotice
          ? "template"
          : (payload?.content.type ?? "unknown"),
        purpose:
          payload?.closure?.event === "followup"
            ? ("followup" as const)
            : payload?.closure
              ? ("closure" as const)
              : ("reply" as const),
        state: row.state,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
        attempts: row.attempts,
        errorCode: row.provider_error_code,
        ticketId: payload?.closure?.ticketId ?? asId(row.ticket_id),
        sessionId: row.support_session_id,
      };
    }),
  );
  return {
    ...result,
    items: await identifyCollaborators(result.items, readUserEmails),
  };
}

export async function messageContent(
  store: Database,
  phone: string,
  id: string,
  now: Date,
) {
  const row = await store.whatsAppOutboundMessage.findFirst({
    where: { id, businessPhoneId: phone },
    select: { payload: true, expiresAt: true },
  });
  if (!row) return null;
  const retained = row.expiresAt >= new Date(+now - 90 * 86400000);
  const content =
    retained && isOutboundPayload(row.payload)
      ? row.payload.content
      : undefined;
  return {
    body: safeBody(content?.body, true),
    buttons:
      content?.type === "buttons"
        ? content.buttons.flatMap(({ title }) => safeBody(title) ?? [])
        : [],
  };
}

export async function submissions(
  store: Database,
  phone: string,
  query: {
    state?: WhatsAppTicketSubmissionState;
    attachments?: boolean;
    page?: number;
  },
  ticketPage?: string,
) {
  const rows = await store.whatsAppTicketSubmission.findMany({
    where: {
      businessPhoneId: phone,
      state: query.state,
      ...(query.attachments
        ? {
            OR: [
              { uncertainAttachments: { gt: 0 } },
              {
                state: { not: "PENDING" },
                ticketId: { not: null },
                attachmentCount: {
                  gt: store.whatsAppTicketSubmission.fields.attachedCount,
                },
              },
            ],
          }
        : {}),
    },
    orderBy: [{ updatedAt: "desc" }, { draftId: "desc" }],
    take: pageSize + 1,
    skip: offset(query.page),
  });
  return paged(rows.map((row) => submissionView(row, ticketPage)));
}

export async function reconcileTicket(
  store: Database,
  phone: string,
  draftId: string,
  ticketId: number,
  verify: ReturnType<typeof createGlpiClient>["verifyTicketDraftReference"],
  ticketPage?: string,
) {
  const row = await store.whatsAppTicketSubmission.findUnique({
    where: { draftId, businessPhoneId: phone },
  });
  if (!row) return "missing";
  if (row.state === "COMPLETED" && row.ticketId === BigInt(ticketId))
    return submissionView(row, ticketPage);
  if (
    row.state !== "UNCERTAIN" ||
    row.ticketId !== null ||
    row.claimId !== null ||
    row.mutating
  )
    return "conflict";
  const result = await verify(
    ticketId,
    Number(row.requesterId),
    draftId,
    AbortSignal.timeout(10000),
  );
  if (result === "unavailable") return "unavailable";
  if (result !== "matched") return "conflict";
  return store.$transaction(async (tx) => {
    // Serialize concurrent mappings to the same confirmed GLPI ticket.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"admin-glpi:" + ticketId},0))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"conversation:" + phone},0))`;
    const mapped = await tx.whatsAppTicketSubmission.findFirst({
      where: { ticketId, state: "COMPLETED" },
      select: { draftId: true },
    });
    if (mapped && mapped.draftId !== draftId) return "conflict";
    const changed = await tx.whatsAppTicketSubmission.updateMany({
      where: {
        draftId,
        businessPhoneId: phone,
        state: "UNCERTAIN",
        ticketId: null,
        claimId: null,
        mutating: false,
      },
      data: {
        state: "COMPLETED",
        ticketId,
        // Close dispatch while preserving the confirmed and uncertain attachment counts.
        nextAttachment: row.attachmentCount,
        updatedAt: new Date(),
      },
    });
    const saved = await tx.whatsAppTicketSubmission.findUniqueOrThrow({
      where: { draftId },
    });
    if (saved.ticketId !== BigInt(ticketId) || saved.state !== "COMPLETED")
      return "conflict";
    if (changed.count === 1) {
      const now = new Date();
      const conversation = await tx.whatsAppConversation.findUnique({
        where: { scopeKey: row.scopeKey },
      });
      if (conversation) {
        const state = readConversationState(conversation.state);
        if (state.draft?.id === draftId && state.draft.uncertainSubmission)
          await tx.whatsAppConversation.updateMany({
            where: {
              scopeKey: row.scopeKey,
              updatedAt: conversation.updatedAt,
              state: { equals: conversation.state ?? Prisma.DbNull },
            },
            data: { state: { phase: state.phase }, updatedAt: now },
          });
      }
      await tx.whatsAppAdminAudit.createMany({
        data: {
          id: randomUUID(),
          actor: adminActor,
          action: "ticket.reconcile",
          target: draftId + ":" + ticketId,
          occurredAt: now,
        },
      });
    }
    return submissionView(saved, ticketPage);
  });
}

export async function readSettings(
  store: Database,
  environmentContact: string | null,
) {
  const [row, rates] = await Promise.all([
    store.whatsAppOperationalSettings.findUnique({ where: { id: 1 } }),
    store.whatsAppPricingRate.findMany({
      where: { market: "BR" },
      orderBy: [
        { effectiveFrom: "desc" },
        { category: "asc" },
        { currency: "asc" },
      ],
    }),
  ]);
  return {
    environmentContact,
    supportContact: row?.supportContact ?? null,
    budget: row?.budget?.toFixed(6) ?? null,
    currency: row?.currency === "USD" ? ("USD" as const) : ("BRL" as const),
    intakeEnabled: row?.intakeEnabled ?? true,
    guidanceEnabled: row?.guidanceEnabled ?? true,
    publicReplyTemplateEnabled: row?.publicReplyTemplateEnabled ?? false,
    revision: row?.revision ?? 0,
    rates: rates.flatMap<{
      currency: "BRL" | "USD";
      category: (typeof pricingCategories)[number];
      effectiveFrom: string;
      unitAmount: string;
    }>((rate) => {
      const category = pricingCategories.find((name) => name === rate.category);
      const currency = rate.currency;
      if (!category || (currency !== "BRL" && currency !== "USD")) return [];
      return [
        {
          currency,
          category,
          effectiveFrom: localDay(rate.effectiveFrom),
          unitAmount: rate.unitAmount.toFixed(6),
        },
      ];
    }),
  };
}

type SettingsInput = {
  supportContact: string | null;
  budget: string | null;
  currency: string;
  intakeEnabled: boolean;
  guidanceEnabled: boolean;
  publicReplyTemplateEnabled?: boolean;
  revision: number;
};

export async function writeSettings(
  store: Database,
  input: SettingsInput,
  now: Date,
) {
  const supportContact =
    input.supportContact === null
      ? null
      : normalizeSupportContact(input.supportContact);
  if (
    supportContact === undefined ||
    (input.budget !== null && Number(input.budget) <= 0)
  )
    return "invalid";
  const { revision, ...values } = input;
  const data = { ...values, supportContact, revision: revision + 1 };
  return store.$transaction(async (tx) => {
    const changed =
      revision === 0
        ? await tx.whatsAppOperationalSettings.createMany({
            data: { ...data, id: 1 },
            skipDuplicates: true,
          })
        : await tx.whatsAppOperationalSettings.updateMany({
            where: { id: 1, revision },
            data,
          });
    if (changed.count !== 1) return "conflict";
    await tx.whatsAppAdminAudit.createMany({
      data: {
        id: randomUUID(),
        actor: adminActor,
        action: "settings.update",
        target: String(data.revision),
        occurredAt: now,
      },
    });
    return "ok";
  });
}

export async function writeRate(
  store: Database,
  input: {
    currency: string;
    category: string;
    effectiveFrom: string;
    unitAmount: string;
  },
  now: Date,
) {
  const effectiveFrom = startOfDay(input.effectiveFrom);
  if (
    !Number.isFinite(+effectiveFrom) ||
    localDay(effectiveFrom) !== input.effectiveFrom ||
    Number(input.unitAmount) <= 0
  )
    return "invalid";
  return store.$transaction(async (tx) => {
    const id = randomUUID();
    const result = await tx.whatsAppPricingRate.createMany({
      data: { ...input, id, market: "BR", effectiveFrom },
      skipDuplicates: true,
    });
    if (result.count !== 1) return "conflict";
    await tx.whatsAppAdminAudit.createMany({
      data: {
        id: randomUUID(),
        actor: adminActor,
        action: "pricing.create",
        target: id,
        occurredAt: now,
      },
    });
    return "ok";
  });
}
