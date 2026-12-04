import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { WhatsAppAdminConfig } from "../../../config.js";
import type { Database } from "../../../database.js";
import { coreErrors, errorResponder } from "../../../errors.js";
import type { createGlpiClient } from "../../../integrations/glpi/client.js";
import type { AppInstance } from "../../../module.js";
import { currentTraceId } from "../../../request-context.js";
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
  messages,
  reconcileTicket,
  readSettings,
  submissions,
  supportDetail,
  supportSessions,
  writeRate,
  writeSettings,
} from "./records.js";
import type { AdminSession } from "./session.js";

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
    verifyTicket?: ReturnType<
      typeof createGlpiClient
    >["verifyTicketDraftReference"];
  },
) {
  const { phone, config, evidence } = options;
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
        supportSessions(store, phone, request.query, new Date()),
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
        )) ?? adminFailure(request, reply, "RESOURCE_NOT_FOUND"),
    );
    routes.get(
      admin.messages.url,
      { schema: admin.messages.schema },
      async (request, reply) => {
        const period = reportPeriod(request.query);
        return period
          ? messages(store, phone, request.query, period)
          : adminFailure(request, reply, "VALIDATION_FAILED");
      },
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
