import { Type, type TSchema } from "typebox";
import { defineErrors, errorEnvelopeSchema } from "../../../errors.js";
import type { ApiOperation } from "../../../module.js";
import { deliveryIdSchema } from "../outbound-contract.js";
import { categorySchema } from "./pricing.js";

const nullable = <T extends TSchema>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const count = Type.Integer({ minimum: 0 });
const date = Type.String({ pattern: "^20[2-9][0-9]-[0-9]{2}-[0-9]{2}$" });
const instant = Type.String({ format: "date-time" });
const text = Type.String();
const id = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const paging = {
  page: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
};
const period = { from: Type.Optional(date), to: Type.Optional(date) };
const paged = <T extends TSchema>(item: T) =>
  Type.Object({ items: Type.Array(item), next: Type.Boolean() });
const signedIn = Type.Object({ username: text, expiresAt: instant });
const amount = Type.String({
  pattern: "^(?:0|[1-9][0-9]{0,7})(?:\\.[0-9]{1,6})?$",
});
const purpose = Type.Union([
  Type.Literal("closure"),
  Type.Literal("followup"),
  Type.Literal("reply"),
]);
const outboundState = Type.Union([
  Type.Literal("PENDING"),
  Type.Literal("SENDING"),
  Type.Literal("ACCEPTED"),
  Type.Literal("SENT"),
  Type.Literal("DELIVERED"),
  Type.Literal("READ"),
  Type.Literal("FAILED"),
  Type.Literal("UNCERTAIN"),
  Type.Literal("EXPIRED"),
]);
const submissionState = Type.Union([
  Type.Literal("PENDING"),
  Type.Literal("COMPLETED"),
  Type.Literal("FAILED"),
  Type.Literal("UNCERTAIN"),
]);
const health = Type.Object({
  id: text,
  state: Type.Union([
    Type.Literal("operational"),
    Type.Literal("degraded"),
    Type.Literal("unavailable"),
    Type.Literal("unverified"),
  ]),
  checkedAt: nullable(instant),
});
const daily = Type.Object({
  day: date,
  sessions: count,
  tickets: count,
  inbound: count,
  outbound: count,
  failures: count,
});
const bill = {
  delivered: count,
  free: count,
  billable: count,
  unknown: count,
  unpriced: count,
  total: nullable(text),
};
const contact = {
  userId: nullable(id),
  phone: nullable(text),
  phoneNumber: nullable(Type.String({ pattern: "^[1-9][0-9]{5,14}$" })),
  email: nullable(text),
};
const session = Type.Object({
  id: deliveryIdSchema,
  ...contact,
  startedAt: instant,
  lastAt: instant,
  phase: text,
  active: Type.Boolean(),
  ticketId: nullable(id),
  hasIssue: Type.Boolean(),
});
const submission = Type.Object({
  id: deliveryIdSchema,
  userId: id,
  ticketId: nullable(id),
  ticketUrl: nullable(text),
  state: submissionState,
  attachments: count,
  attached: count,
  uncertainAttachments: count,
  updatedAt: instant,
  sessionId: nullable(deliveryIdSchema),
});
const supportMessage = Type.Object({
  id: text,
  at: instant,
  direction: Type.Union([Type.Literal("inbound"), Type.Literal("outbound")]),
  type: text,
  body: nullable(text),
  state: nullable(outboundState),
  step: nullable(text),
  downloadable: Type.Boolean(),
  ticketId: nullable(id),
});
const supportDraft = nullable(
  Type.Object({
    title: nullable(text),
    description: nullable(text),
    step: text,
    feedback: nullable(text),
    attachments: count,
  }),
);
const message = Type.Object({
  id: deliveryIdSchema,
  ...contact,
  kind: text,
  purpose,
  state: outboundState,
  createdAt: instant,
  updatedAt: instant,
  attempts: count,
  errorCode: nullable(count),
  ticketId: nullable(id),
  sessionId: nullable(deliveryIdSchema),
});
const queue = Type.Object({
  inbound: count,
  pending: count,
  sending: count,
  sendingOverdue: count,
  delayedInbound: count,
  delayedOutbound: count,
  delayedTicket: count,
  failed: count,
  uncertain: count,
  expired: count,
  ticketPending: count,
  ticketFailed: count,
  ticketUncertain: count,
  attachmentIssues: count,
  noticeIssues: count,
});
const settingsFields = {
  supportContact: nullable(Type.String({ maxLength: 400 })),
  budget: nullable(amount),
  currency: Type.Union([Type.Literal("BRL"), Type.Literal("USD")]),
  intakeEnabled: Type.Boolean(),
  guidanceEnabled: Type.Boolean(),
  revision: count,
};
const rateFields = {
  currency: settingsFields.currency,
  category: categorySchema,
  effectiveFrom: date,
  unitAmount: amount,
};
const settings = Type.Object({
  ...settingsFields,
  publicReplyTemplateEnabled: Type.Boolean(),
  environmentContact: nullable(text),
  rates: Type.Array(Type.Object(rateFields)),
});

