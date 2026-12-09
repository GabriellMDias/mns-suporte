import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { WhatsAppAdminConfig } from "../../../config.js";
import type { Database } from "../../../database.js";
import { coreErrors, errorResponder } from "../../../errors.js";
import type { createGlpiClient } from "../../../integrations/glpi/client.js";
import type { AppInstance } from "../../../module.js";
import { currentTraceId } from "../../../request-context.js";
import type { createWhatsAppMediaReader } from "../graph-media.js";
import { admin, adminErrors } from "./contracts.js";
import type { OperationalEvidence } from "./evidence.js";
import {
  financials,
  overview,
  queues,
  readWorkers,
  reportPeriod,
} from "./overview.js";
import {
  messageContent,
  messages,
  reconcileTicket,
  readSettings,
  submissions,
  supportAttachment,
  supportDetail,
  supportExport,
  supportSessions,
  writeRate,
  writeSettings,
  type ReadUserEmails,
} from "./records.js";
import { adminActor, type AdminSession } from "./session.js";

const respond = errorResponder({ ...coreErrors, ...adminErrors });
export function adminFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  code: Parameters<typeof respond>[0],
) {
  const failure = respond(code, request.id, currentTraceId());
  return reply.code(failure.status).send(failure.body);
}

export function registerAdmin(
  app: AppInstance,
  store: Database,
  sessions: AdminSession,
  options: {
    phone: string;
    config?: WhatsAppAdminConfig;
    evidence: OperationalEvidence;
    supportContact?: string;
    readUserEmails?: ReadUserEmails;
    readAttachment?: ReturnType<typeof createWhatsAppMediaReader>;
    verifyTicket?: ReturnType<
      typeof createGlpiClient
    >["verifyTicketDraftReference"];
  },
) {
  const { phone, config, evidence, readAttachment, readUserEmails } = options;
  let downloading = false;
  const auditSupportAccess = (
    action: "support.export" | "support.attachment.download",
    target: string,
  ) =>
    store.whatsAppAdminAudit.createMany({
      data: {
        id: randomUUID(),
        actor: adminActor,
        action,
        target,
        occurredAt: new Date(),
      },
    });
  const settings = () => readSettings(store, options.supportContact ?? null);
  void app.register((instance, _options, done) => {
    const routes = instance.withTypeProvider<TypeBoxTypeProvider>();
    routes.addHook("onRequest", async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!sessions.configured)
        return adminFailure(request, reply, "SERVICE_UNAVAILABLE");
      if (request.method !== "GET" && !sessions.trustedOrigin(request))
        return adminFailure(request, reply, "ADMIN_ORIGIN_FORBIDDEN");
      if (
        request.method === "POST" &&
        request.routeOptions.url === admin.login.url
      )
        return;
      if (!(await sessions.verify(request)))
        return adminFailure(request, reply, "AUTHENTICATION_REQUIRED");
    });
    routes.post(
      admin.login.url,
      { schema: admin.login.schema, bodyLimit: 4096 },
      async (request, reply) => {
        const result = await sessions.login(
          request,
          reply,
          request.body.username,
          request.body.password,
        );
        if (result === "limited")
          return adminFailure(request, reply, "RATE_LIMITED");
        if (!result)
          return adminFailure(request, reply, "AUTHENTICATION_REQUIRED");
        return result;
      },
    );
    routes.get(
      admin.current.url,
      { schema: admin.current.schema },
      async (request, reply) =>
        (await sessions.current(request)) ??
        adminFailure(request, reply, "AUTHENTICATION_REQUIRED"),
    );
    routes.delete(
      admin.logout.url,
      { schema: admin.logout.schema },
      async (request, reply) => {
        await sessions.logout(request, reply);
        return { ok: true };
      },
    );
    routes.get(
      admin.dashboard.url,
      { schema: admin.dashboard.schema },
      async (request, reply) => {
        const now = new Date();
        const period = reportPeriod(request.query, now);
        return period
          ? overview(store, phone, period, evidence, now)
          : adminFailure(request, reply, "VALIDATION_FAILED");
      },
    );
    routes.get(
      admin.sessions.url,
      { schema: admin.sessions.schema },
      async (request) =>
        supportSessions(
          store,
          phone,
          request.query,
          new Date(),
          readUserEmails,
        ),
    );
    routes.get(
      admin.detail.url,
      { schema: admin.detail.schema },
      async (request, reply) =>
        (await supportDetail(
          store,
          phone,
          request.params.id,
          request.query.page,
          new Date(),
          config?.glpiTicketUrl,
          readUserEmails,
        )) ?? adminFailure(request, reply, "RESOURCE_NOT_FOUND"),
    );
    routes.post(
      admin.export.url,
      { schema: admin.export.schema },
      async (request, reply) => {
        const { id } = request.params;
        const result = await supportExport(store, phone, id, new Date());
        if (!result) return adminFailure(request, reply, "RESOURCE_NOT_FOUND");
        await auditSupportAccess("support.export", id);
        return result;
      },
    );
    routes.post(
      admin.attachment.url,
      { schema: admin.attachment.schema },
      async (request, reply) => {
        if (!readAttachment)
          return adminFailure(request, reply, "SERVICE_UNAVAILABLE");
        const { id, messageId } = request.params;
        const mediaId = await supportAttachment(
          store,
          phone,
          id,
          messageId,
          new Date(),
        );
        if (!mediaId) return adminFailure(request, reply, "RESOURCE_NOT_FOUND");
        if (downloading) return adminFailure(request, reply, "RATE_LIMITED");
        downloading = true;
        let streaming = false;
        const release = () => {
          reply.raw.off("finish", release);
          reply.raw.off("close", release);
          downloading = false;
        };
        try {
          reply.raw.setTimeout(35_000);
          const result = await readAttachment(mediaId, request.signal);
          if (result.kind !== "downloaded")
            return adminFailure(
              request,
              reply,
              result.kind === "unsupported"
                ? "RESOURCE_NOT_FOUND"
                : "SERVICE_UNAVAILABLE",
            );
          await auditSupportAccess(
            "support.attachment.download",
            id + ":" + messageId,
          );
          if (request.signal.aborted || reply.raw.destroyed) return reply;
          reply.raw.once("finish", release);
          reply.raw.once("close", release);
          const binaryReply: FastifyReply = reply;
          binaryReply
            .type("application/octet-stream")
            .header(
              "Content-Disposition",
              'attachment; filename="anexo-' +
                messageId.slice(0, 8) +
                "." +
                result.extension +
                '"',
            )
            .header("Content-Length", result.file.size)
            .header("X-Content-Type-Options", "nosniff")
            .send(Readable.from(result.file.stream()));
          streaming = true;
          return binaryReply;
        } finally {
          if (!streaming) release();
        }
      },
    );
    routes.get(
      admin.messages.url,
      { schema: admin.messages.schema },
      async (request, reply) => {
        const period = reportPeriod(request.query);
        return period
          ? messages(store, phone, request.query, period, readUserEmails)
          : adminFailure(request, reply, "VALIDATION_FAILED");
      },
    );
    routes.get(
      admin.messageContent.url,
      { schema: admin.messageContent.schema },
      async (request, reply) =>
        (await messageContent(store, phone, request.params.id, new Date())) ??
        adminFailure(request, reply, "RESOURCE_NOT_FOUND"),
    );
    routes.get(
      admin.submissions.url,
      { schema: admin.submissions.schema },
      async (request) =>
        submissions(store, phone, request.query, config?.glpiTicketUrl),
    );
    routes.post(
      admin.reconcile.url,
      { schema: admin.reconcile.schema },
      async (request, reply) => {
        if (!options.verifyTicket)
          return adminFailure(request, reply, "SERVICE_UNAVAILABLE");
        const result = await reconcileTicket(
          store,
          phone,
          request.params.id,
          request.body.ticketId,
          options.verifyTicket,
          config?.glpiTicketUrl,
        );
        if (result === "missing")
          return adminFailure(request, reply, "RESOURCE_NOT_FOUND");
        if (result === "conflict")
          return adminFailure(request, reply, "ADMIN_CONFLICT");
        if (result === "unavailable")
          return adminFailure(request, reply, "SERVICE_UNAVAILABLE");
        return result;
      },
    );
    routes.get(admin.queues.url, { schema: admin.queues.schema }, async () => {
      const now = new Date();
      return {
        queues: await queues(store, phone, now),
        workers: readWorkers(evidence, now),
      };
    });
    routes.get(
      admin.costs.url,
      { schema: admin.costs.schema },
      async (request, reply) => {
        const now = new Date();
        const period = reportPeriod(request.query, now);
        return period
          ? financials(store, phone, period, now)
          : adminFailure(request, reply, "VALIDATION_FAILED");
      },
    );
    routes.get(admin.settings.url, { schema: admin.settings.schema }, settings);
    routes.put(
      admin.update.url,
      { schema: admin.update.schema },
      async (request, reply) => {
        const outcome = await writeSettings(store, request.body, new Date());
        if (outcome === "ok") return settings();
        return adminFailure(
          request,
          reply,
          outcome === "conflict" ? "ADMIN_CONFLICT" : "VALIDATION_FAILED",
        );
      },
    );
    routes.post(
      admin.rate.url,
      { schema: admin.rate.schema },
      async (request, reply) => {
        const outcome = await writeRate(store, request.body, new Date());
        if (outcome === "ok") return settings();
        return adminFailure(
          request,
          reply,
          outcome === "conflict" ? "ADMIN_CONFLICT" : "VALIDATION_FAILED",
        );
      },
    );
    done();
  });
}
