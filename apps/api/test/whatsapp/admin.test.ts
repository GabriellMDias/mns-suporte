import { randomUUID, scryptSync, createHash, createHmac } from "node:crypto";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { withMigratedDatabase } from "../../scripts/migrated-database.js";
import { createApp } from "../../src/app.js";
import { createDatabase } from "../../src/database.js";
import { createOperationalEvidence } from "../../src/features/whatsapp/admin/evidence.js";
import { localDay } from "../../src/features/whatsapp/admin/overview.js";
import { registerAdmin } from "../../src/features/whatsapp/admin/routes.js";
import { createAdminSession } from "../../src/features/whatsapp/admin/session.js";
import { routeConversation } from "../../src/features/whatsapp/conversation.js";
import { activateModules } from "../../src/module.js";
import { apiModules } from "../../src/modules.js";

const phone = "10110";
const username =
  "ti+" + "local".repeat(10) + "@suporte.administrativo.example.test";
const password = "012345";
const appSecret = "synthetic-app-secret-for-webhook";
const salt = Buffer.alloc(32, 1);
const adminConfig = {
  username,
  passwordHash:
    "scrypt:" +
    salt.toString("hex") +
    ":" +
    scryptSync(password, salt, 64).toString("hex"),
  origin: "https://mns.example.test",
  sessionSecret: "1".repeat(64),
};
const logger = pino({ enabled: false });

