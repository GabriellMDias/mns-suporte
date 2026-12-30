import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Value } from "typebox/value";
import type { Database } from "../../database.js";
import {
  directoryClosureOptedOut,
  isPublicReplyTemplateEnabled,
  readCustomerWindow,
} from "./closure-preferences.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { WhatsAppOutboundState } from "../../generated/prisma/client.js";
import type { SendReply } from "./graph-client.js";
import { scopeOf } from "./identity-code.js";
import type { DeliveryStatus } from "./inbound.js";
import {
  deliveryIdSchema,
  isOutboundPayload,
  recipientIdentity,
  type OutboundPayload,
} from "./outbound-contract.js";

type OutboxStore = Pick<Database, "whatsAppOutboundMessage">;
const retryLimit = 4;
const undeliverableRecipient = 131026;
const indeterminateAfterMs = 30_000;

export async function enqueueWhatsAppReply(
  store: OutboxStore,
  input: {
    id: string;
    businessPhoneId: string;
    expiresAt: Date;
    payload: OutboundPayload;
    supportSessionId?: string;
    ticketId?: bigint;
  },
  onDuplicate: "validate" | "retain_first" = "validate",
): Promise<void> {
  if (
    !Value.Check(deliveryIdSchema, input.id) ||
    !/^[0-9]{1,20}$/.test(input.businessPhoneId) ||
    !Number.isFinite(input.expiresAt.getTime()) ||
    !isOutboundPayload(input.payload)
  )
    throw new Error("Invalid WhatsApp reply intent");

  const result = await store.whatsAppOutboundMessage.createMany({
    data: input,
    skipDuplicates: true,
  });
  if (result.count === 1 || onDuplicate === "retain_first") return;
  const existing = await store.whatsAppOutboundMessage.findUniqueOrThrow({
    where: { id: input.id },
  });
  if (
    existing.businessPhoneId !== input.businessPhoneId ||
    existing.expiresAt.getTime() !== input.expiresAt.getTime() ||
    existing.ticketId !== (input.ticketId ?? null) ||
    !isDeepStrictEqual(existing.payload, input.payload)
  )
    throw new Error("Conflicting WhatsApp reply intent");
}

async function enqueueClosureFallback(
  store: OutboxStore,
  previous: {
    id: string;
    businessPhoneId: string;
    expiresAt: Date;
    payload: unknown;
  },
  now: Date,
) {
  const { payload } = previous;
  if (
    previous.expiresAt <= now ||
    !isOutboundPayload(payload) ||
    !payload.closure?.directoryClosedAt
  )
    return;
  const [phone, ...fallbackPhones] = payload.closure.fallbackPhones ?? [];
  if (!phone) return;

  await enqueueWhatsAppReply(store, {
    id: randomUUID(),
    businessPhoneId: previous.businessPhoneId,
    expiresAt: previous.expiresAt,
    payload: {
      ...payload,
      recipient: { kind: "phone", value: phone },
      closure: {
        ...payload.closure,
        fallbackPhones,
        failedDeliveryId: previous.id,
      },
    },
  });
}

