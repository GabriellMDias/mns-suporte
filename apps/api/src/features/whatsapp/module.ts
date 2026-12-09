import { admin, adminErrors } from "./admin/contracts.js";
import { createOperationalEvidence } from "./admin/evidence.js";
import { registerAdmin } from "./admin/routes.js";
import { createAdminSession } from "./admin/session.js";
import type { ApiModule } from "../../module.js";
import { createGlpiClient } from "../../integrations/glpi/client.js";
import {
  createVerificationMailer,
  VerificationMailUnconfirmedError,
} from "../../integrations/mail/verification.js";
import { webhookErrors, webhookOperations } from "./contracts.js";
import { createClosureWorker } from "./closure-worker.js";
import { createDirectoryClosureWorker } from "./directory-closure-worker.js";
import { createConversationProcessor } from "./conversation-processor.js";
import { registerWhatsAppDispatchWorker } from "./dispatch-worker.js";
import { createWhatsAppGraphSender } from "./graph-client.js";
import { createWhatsAppMediaReader } from "./graph-media.js";
import {
  identityAdminErrors,
  identityAdminOperations,
  registerIdentityAdministration,
} from "./identity-admin-routes.js";
import {
  mayContainNumericIdentityCode,
  protectIdentityCode,
  scopeOf,
} from "./identity-code.js";
import { createPostgresIdentityRepository } from "./identity-repository.js";
import { createIdentityVerification } from "./identity-service.js";
import {
  applyWhatsAppDeliveryStatuses,
  dispatchNextWhatsAppReply,
} from "./outbox.js";
import { registerWhatsAppWebhook } from "./routes.js";
import { createTicketSubmissionWorker } from "./ticket-submission-worker.js";