it("protects the console, persists and expires sessions, and classifies delivered intents once", async () => {
  await withMigratedDatabase(async (url, adminUrl) => {
    const store = createDatabase(url);
    const owner = createDatabase(adminUrl);
    const app = createApp(logger, undefined, {
      modules: activateModules(
        apiModules,
        {
          database: store,
          whatsappAdmin: adminConfig,
          whatsappWebhook: {
            phoneNumberId: phone,
            appSecret,
            verifyToken: "synthetic-verify-token",
          },
        },
        "test",
      ),
    }).app;
    try {
      expect((await app.inject("/admin/overview")).statusCode).toBe(401);
      const payload = { username, password };
      const shortPassword = await app.inject({
        method: "POST",
        url: "/admin/session",
        headers: { origin: adminConfig.origin },
        payload: { username, password: "12345" },
      });
      expect(shortPassword.statusCode).toBe(400);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/admin/session",
            payload,
            headers: { origin: "https://other.example.test" },
          })
        ).statusCode,
      ).toBe(403);
      const login = await app.inject({
        method: "POST",
        url: "/admin/session",
        payload,
        headers: { origin: adminConfig.origin },
      });
      expect(login.statusCode).toBe(200);
      const setCookie = String(login.headers["set-cookie"]);
      expect(setCookie).toMatch(
        /__Host-mns-admin=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure/,
      );
      const cookie = setCookie.split(";")[0];
      const headers = { cookie, origin: adminConfig.origin };
      expect(
        (
          await app.inject({ url: "/admin/session", headers: { cookie } })
        ).json(),
      ).toMatchObject({ username });
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/admin/settings",
            headers: { cookie },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
      const settings = {
        supportContact: "suporte@example.test",
        currency: "BRL",
        budget: "100.00",
        intakeEnabled: false,
        guidanceEnabled: false,
        revision: 0,
      };
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/admin/settings",
            headers,
            payload: settings,
          })
        ).json(),
      ).toMatchObject({ revision: 1, intakeEnabled: false });
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/admin/settings",
            headers,
            payload: settings,
          })
        ).statusCode,
      ).toBe(409);
      const now = new Date();
      const day = localDay(now);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/admin/pricing-rates",
            headers,
            payload: {
              currency: "BRL",
              category: "service",
              unitAmount: "0.012345",
              effectiveFrom: day,
            },
          })
        ).statusCode,
      ).toBe(200);
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      for (const id of ids)
        await store.whatsAppOutboundMessage.create({
          data: {
            id,
            businessPhoneId: phone,
            expiresAt: new Date(+now + 60_000),
            state: "SENDING",
            attempts: 1,
            payload: {
              recipient: { kind: "phone", value: "5511991234567" },
              content: { type: "text", body: "Synthetic" },
            },
          },
        });
      for (const status of ["read", "delivered", "delivered"]) {
        const payload = JSON.stringify({
          object: "whatsapp_business_account",
          entry: [
            {
              changes: [
                {
                  field: "messages",
                  value: {
                    messaging_product: "whatsapp",
                    metadata: { phone_number_id: phone },
                    statuses: ids.map((id, index) => ({
                      id: "wamid.synthetic-" + index,
                      recipient_id: "5511991234567",
                      biz_opaque_callback_data: id,
                      status,
                      timestamp: String(Math.floor(+now / 1000)),
                      ...(index < 2
                        ? {
                            pricing: {
                              pricing_model: "PMP",
                              billable: index === 0,
                              type:
                                index === 0
                                  ? "regular"
                                  : "free_customer_service",
                              category: "service",
                            },
                          }
                        : {}),
                    })),
                  },
                },
              ],
            },
          ],
        });
        const signature = createHmac("sha256", appSecret)
          .update(payload)
          .digest("hex");
        const webhook = await app.inject({
          method: "POST",
          url: "/webhooks/whatsapp",
          payload,
          headers: {
            "x-hub-signature-256": "sha256=" + signature,
            "content-type": "application/json",
          },
        });
        expect(webhook.statusCode).toBeLessThan(300);
      }
      const costs = await app.inject({
        url: "/admin/costs?from=" + day + "&to=" + day,
        headers,
      });
      expect(costs.statusCode, costs.body).toBe(200);
      expect(costs.json()).toMatchObject({
        delivered: 3,
        free: 1,
        billable: 1,
        unknown: 1,
        unpriced: 0,
        total: "0.012345",
        official: null,
        forecast: null,
      });
      await owner.whatsAppOutboundMessage.update({
        where: { id: ids[0] },
        data: {
          pricing: {
            billable: false,
            pricing_model: "PMP",
            category: "service",
            type: "free_customer_service",
            market: "BR",
          },
        },
      });
      const partial = await app.inject({
        url: "/admin/costs?from=" + day + "&to=" + day,
        headers,
      });
      expect(partial.json()).toMatchObject({
        free: 2,
        unknown: 1,
        total: null,
      });
      const supportSessionId = randomUUID();
      const scopeKey = "synthetic-multiple-ticket-session";
      await owner.whatsAppSupportSession.create({
        data: {
          id: supportSessionId,
          businessPhoneId: phone,
          scopeKey,
          startedAt: now,
          lastAt: now,
          phase: "menu",
        },
      });
      await owner.whatsAppTicketSubmission.createMany({
        data: [801n, 802n].map((ticketId, index) => ({
          draftId: randomUUID(),
          businessPhoneId: phone,
          scopeKey,
          requesterId: 40,
          supportSessionId,
          ticketId,
          replyExpiresAt: now,
          mediaIds: [],
          attachmentCount: 0,
          state: "COMPLETED",
          availableAt: now,
          updatedAt: now,
          openedAt: new Date(now.getTime() + index),
        })),
      });
      for (const [index, id] of ids.entries()) {
        await owner.whatsAppOutboundMessage.update({
          where: { id },
          data: {
            supportSessionId,
            ticketId: index < 2 ? BigInt(801 + index) : null,
          },
        });
      }
      const allMessages = await app.inject({
        url: "/admin/messages?from=" + day + "&to=" + day,
        headers,
      });
      expect(allMessages.statusCode).toBe(200);
      expect(allMessages.json<{ items: unknown[] }>().items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: ids[0], ticketId: 801 }),
          expect.objectContaining({ id: ids[1], ticketId: 802 }),
          expect.objectContaining({ id: ids[2], ticketId: null }),
        ]),
      );
      const filtered = await app.inject({
        url: "/admin/messages?ticketId=801&from=" + day + "&to=" + day,
        headers,
      });
      expect(filtered.json()).toMatchObject({
        items: [{ id: ids[0], ticketId: 801 }],
      });
      for (const url of [
        "/admin/overview",
        "/admin/messages",
        "/admin/queues",
        "/admin/support-sessions",
        "/admin/submissions",
      ]) {
        const response = await app.inject({ url, headers });
        expect(response.statusCode, response.body).toBe(200);
      }
      expect(await owner.whatsAppAdminAudit.count()).toBe(2);
      expect(
        (await app.inject({ method: "DELETE", url: "/admin/session", headers }))
          .statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ url: "/admin/session", headers })).statusCode,
      ).toBe(401);
      const fresh = await app.inject({
        method: "POST",
        url: "/admin/session",
        headers,
        payload,
      });
      const freshCookie = String(fresh.headers["set-cookie"]).split(";")[0];
      await owner.whatsAppAdminSession.updateMany({
        data: { expiresAt: new Date(0) },
      });
      expect(
        (
          await app.inject({
            url: "/admin/session",
            headers: { cookie: freshCookie },
          })
        ).statusCode,
      ).toBe(401);
      for (let attempt = 0; attempt < 10; attempt++) {
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/admin/session",
              headers,
              payload: { username: "unknown", password },
            })
          ).statusCode,
        ).toBe(401);
      }
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/admin/session",
            headers,
            payload,
          })
        ).statusCode,
      ).toBe(429);
    } finally {
      await app.close();
      await Promise.all([store.$disconnect(), owner.$disconnect()]);
    }
  });
}, 60000);