export async function dispatchNextWhatsAppReply(
  store: OutboxStore &
    Pick<
      Database,
      | "whatsAppVerifiedIdentity"
      | "whatsAppClosurePreference"
      | "whatsAppDirectoryNoticePreference"
      | "whatsAppInboundMessage"
      | "whatsAppOperationalSettings"
      | "$transaction"
    >,
  businessPhoneId: string,
  send: SendReply,
  signal: AbortSignal,
  clock = () => new Date(),
  authorizeDirectoryClosure?: (
    event: { id: number; closedAt: string },
    userId: number,
    phone: string,
    signal: AbortSignal,
  ) => Promise<boolean | undefined>,
): Promise<boolean> {
  const queue = store.whatsAppOutboundMessage;
  const now = clock();
  // An abandoned claim may have reached Meta. Recover without sending again.
  await queue.updateMany({
    where: {
      businessPhoneId,
      state: "SENDING",
      attemptStartedAt: { lte: new Date(now.getTime() - indeterminateAfterMs) },
    },
    data: { state: "UNCERTAIN" },
  });
  await queue.updateMany({
    where: { businessPhoneId, state: "PENDING", expiresAt: { lte: now } },
    data: { state: "EXPIRED" },
  });
  if (signal.aborted) return false;
  const candidate = await queue.findFirst({
    where: {
      businessPhoneId,
      state: "PENDING",
      availableAt: { lte: now },
      expiresAt: { gt: now },
    },
    orderBy: [{ availableAt: "asc" }, { id: "asc" }],
  });
  if (!candidate) return false;

  const { id, payload, expiresAt } = candidate;
  const attempt = candidate.attempts + 1;
  const claim = await queue.updateMany({
    where: { id, state: "PENDING", attempts: candidate.attempts },
    data: {
      state: "SENDING",
      attemptStartedAt: now,
      attempts: attempt,
      providerErrorCode: null,
    },
  });
  if (claim.count === 0) return true;

  const finalizable = {
    id,
    attempts: attempt,
    state: { in: ["SENDING", "UNCERTAIN"] satisfies WhatsAppOutboundState[] },
  };
  if (!isOutboundPayload(payload)) {
    await queue.updateMany({ where: finalizable, data: { state: "FAILED" } });
    return true;
  }
  if (expiresAt <= clock()) {
    await queue.updateMany({ where: finalizable, data: { state: "EXPIRED" } });
    return true;
  }
  let customerWindowEndsAt: Date | undefined;
  const directoryClosedAt = payload.closure?.directoryClosedAt;
  if (
    directoryClosedAt &&
    payload.closure &&
    payload.requiredGlpiUserId !== undefined
  ) {
    const { closure, recipient, requiredGlpiUserId: userId } = payload;
    const previous = closure.failedDeliveryId
      ? await queue.findUnique({
          where: { id: closure.failedDeliveryId },
          select: { state: true },
        })
      : null;
    if (closure.failedDeliveryId && previous?.state !== "FAILED") {
      await queue.updateMany({
        where: finalizable,
        data: { state: "EXPIRED" },
      });
      return true;
    }
    const optedOut = await directoryClosureOptedOut(store, userId);
    const allowed =
      !optedOut && !!authorizeDirectoryClosure
        ? await authorizeDirectoryClosure(
            { id: closure.ticketId, closedAt: directoryClosedAt },
            userId,
            recipient.value,
            signal,
          )
        : false;
    if (allowed === undefined) {
      // GLPI authorization is read-only and no message has been sent.
      const availableAt = new Date(+clock() + 60_000);
      await queue.updateMany({
        where: finalizable,
        data:
          availableAt < expiresAt
            ? {
                state: "PENDING",
                availableAt,
                attempts: candidate.attempts,
                attemptStartedAt: null,
              }
            : { state: "EXPIRED" },
      });
      return true;
    }
    if (
      !allowed ||
      expiresAt <= clock() ||
      (await directoryClosureOptedOut(store, userId))
    ) {
      await queue.updateMany({
        where: finalizable,
        data: { state: "EXPIRED" },
      });
      return true;
    }
    customerWindowEndsAt = await readCustomerWindow(
      store,
      businessPhoneId,
      recipient,
      clock(),
    );
  } else if (payload.requiredGlpiUserId !== undefined) {
    const { recipient } = payload;
    const scopeKey = scopeOf(recipientIdentity(businessPhoneId, recipient));
    if (payload.closure)
      customerWindowEndsAt = await readCustomerWindow(
        store,
        businessPhoneId,
        recipient,
        clock(),
      );
    const valid =
      scopeKey &&
      (await store.whatsAppVerifiedIdentity.findUnique({
        where: {
          scopeKey,
          glpiUserId: payload.requiredGlpiUserId,
          revokedAt: null,
          expiresAt: { gt: clock() },
        },
        select: { scopeKey: true },
      }));
    const consent =
      payload.closure && scopeKey
        ? await store.whatsAppClosurePreference.findUnique({
            where: {
              scopeKey,
              glpiUserId: payload.requiredGlpiUserId,
              grantId: payload.closure.consentId,
              revokedAt: null,
            },
            select: { scopeKey: true },
          })
        : undefined;
    if (
      !valid ||
      (payload.closure && !consent) ||
      (payload.closure?.followupNotice &&
        !(await isPublicReplyTemplateEnabled(store))) ||
      (payload.closure &&
        (!payload.closure.event || payload.closure.followupNotice) &&
        (await directoryClosureOptedOut(store, payload.requiredGlpiUserId))) ||
      expiresAt <= clock()
    ) {
      await queue.updateMany({
        where: finalizable,
        data: { state: "EXPIRED" },
      });
      return true;
    }
  }

  const outcome = payload.closure
    ? await send(id, payload, signal, customerWindowEndsAt)
    : await send(id, payload, signal);
  switch (outcome.kind) {
    case "accepted":
      await queue.updateMany({
        where: finalizable,
        data: { state: "ACCEPTED", providerMessageId: outcome.messageId },
      });
      break;
    case "uncertain":
      await queue.updateMany({
        where: finalizable,
        data: { state: "UNCERTAIN" },
      });
      break;
    case "rejected":
      await store.$transaction(async (tx) => {
        const failed = await tx.whatsAppOutboundMessage.updateMany({
          where: finalizable,
          data: { state: "FAILED", providerErrorCode: outcome.code },
        });
        if (failed.count === 1 && outcome.code === undeliverableRecipient)
          await enqueueClosureFallback(tx, candidate, clock());
      });
      break;
    case "expired":
      await queue.updateMany({
        where: finalizable,
        data: { state: "EXPIRED" },
      });
      break;
    case "throttled": {
      const delay = Math.max(outcome.retryAfterMs, 2000 * 2 ** (attempt - 1));
      const availableAt = new Date(clock().getTime() + delay);
      const canRetry = attempt < retryLimit && availableAt < expiresAt;
      await queue.updateMany({
        where: finalizable,
        data: {
          ...(canRetry
            ? { state: "PENDING", availableAt }
            : { state: "FAILED" }),
          providerErrorCode: outcome.code,
        },
      });
      break;
    }
  }
  return true;
}