export const whatsAppModule: ApiModule = {
  name: "whatsapp",
  tag: "WhatsApp webhook",
  requires: ["database", "whatsappWebhook"],
  operations: [
    ...webhookOperations,
    ...identityAdminOperations,
    ...Object.values(admin),
  ],
  errors: { ...webhookErrors, ...identityAdminErrors, ...adminErrors },
  activate: ({
    database,
    whatsappWebhook,
    whatsappConversation,
    verifier,
    whatsappAdmin,
  }) => {
    const store = database!;
    const config = whatsappWebhook!;
    return {
      name: "whatsapp",
      register(app) {
        const sessions = createAdminSession(store, whatsappAdmin);
        const evidence = createOperationalEvidence();
        const observe = (name: string) => (ok: boolean) =>
          evidence.record("worker:" + name, ok);
        registerIdentityAdministration(app, store, verifier, sessions);
        registerWhatsAppWebhook(app, config, async ({ messages, statuses }) => {
          await store.$transaction(async (transaction) => {
            if (messages.length > 0) {
              // A six-digit number may also be ordinary support text.
              const numericScopes = new Set<string>();
              for (const message of messages) {
                if (
                  message.content.type !== "text" ||
                  !mayContainNumericIdentityCode(message.content.body)
                )
                  continue;
                const scope = scopeOf(message);
                if (scope) numericScopes.add(scope);
              }
              const verifiedScopes = new Set(
                numericScopes.size > 0
                  ? (
                      await transaction.whatsAppVerifiedIdentity.findMany({
                        where: {
                          scopeKey: { in: [...numericScopes] },
                          expiresAt: { gt: new Date() },
                          revokedAt: null,
                        },
                        select: { scopeKey: true },
                      })
                    ).map(({ scopeKey }) => scopeKey)
                  : [],
              );
              await transaction.whatsAppInboundMessage.createMany({
                data: [...messages]
                  .sort((left, right) =>
                    left.messageId.localeCompare(right.messageId, "en"),
                  )
                  .map((message) => ({
                    ...message,
                    content:
                      message.content.type === "text"
                        ? protectIdentityCode(
                            message.content.body,
                            message,
                            config.verificationCodeSecret,
                            verifiedScopes.has(scopeOf(message) ?? ""),
                          )
                        : message.content,
                  })),
                skipDuplicates: true,
              });
            }
            await applyWhatsAppDeliveryStatuses(
              transaction,
              config.phoneNumberId,
              statuses,
            );
          });
          if (messages.length || statuses.length)
            evidence.record("whatsapp", true);
        });
        const glpi =
          whatsappConversation && createGlpiClient(whatsappConversation.glpi);
        registerAdmin(app, store, sessions, {
          phone: config.phoneNumberId,
          config: whatsappAdmin,
          evidence,
          supportContact: whatsappConversation?.supportContact,
          readUserEmails: glpi?.readUserEmails,
          readAttachment: config.outbound
            ? createWhatsAppMediaReader(
                config.phoneNumberId,
                config.outbound,
                fetch,
                {
                  recovery: true,
                },
              )
            : undefined,
          verifyTicket: glpi?.verifyTicketDraftReference,
        });
        if (whatsappConversation && config.outbound && glpi) {
          const sendCode = createVerificationMailer(
            whatsappConversation.identity.smtp,
          );
          const identity = createIdentityVerification(
            createPostgresIdentityRepository(store),
            whatsappConversation.identity,
            async (email) => {
              const result = await glpi.findActiveUserByEmail(email);
              evidence.record("glpi", result.kind !== "unavailable");
              return result;
            },
            async (recipient, code) => {
              try {
                await sendCode(recipient, code);
                evidence.record("smtp", true);
              } catch (error) {
                evidence.record("smtp", false);
                if (!(error instanceof VerificationMailUnconfirmedError))
                  throw error;
                app.log.warn("whatsapp_verification_mail_unconfirmed");
              }
            },
            undefined,
            glpi.isUniqueActiveUserPhone,
            async (phone, userId) => {
              try {
                const result = await glpi.syncVerifiedUserPhone(phone, userId);
                if (result === "unavailable" || result === "needs_review")
                  app.log.warn(
                    { outcome: result },
                    "whatsapp_glpi_phone_sync_incomplete",
                  );
                return result;
              } catch {
                app.log.warn("whatsapp_glpi_phone_sync_incomplete");
                return "unavailable";
              }
            },
            glpi.findActiveUserByPhone,
          );
          const conversationOptions = {
            businessPhoneId: config.phoneNumberId,
            supportContact: whatsappConversation.supportContact,
          };
          registerWhatsAppDispatchWorker(
            app,
            createConversationProcessor(
              store,
              {
                ...conversationOptions,
                readOwnedTickets: async (...args) => {
                  const result = await glpi.readOwnedTickets(...args);
                  evidence.record("glpi", result.kind !== "unavailable");
                  return result;
                },
                readUserFirstName: glpi.readUserFirstName,
              },
              identity,
            ),
            "whatsapp_conversation_unavailable",
            observe("inbox"),
          );
          registerWhatsAppDispatchWorker(
            app,
            createTicketSubmissionWorker(
              store,
              conversationOptions,
              glpi,
              createWhatsAppMediaReader(config.phoneNumberId, config.outbound),
            ),
            "whatsapp_ticket_submission_unavailable",
            observe("tickets"),
          );
          registerWhatsAppDispatchWorker(
            app,
            createClosureWorker(
              store,
              {
                businessPhoneId: config.phoneNumberId,
                templateConfigured: !!config.outbound.closureTemplateName,
                readUserFirstName: glpi.readUserFirstName,
                readClosurePhone: config.outbound.closureTemplateName
                  ? glpi.readClosurePhone
                  : undefined,
              },
              glpi.readOwnedTickets,
              undefined,
              glpi.readTicketActivity,
            ),
            "whatsapp_closure_unavailable",
            observe("closures"),
          );
          if (config.outbound.closureTemplateName)
            registerWhatsAppDispatchWorker(
              app,
              createDirectoryClosureWorker(store, config.phoneNumberId, glpi),
              "whatsapp_directory_closure_unavailable",
              observe("directory"),
            );
        }
        if (config.outbound) {
          const send = createWhatsAppGraphSender(
            config.phoneNumberId,
            config.outbound,
          );
          registerWhatsAppDispatchWorker(
            app,
            (signal) =>
              dispatchNextWhatsAppReply(
                store,
                config.phoneNumberId,
                async (...args) => {
                  const result = await send(...args);
                  if (result.kind === "accepted")
                    evidence.record("whatsapp", true);
                  return result;
                },
                signal,
                undefined,
                glpi?.authorizeClosurePhone,
              ),
            undefined,
            observe("dispatch"),
          );
        }
      },
    };
  },
};