export const adminErrors = defineErrors({
  ADMIN_ORIGIN_FORBIDDEN: {
    status: 403,
    message: "The administrative request origin is not allowed.",
    category: "authorization",
    retryable: false,
  },
  ADMIN_CONFLICT: {
    status: 409,
    message: "The data changed or this version already exists.",
    category: "conflict",
    retryable: false,
  },
});

const errorResponses = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
  429: errorEnvelopeSchema,
  500: errorEnvelopeSchema,
  503: errorEnvelopeSchema,
};
const errors = [
  "VALIDATION_FAILED",
  "AUTHENTICATION_REQUIRED",
  "ADMIN_ORIGIN_FORBIDDEN",
  "RESOURCE_NOT_FOUND",
  "ADMIN_CONFLICT",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
] as const;
function operation<
  const M extends ApiOperation["method"],
  const P extends string,
  const S extends ApiOperation["schema"],
>(
  method: M,
  path: P,
  operationId: string,
  description: string,
  schema: S,
  authenticated = true,
) {
  return {
    method,
    url: ("/admin/" + path) as `/admin/${P}`,
    operationId,
    description,
    ...(authenticated ? { adminSession: true as const } : {}),
    schema: { ...schema, response: { ...errorResponses, ...schema.response } },
    expectedErrors: errors,
  };
}

