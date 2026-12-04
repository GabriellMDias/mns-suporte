import { randomUUID } from "node:crypto";
import type { Database } from "../../../database.js";
import type { WhatsAppInboundMessage } from "../../../generated/prisma/client.js";
import type { Conversation } from "../conversation.js";

export const supportIdleMs = 30 * 60 * 1000;

export function supportStep(state: Conversation) {
  return state.phase === "intake"
    ? (state.draft?.step ?? state.phase)
    : state.phase;
}

/** The inbox lease serializes interactions for each business phone. */
export async function recordSupportActivity(
  tx: Pick<Database, "whatsAppSupportSession">,
  message: WhatsAppInboundMessage,
  scopeKey: string,
  userId: number | undefined,
  phase: string,
  now: Date,
) {
  const sessions = tx.whatsAppSupportSession;
  const previous = await sessions.findFirst({
    where: {
      scopeKey,
      lastAt: { gt: new Date(now.getTime() - supportIdleMs) },
    },
    orderBy: [{ lastAt: "desc" }, { id: "desc" }],
  });
  const current = {
    lastAt: now,
    phase,
    ...(userId === undefined ? {} : { glpiUserId: BigInt(userId) }),
    ...(message.senderPhone && /^[1-9][0-9]{5,14}$/.test(message.senderPhone)
      ? { phoneLastFour: message.senderPhone.slice(-4) }
      : {}),
  };
  if (
    previous &&
    (previous.glpiUserId === null ||
      (userId !== undefined && previous.glpiUserId === BigInt(userId)))
  ) {
    await sessions.update({ where: { id: previous.id }, data: current });
    return previous.id;
  }
  const id = randomUUID();
  await sessions.create({
    data: {
      id,
      scopeKey,
      businessPhoneId: message.businessPhoneId,
      startedAt: now,
      ...current,
    },
  });
  return id;
}