it("downloads only retained attachments and exports the protected session across pages", async () => {
  await withMigratedDatabase(async (url, adminUrl) => {
    const store = createDatabase(url);
    const owner = createDatabase(adminUrl);
    const app = createApp(logger).app;
    const now = new Date();
    const expired = new Date(+now - 3 * 86400000);
    const id = randomUUID();
    const otherSession = randomUUID();
    const readAttachment = vi.fn(() =>
      Promise.resolve({
        kind: "downloaded" as const,
        file: new Blob(["%PDF fixture"]),
        extension: "pdf",
      }),
    );
    registerAdmin(app, store, createAdminSession(store, adminConfig), {
      phone,
      evidence: createOperationalEvidence(),
      readAttachment,
    });
    try {
      await owner.whatsAppSupportSession.createMany({
        data: [id, otherSession].map((sessionId) => ({
          id: sessionId,
          businessPhoneId: phone,
          scopeKey: sessionId,
          glpiUserId: 37,
          phoneLastFour: "0100",
          startedAt: expired,
          lastAt: now,
          phase: "menu",
        })),
      });
      const inbound = {
        businessPhoneId: phone,
        senderPhone: "5511990000100",
        supportSessionId: id,
        supportStep: "description",
        occurredAt: now,
        receivedAt: now,
        conversationProcessedAt: now,
      };
      const doc = {
        type: "document",
        mediaId: "12345678",
        filename: "private.pdf",
      };
      await owner.whatsAppInboundMessage.createMany({
        data: [
          ...Array.from({ length: 26 }, (_, index) => ({
            ...inbound,
            messageId: "timeline-" + index,
            receivedAt: new Date(+now - 30000 + index),
            content: { type: "text", body: "Ver relatório" },
          })),
          { ...inbound, messageId: "fixture-document", content: doc },
          {
            ...inbound,
            messageId: "fixture-other",
            supportSessionId: otherSession,
            content: doc,
          },
          {
            ...inbound,
            messageId: "fixture-expired",
            receivedAt: expired,
            conversationProcessedAt: expired,
            content: doc,
          },
          {
            ...inbound,
            messageId: "fixture-code",
            supportStep: "code",
            content: { type: "text", body: "código protegido" },
          },
          {
            ...inbound,
            messageId: "fixture-masked",
            content: {
              type: "text",
              body: "Contato: local@example.test, https://example.test/privado",
            },
          },
        ],
      });
      const key = (value: string) =>
        createHash("md5").update(value).digest("hex");
      const detailUrl = "/admin/support-sessions/" + id;
      const downloadUrl = detailUrl + "/attachments/" + key("fixture-document");
      const exportUrl = detailUrl + "/export";
      const origin = adminConfig.origin;
      const signIn = await app.inject({
        method: "POST",
        url: "/admin/session",
        headers: { origin },
        payload: { username, password },
      });
      const cookie = String(signIn.headers["set-cookie"]).split(";")[0];
      const headers = { origin, cookie };
      const post = (url: string) =>
        app.inject({ method: "POST", url, headers });
      expect(
        (
          await app.inject({
            method: "POST",
            url: downloadUrl,
            headers: { origin },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: exportUrl,
            headers: { cookie },
          })
        ).statusCode,
      ).toBe(403);

      const detail = await app.inject({ url: detailUrl, headers });
      expect(detail.statusCode, detail.body).toBe(200);
      const recent = detail.json<{
        messages: {
          next: boolean;
          items: { id: string; downloadable: boolean }[];
        };
      }>().messages;
      expect(recent.next).toBe(true);
      expect(
        recent.items.find((item) => item.id === key("fixture-document")),
      ).toMatchObject({
        downloadable: true,
      });
      expect(
        (await post(detailUrl + "/attachments/" + key("fixture-other")))
          .statusCode,
      ).toBe(404);
      expect(
        (await post(detailUrl + "/attachments/" + key("fixture-expired")))
          .statusCode,
      ).toBe(404);
      expect(readAttachment).not.toHaveBeenCalled();
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const download = await fetch(address + downloadUrl, {
        method: "POST",
        headers,
      });
      expect(download.status).toBe(200);
      expect(Object.fromEntries(download.headers)).toMatchObject({
        "content-type": "application/octet-stream",
        "content-disposition":
          'attachment; filename="anexo-' +
          key("fixture-document").slice(0, 8) +
          '.pdf"',
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      expect(await download.text()).toBe("%PDF fixture");
      expect(readAttachment).toHaveBeenCalledWith(
        doc.mediaId,
        expect.any(AbortSignal),
      );
      const repeat = await fetch(address + downloadUrl, {
        method: "POST",
        headers,
      });
      expect(repeat.status).toBe(200);
      expect(await repeat.text()).toBe("%PDF fixture");

      const exported = await post(exportUrl);
      expect(exported.statusCode, exported.body).toBe(200);
      const data = exported.json<{
        session: unknown;
        messages: {
          at: string;
          id: string;
          body: string | null;
          step: string;
        }[];
      }>();
      expect(data).toMatchObject({
        version: 1,
        session: { id },
        messagesTruncated: false,
        submissionsTruncated: false,
      });
      expect(
        data.messages.find(({ id }) => id === key("fixture-code")),
      ).toMatchObject({
        step: "code",
        body: null,
      });
      expect(
        data.messages.find(({ id }) => id === key("fixture-masked")),
      ).toMatchObject({
        body: "Contato: [e-mail oculto], [link oculto]",
      });
      expect(data.messages).toHaveLength(30);
      const times = data.messages.map(({ at }) => at);
      expect(times).toEqual([...times].sort());
      expect(data.session).not.toHaveProperty("userId");
      expect(data.session).not.toHaveProperty("phone");
      expect(exported.body).not.toMatch(
        /private\.pdf|12345678|código protegido|local@example\.test/u,
      );
      expect(
        await owner.whatsAppAdminAudit.findMany({ select: { action: true } }),
      ).toEqual(
        expect.arrayContaining([
          { action: "support.attachment.download" },
          { action: "support.export" },
        ]),
      );
    } finally {
      await app.close();
      await Promise.all([store.$disconnect(), owner.$disconnect()]);
    }
  });
}, 60000);

it("reconciles only the proven existing GLPI ticket and preserves idempotency", async () => {
  await withMigratedDatabase(async (url, adminUrl) => {
    const store = createDatabase(url);
    const owner = createDatabase(adminUrl);
    const app = createApp(logger).app;
    const id = randomUUID();
    const verify = vi.fn((): Promise<"matched" | "not_matched"> =>
      Promise.resolve("matched"),
    );
    registerAdmin(app, store, createAdminSession(store, adminConfig), {
      phone,
      evidence: createOperationalEvidence(),
      verifyTicket: verify,
    });
    try {
      await store.whatsAppTicketSubmission.create({
        data: {
          businessPhoneId: phone,
          draftId: id,
          scopeKey: "synthetic",
          requesterId: 40,
          replyExpiresAt: new Date(),
          mediaIds: [],
          attachmentCount: 1,
          state: "UNCERTAIN",
          availableAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const origin = adminConfig.origin;
      const signIn = await app.inject({
        method: "POST",
        url: "/admin/session",
        headers: { origin },
        payload: { username, password },
      });
      const cookie = String(signIn.headers["set-cookie"]).split(";")[0];
      const route = "/admin/submissions/" + id + "/reconcile";
      const request = {
        method: "POST" as const,
        url: route,
        headers: { origin, cookie },
        payload: { ticketId: 190 },
      };
      verify.mockResolvedValueOnce("not_matched");
      expect((await app.inject(request)).statusCode).toBe(409);
      const reconciled = await app.inject(request);
      expect(reconciled.statusCode, reconciled.body).toBe(200);
      expect(reconciled.json()).toMatchObject({
        ticketId: 190,
        state: "COMPLETED",
        attachments: 1,
        attached: 0,
      });
      expect((await app.inject(request)).statusCode).toBe(200);
      expect(verify).toHaveBeenCalledTimes(2);
      expect(await owner.whatsAppAdminAudit.count()).toBe(1);
    } finally {
      await app.close();
      await Promise.all([store.$disconnect(), owner.$disconnect()]);
    }
  });
}, 60000);

it("allows existing drafts to continue while preventing new intake and suggestions", () => {
  const now = new Date();
  const context = {
    now,
    userId: 40,
    supportContact: "suporte@example.test",
    draftId: randomUUID(),
    intakeEnabled: false,
    guidanceEnabled: false,
  };
  const reply = routeConversation(
    { phase: "menu" },
    { type: "text", body: "Abrir chamado" },
    context,
  );
  expect(reply.reply?.body).toMatch(/temporariamente pausada/);
  const active = routeConversation(
    { phase: "menu" },
    { type: "text", body: "Abrir chamado" },
    { ...context, intakeEnabled: true },
  ).state;
  const draft = routeConversation(
    active,
    { type: "text", body: "Preciso de ajuda com a rede" },
    context,
  ).state;
  const after = routeConversation(
    draft,
    { type: "text", body: "Estou sem internet. O Wi-Fi não funciona." },
    context,
  ).state;
  expect(after.draft?.step).toBe("review");
});
