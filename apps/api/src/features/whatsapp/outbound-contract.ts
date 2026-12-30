import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const replyText = Type.String({ minLength: 1, maxLength: 4096 });
export const detailedClosureTemplateName = "mns_chamado_encerrado_v2";
export const personalizedClosureTemplateName = "mns_chamado_encerrado_v3";
export const publicReplyTemplateName = "mns_chamado_nova_resposta_v1";
const replyButton = Type.Object(
  {
    id: Type.String({ pattern: "^[A-Za-z0-9_.:-]{1,256}$" }),
    title: Type.String({ minLength: 1, maxLength: 20 }),
  },
  { additionalProperties: false },
);

export const providerIdentifier = Type.String({
  pattern: "^[A-Za-z0-9_.=:~+/\\-]{1,512}$",
});
export const deliveryIdSchema = Type.String({
  pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$",
});

const recipientSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("phone"),
      value: Type.String({ pattern: "^[1-9][0-9]{5,14}$" }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal("business_id"), value: providerIdentifier },
    { additionalProperties: false },
  ),
]);
const glpiIdentifier = Type.Integer({
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
});

const payloadSchema = Type.Object(
  {
    recipient: recipientSchema,
    content: Type.Union([
      Type.Object(
        { type: Type.Literal("text"), body: replyText },
        { additionalProperties: false },
      ),
      Type.Object(
        {
          type: Type.Literal("buttons"),
          body: Type.String({ minLength: 1, maxLength: 1024 }),
          buttons: Type.Array(replyButton, { minItems: 1, maxItems: 3 }),
        },
        { additionalProperties: false },
      ),
    ]),
    requiredGlpiUserId: Type.Optional(glpiIdentifier),
    closure: Type.Optional(
      Type.Object(
        {
          consentId: Type.Optional(deliveryIdSchema),
          directoryClosedAt: Type.Optional(
            Type.String({
              pattern:
                "^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$",
            }),
          ),
          fallbackPhones: Type.Optional(
            Type.Array(Type.String({ pattern: "^[1-9][0-9]{5,14}$" }), {
              maxItems: 2,
              uniqueItems: true,
            }),
          ),
          failedDeliveryId: Type.Optional(deliveryIdSchema),
          ticketId: glpiIdentifier,
          details: Type.Optional(
            Type.Object(
              {
                closedBy: Type.Optional(
                  Type.String({ minLength: 1, maxLength: 60 }),
                ),
                firstName: Type.Optional(
                  Type.String({ minLength: 1, maxLength: 60 }),
                ),
                title: Type.String({ minLength: 1, maxLength: 200 }),
                solution: Type.String({ minLength: 1, maxLength: 3000 }),
              },
              { additionalProperties: false },
            ),
          ),
          followupNotice: Type.Optional(
            Type.Object(
              {
                greeting: Type.String({ minLength: 1, maxLength: 61 }),
                title: Type.String({ minLength: 1, maxLength: 160 }),
              },
              { additionalProperties: false },
            ),
          ),
          event: Type.Optional(
            Type.Union([Type.Literal("status"), Type.Literal("followup")]),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export type OutboundPayload = Static<typeof payloadSchema>;
export type WhatsAppRecipient = OutboundPayload["recipient"];

export function readRecipient(value: unknown): WhatsAppRecipient | undefined {
  return Value.Check(recipientSchema, value) ? value : undefined;
}

export function recipientIdentity(
  businessPhoneId: string,
  recipient: WhatsAppRecipient,
) {
  return {
    businessPhoneId,
    ...(recipient.kind === "business_id"
      ? { senderBusinessId: recipient.value }
      : { senderBusinessId: null, senderPhone: recipient.value }),
  };
}

export function isOutboundPayload(
  payload: unknown,
): payload is OutboundPayload {
  if (!Value.Check(payloadSchema, payload)) return false;
  if (
    payload.closure &&
    (!payload.requiredGlpiUserId || payload.content.type !== "text")
  )
    return false;
  if (payload.closure) {
    const {
      consentId,
      directoryClosedAt,
      details,
      event,
      followupNotice,
      fallbackPhones,
      failedDeliveryId,
    } = payload.closure;
    if (followupNotice && (event !== "followup" || details)) return false;
    if (directoryClosedAt !== undefined) {
      if (
        consentId ||
        event ||
        !details ||
        payload.recipient.kind !== "phone" ||
        fallbackPhones?.includes(payload.recipient.value)
      )
        return false;
    } else if (!consentId || fallbackPhones || failedDeliveryId) return false;
  }
  const validText = (text: string) =>
    Boolean(text.trim()) && text.isWellFormed() && !text.includes("\u0000");
  if (!validText(payload.content.body)) return false;
  if (payload.content.type === "text") return true;
  const { buttons } = payload.content;
  return (
    buttons.every(({ title }) => validText(title) && title === title.trim()) &&
    new Set(buttons.map(({ id }) => id)).size === buttons.length &&
    new Set(buttons.map(({ title }) => title)).size === buttons.length
  );
}
