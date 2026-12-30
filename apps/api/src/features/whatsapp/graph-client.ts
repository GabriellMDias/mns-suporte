import { Type } from "typebox";
import { Value } from "typebox/value";
import type { WhatsAppOutboundConfig } from "../../config.js";
import {
  detailedClosureTemplateName,
  personalizedClosureTemplateName,
  publicReplyTemplateName,
  providerIdentifier,
  type OutboundPayload,
} from "./outbound-contract.js";

function templateText(value: string, limit: number, fallback: string): string {
  const compact = value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  if (!compact) return fallback;
  return compact.length > limit
    ? compact
        .slice(0, limit - 1)
        .toWellFormed()
        .trimEnd() + "…"
    : compact.toWellFormed();
}

export type SendOutcome =
  | { kind: "accepted"; messageId: string }
  | { kind: "throttled"; code: number; retryAfterMs: number }
  | { kind: "rejected"; code: number }
  | { kind: "expired" }
  | { kind: "uncertain" };

export type SendReply = (
  id: string,
  payload: OutboundPayload,
  signal: AbortSignal,
  customerWindowEndsAt?: Date,
) => Promise<SendOutcome>;

const successSchema = Type.Object({
  messages: Type.Array(Type.Object({ id: providerIdentifier }), {
    minItems: 1,
    maxItems: 1,
  }),
});
const errorSchema = Type.Object({
  error: Type.Object({
    code: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
  }),
});
// Explicit rate-limit rejections identify requests that Meta did not accept.
const throttleCodes = new Set([4, 130429, 131056]);

function retryAfter(header: string | null): number {
  if (!header) return 0;
  if (/^[0-9]+$/.test(header))
    return Math.min(2_147_483_647, Number(header) * 1000);
  const when = Date.parse(header);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : 0;
}

function messageRequest(
  id: string,
  payload: OutboundPayload,
  templateName?: string,
) {
  const { recipient, content } = payload;
  const personalized = templateName === personalizedClosureTemplateName;
  const firstName = payload.closure?.details?.firstName;
  const closedBy = payload.closure?.details?.closedBy;
  const attribution = closedBy ? ` (Fechado por: ${closedBy})` : "";
  const publicReply = payload.closure?.followupNotice;
  const address =
    recipient.kind === "phone"
      ? { to: recipient.value }
      : { recipient: recipient.value };
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    ...address,
    biz_opaque_callback_data: id,
    ...(payload.closure && templateName
      ? {
          type: "template",
          template: {
            name: templateName,
            language: { code: "pt_BR" },
            components: [
              {
                type: "body",
                parameters: publicReply
                  ? [
                      publicReply.greeting,
                      String(payload.closure.ticketId),
                      publicReply.title,
                    ].map((text) => ({ type: "text", text }))
                  : [
                      ...(personalized
                        ? [
                            {
                              type: "text",
                              text: firstName ? `${firstName}!` : "tudo bem?",
                            },
                          ]
                        : []),
                      { type: "text", text: String(payload.closure.ticketId) },
                      ...(personalized ||
                      templateName === detailedClosureTemplateName
                        ? [
                            {
                              type: "text",
                              text: templateText(
                                payload.closure.details?.title ?? "",
                                160,
                                "Título indisponível",
                              ),
                            },
                            {
                              type: "text",
                              text:
                                templateText(
                                  payload.closure.details?.solution ?? "",
                                  650 - attribution.length,
                                  "Solução indisponível neste aviso.",
                                ) + attribution,
                            },
                          ]
                        : []),
                    ],
              },
            ],
          },
        }
      : content.type === "text"
        ? { type: "text", text: { body: content.body, preview_url: false } }
        : {
            type: "interactive",
            interactive: {
              type: "button",
              body: { text: content.body },
              action: {
                buttons: content.buttons.map((reply) => ({
                  type: "reply",
                  reply,
                })),
              },
            },
          }),
  };
}

export function createWhatsAppGraphSender(
  phoneNumberId: string,
  config: WhatsAppOutboundConfig,
  fetchMessage = fetch,
): SendReply {
  const url =
    "https://graph.facebook.com/" +
    config.graphVersion +
    "/" +
    phoneNumberId +
    "/messages";
  return async (id, payload, signal, customerWindowEndsAt) => {
    const closure = payload.closure;
    const windowOpen =
      !!customerWindowEndsAt && customerWindowEndsAt.getTime() > Date.now();
    let templateName: string | undefined;
    if (closure?.followupNotice) {
      if (windowOpen) return { kind: "expired" };
      templateName = publicReplyTemplateName;
    } else if (closure && !windowOpen) {
      if (closure.event || !config.closureTemplateName)
        return { kind: "expired" };
      templateName = config.closureTemplateName;
    }
    try {
      const response = await fetchMessage(url, {
        method: "POST",
        headers: {
          authorization: "Bearer " + config.accessToken,
          "content-type": "application/json",
        },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
        body: JSON.stringify(messageRequest(id, payload, templateName)),
      });
      const body: unknown = await response.json();
      if (response.status === 408) return { kind: "uncertain" };
      if (response.ok && Value.Check(successSchema, body))
        return { kind: "accepted", messageId: body.messages[0].id };
      if (
        response.status >= 400 &&
        response.status < 500 &&
        Value.Check(errorSchema, body)
      ) {
        const { code } = body.error;
        if (throttleCodes.has(code))
          return {
            kind: "throttled",
            code,
            retryAfterMs: retryAfter(response.headers.get("retry-after")),
          };
        return { kind: "rejected", code };
      }
      return { kind: "uncertain" };
    } catch {
      return { kind: "uncertain" };
    }
  };
}
