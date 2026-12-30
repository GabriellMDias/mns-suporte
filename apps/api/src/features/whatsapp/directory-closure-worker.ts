import type { Database } from "../../database.js";
import type { createGlpiClient } from "../../integrations/glpi/client.js";
import {
  closurePollIntervalMs,
  directoryClosureOptedOut,
  directoryClosureNoticeId,
} from "./closure-preferences.js";
import { closureFooter, closureTitle } from "./closure-worker.js";
import { enqueueWhatsAppReply } from "./outbox.js";

const noticeLifetimeMs = 48 * 60 * 60_000;
type Directory = Pick<
  ReturnType<typeof createGlpiClient>,
  | "readRecentClosures"
  | "readClosureRecipients"
  | "readClosureSolution"
  | "readClosurePhones"
> &
  Partial<Pick<ReturnType<typeof createGlpiClient>, "readUserFirstName">>;

export function createDirectoryClosureWorker(
  store: Database,
  businessPhoneId: string,
  directory: Directory,
  clock = () => new Date(),
) {
  let nextPoll = 0;
  return async (signal: AbortSignal): Promise<boolean> => {
    const now = clock();
    if (signal.aborted || +now < nextPoll) return false;
    // Keep one polling cadence per process. The persisted checkpoint and the
    // unique outbox key make overlapping scans safe across processes.
    nextPoll = +now + closurePollIntervalMs;
    const until = new Date(Math.floor(+now / 1000) * 1000);
    const where = { businessPhoneId };
    const cursors = store.whatsAppDirectoryClosureCursor;
    let cursor = await cursors.findUnique({ where });
    if (!cursor) {
      await cursors.createMany({
        data: { businessPhoneId, activatedAt: until, scannedUntil: until },
        skipDuplicates: true,
      });
      cursor = await cursors.findUniqueOrThrow({ where });
    }
    if (cursor.scannedUntil >= until) return false;
    const from = new Date(
      Math.max(
        +cursor.activatedAt,
        +cursor.scannedUntil - closurePollIntervalMs,
        +until - noticeLifetimeMs,
      ),
    );

    let afterId = 0;
    let incomplete = false;
    do {
      const page = await directory.readRecentClosures(
        from,
        until,
        afterId,
        signal,
      );
      if (signal.aborted) return false;
      if (!page) throw new Error("GLPI closure search unavailable");
      for (const event of page.tickets) {
        if (signal.aborted) return false;
        const ticket = await directory.readClosureRecipients(event, signal);
        if (ticket === undefined) {
          incomplete = true;
          continue;
        }
        if (!ticket) continue;
        const title = closureTitle(ticket.title);
        const expiresAt = new Date(
          Date.parse(event.closedAt.replace(" ", "T") + "Z") + noticeLifetimeMs,
        );
        let closedBy: string | undefined;
        let solution: string | undefined;
        for (const userId of ticket.requesterIds) {
          const id = directoryClosureNoticeId(
            businessPhoneId,
            event.id,
            event.closedAt,
            userId,
          );
          if (
            await store.whatsAppOutboundMessage.findUnique({
              where: { id },
              select: { id: true },
            })
          )
            continue;
          if (await directoryClosureOptedOut(store, userId)) continue;
          const phones = await directory.readClosurePhones(userId, signal);
          if (phones === undefined) {
            incomplete = true;
            continue;
          }
          if (!phones?.length) continue;
          const [phone, ...fallbackPhones] = phones;
          if (!solution) {
            const result = await directory.readClosureSolution(
              event.id,
              ticket.solvedAt,
              signal,
              event.closedAt,
            );
            if (!result) {
              incomplete = true;
              break;
            }
            closedBy = result.statusAuthor;
            solution =
              result.solution ?? "Nenhuma solução foi registrada no GLPI.";
          }
          const firstName = await directory.readUserFirstName?.(userId, signal);
          if (signal.aborted) return false;
          await enqueueWhatsAppReply(
            store,
            {
              id,
              businessPhoneId,
              expiresAt,
              payload: {
                recipient: { kind: "phone", value: phone },
                requiredGlpiUserId: userId,
                content: {
                  type: "text",
                  body:
                    (firstName ? `Olá, ${firstName}!\n\n` : "") +
                    `Atualização do seu chamado #${event.id}\n\nStatus: Fechado\nTítulo: ${title}\n\nSolução:\n${solution}${closureFooter(closedBy)}`,
                },
                closure: {
                  ticketId: event.id,
                  directoryClosedAt: event.closedAt,
                  ...(fallbackPhones.length ? { fallbackPhones } : {}),
                  details: {
                    title,
                    solution,
                    ...(closedBy ? { closedBy } : {}),
                    ...(firstName ? { firstName } : {}),
                  },
                },
              },
            },
            "retain_first",
          );
        }
      }
      afterId = page.nextId ?? 0;
    } while (afterId && !signal.aborted);
    if (signal.aborted) return false;
    if (incomplete) throw new Error("GLPI closure scan incomplete");
    await store.whatsAppDirectoryClosureCursor.updateMany({
      where: { ...where, scannedUntil: { lt: until } },
      data: { scannedUntil: until },
    });
    return true;
  };
}