// Delivery evidence supersedes local uncertainty and late failure. Weaker and
// repeated webhooks leave the first observation of the current state intact.
const awaitingDelivery: WhatsAppOutboundState[] = [
  "PENDING",
  "SENDING",
  "ACCEPTED",
  "UNCERTAIN",
  "EXPIRED",
];
const predecessors: Record<DeliveryStatus["state"], WhatsAppOutboundState[]> = {
  SENT: awaitingDelivery,
  FAILED: [...awaitingDelivery, "SENT"],
  DELIVERED: [...awaitingDelivery, "SENT", "FAILED"],
  READ: [...awaitingDelivery, "SENT", "FAILED", "DELIVERED"],
};

export async function applyWhatsAppDeliveryStatuses(
  store: OutboxStore,
  businessPhoneId: string,
  statuses: readonly DeliveryStatus[],
): Promise<void> {
  const ordered = [...statuses].sort((left, right) =>
    (left.callbackId ?? left.messageId).localeCompare(
      right.callbackId ?? right.messageId,
      "en",
    ),
  );
  const failedIds = new Set<string>();
  for (const {
    messageId,
    callbackId,
    state,
    occurredAt,
    errorCode,
    pricing,
  } of ordered) {
    const changed = await store.whatsAppOutboundMessage.updateManyAndReturn({
      select: { id: true },
      where: {
        businessPhoneId,
        attempts: { gt: 0 },
        state: { in: predecessors[state] },
        ...(callbackId
          ? {
              id: callbackId,
              OR: [
                { providerMessageId: messageId },
                { providerMessageId: null },
              ],
            }
          : { providerMessageId: messageId }),
      },
      data: {
        state,
        providerMessageId: messageId,
        deliveryStatusAt: occurredAt,
        providerErrorCode: state === "FAILED" ? (errorCode ?? null) : null,
      },
    });
    if (state === "FAILED" && errorCode === undeliverableRecipient)
      for (const { id } of changed) failedIds.add(id);
    if (state === "DELIVERED" || state === "READ") {
      await store.whatsAppOutboundMessage.updateMany({
        where: {
          businessPhoneId,
          providerMessageId: messageId,
          ...(callbackId ? { id: callbackId } : {}),
          OR: [{ deliveredAt: null }, { deliveredAt: { gt: occurredAt } }],
        },
        data: { deliveredAt: occurredAt },
      });
      if (pricing)
        await store.whatsAppOutboundMessage.updateMany({
          where: {
            businessPhoneId,
            providerMessageId: messageId,
            ...(callbackId ? { id: callbackId } : {}),
            pricing: { equals: Prisma.DbNull },
          },
          data: { pricing },
        });
    }
  }
  if (!failedIds.size) return;
  const failed = await store.whatsAppOutboundMessage.findMany({
    where: { id: { in: [...failedIds] }, state: "FAILED" },
  });
  for (const previous of failed)
    await enqueueClosureFallback(store, previous, new Date());
}