export const admin = {
  login: operation(
    "POST",
    "session",
    "adminLogin",
    "Start a browser administrator session.",
    {
      body: Type.Object({
        username: Type.String({ minLength: 1, maxLength: 254 }),
        password: Type.String({ minLength: 6, maxLength: 256 }),
      }),
      response: { 200: signedIn },
    },
    false,
  ),
  current: operation(
    "GET",
    "session",
    "adminSession",
    "Read the current browser administrator session.",
    { response: { 200: signedIn } },
  ),
  logout: operation(
    "DELETE",
    "session",
    "adminLogout",
    "Revoke the browser administrator session.",
    { response: { 200: Type.Object({ ok: Type.Boolean() }) } },
  ),
  dashboard: operation(
    "GET",
    "overview",
    "adminOverview",
    "Read period totals and operational evidence.",
    {
      querystring: Type.Object(period),
      response: {
        200: Type.Object({
          sessions: count,
          collaborators: count,
          tickets: count,
          deliveryRate: nullable(Type.Number()),
          series: Type.Array(daily),
          integrations: Type.Array(health),
          queues: queue,
          cost: Type.Object({ ...bill, currency: settingsFields.currency }),
        }),
      },
    },
  ),
  sessions: operation(
    "GET",
    "support-sessions",
    "adminSupportSessions",
    "Find recorded support sessions.",
    {
      querystring: Type.Object({
        ...paging,
        userId: Type.Optional(id),
        phone: Type.Optional(Type.String({ pattern: "^[0-9]{4}$" })),
        state: Type.Optional(
          Type.Union([
            Type.Literal("active"),
            Type.Literal("closed"),
            Type.Literal("issue"),
          ]),
        ),
        order: Type.Optional(
          Type.Union([Type.Literal("asc"), Type.Literal("desc")]),
        ),
      }),
      response: { 200: paged(session) },
    },
  ),
  detail: operation(
    "GET",
    "support-sessions/:id",
    "adminSupportSession",
    "Read retained support details.",
    {
      params: Type.Object({ id: deliveryIdSchema }),
      querystring: Type.Object(paging),
      response: {
        200: Type.Object({
          session,
          messages: paged(supportMessage),
          draft: supportDraft,
          submissions: Type.Array(submission),
        }),
      },
    },
  ),
  export: operation(
    "POST",
    "support-sessions/:id/export",
    "adminSupportExport",
    "Export retained support details in chronological order.",
    {
      params: Type.Object({ id: deliveryIdSchema }),
      response: {
        200: Type.Object({
          version: Type.Literal(1),
          exportedAt: instant,
          session: Type.Omit(session, [
            "userId",
            "phone",
            "phoneNumber",
            "email",
          ]),
          messages: Type.Array(Type.Omit(supportMessage, ["downloadable"])),
          draft: supportDraft,
          submissions: Type.Array(
            Type.Omit(submission, ["userId", "ticketUrl"]),
          ),
          messagesTruncated: Type.Boolean(),
          submissionsTruncated: Type.Boolean(),
        }),
      },
    },
  ),
  attachment: {
    ...operation(
      "POST",
      "support-sessions/:id/attachments/:messageId",
      "adminSupportAttachment",
      "Download one retained inbound support attachment.",
      {
        params: Type.Object({
          id: deliveryIdSchema,
          messageId: Type.String({ pattern: "^[a-f0-9]{32}$" }),
        }),
        response: { 200: Type.String({ format: "binary" }) },
      },
    ),
    responseContentTypes: { 200: "application/octet-stream" },
  },
  messages: operation(
    "GET",
    "messages",
    "adminMessages",
    "List outbound intents and their delivery evidence.",
    {
      querystring: Type.Object({
        ...period,
        ...paging,
        state: Type.Optional(outboundState),
        purpose: Type.Optional(purpose),
        userId: Type.Optional(id),
        ticketId: Type.Optional(id),
        noticeIssue: Type.Optional(Type.Boolean()),
      }),
      response: { 200: paged(message) },
    },
  ),
  messageContent: operation(
    "GET",
    "messages/:id",
    "adminMessageContent",
    "Read the retained outbound content prepared for a specific WhatsApp operation.",
    {
      params: Type.Object({ id: deliveryIdSchema }),
      response: {
        200: Type.Object({ body: nullable(text), buttons: Type.Array(text) }),
      },
    },
  ),
  submissions: operation(
    "GET",
    "submissions",
    "adminSubmissions",
    "List ticket submission and attachment diagnostics.",
    {
      querystring: Type.Object({
        ...paging,
        state: Type.Optional(submissionState),
        attachments: Type.Optional(Type.Boolean()),
      }),
      response: { 200: paged(submission) },
    },
  ),
  reconcile: operation(
    "POST",
    "submissions/:id/reconcile",
    "adminReconcileTicket",
    "Confirm an existing GLPI ticket by its requester and exact MNS draft reference without creating a ticket.",
    {
      params: Type.Object({ id: deliveryIdSchema }),
      body: Type.Object({ ticketId: id }),
      response: { 200: submission },
    },
  ),
  queues: operation(
    "GET",
    "queues",
    "adminQueues",
    "Read inbox, outbound and submission backlogs.",
    {
      response: {
        200: Type.Object({ queues: queue, workers: Type.Array(health) }),
      },
    },
  ),
  costs: operation(
    "GET",
    "costs",
    "adminCosts",
    "Estimate charges from delivered statuses and configured rates.",
    {
      querystring: Type.Object(period),
      response: {
        200: Type.Object({
          ...bill,
          currency: settingsFields.currency,
          official: Type.Null(),
          budget: nullable(text),
          forecast: nullable(text),
          monthTotal: nullable(text),
          budgetPercent: nullable(Type.Number()),
          perSession: nullable(text),
          perTicket: nullable(text),
          categories: Type.Array(Type.Object({ category: text, ...bill })),
          daily: Type.Array(Type.Object({ period: date, ...bill })),
          monthly: Type.Array(Type.Object({ period: text, ...bill })),
        }),
      },
    },
  ),
  settings: operation(
    "GET",
    "settings",
    "adminSettings",
    "Read effective operational configuration and rate versions.",
    { response: { 200: settings } },
  ),
  update: operation(
    "PUT",
    "settings",
    "adminUpdateSettings",
    "Update runtime settings using a revision check.",
    {
      body: Type.Object({
        ...settingsFields,
        publicReplyTemplateEnabled: Type.Optional(Type.Boolean()),
      }),
      response: { 200: settings },
    },
  ),
  rate: operation(
    "POST",
    "pricing-rates",
    "adminAddRate",
    "Add an immutable Brazil rate version.",
    { body: Type.Object(rateFields), response: { 200: settings } },
  ),
} as const;
