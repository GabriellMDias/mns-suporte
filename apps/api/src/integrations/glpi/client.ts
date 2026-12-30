import { decodeHTML } from "entities";
import { Type } from "typebox";
import { Value } from "typebox/value";
import type { GlpiConfig } from "../../config.js";
import { normalizeEmail } from "../../email-address.js";
import {
  directoryQuery,
  isSupportedSenderPhone,
  phoneDirectoryQuery,
  positiveId,
  readDirectoryPage,
  readPhoneContact,
  readPhoneDirectoryPage,
  readUserEmailCandidates,
  userEmailsQuery,
} from "./directory.js";
import {
  closedTicketSearch,
  glpiDateTime,
  isTicketRequester,
  readClosedTicketPage,
  type ClosedTicket,
  readTicketCandidates,
  ticketPageSize,
  ticketSearch,
  type TicketLookupResult,
  type TicketQuery,
} from "./ticket-lookup.js";

type IoFailure = "timeout" | "transport" | "invalid_response";
type RequestFailure = IoFailure | "permission";
type HttpResult =
  | { kind: "response"; status: number; body: unknown }
  | { kind: "request_failed"; reason: IoFailure };
type Session = { token: string };
type OperationResult =
  HttpResult | { kind: "not_sent"; reason: RequestFailure };
type DirectoryResult =
  | { kind: "found"; userId: number }
  | { kind: "not_found" | "ambiguous" }
  | { kind: "unavailable"; reason: RequestFailure | "directory_limit" };
export type DirectoryPhoneSync =
  "updated" | "already_present" | "needs_review" | "unavailable";
type CreateTicketResult =
  | { kind: "created"; ticketId: number }
  | { kind: "not_sent"; reason: RequestFailure | "invalid_input" }
  | { kind: "rejected"; reason: "session" | "permission" | "invalid_input" }
  | { kind: "uncertain"; reason: IoFailure };
type MutationFailure = Exclude<CreateTicketResult, { kind: "created" }>;
export type TicketActivity = {
  closedAt?: string;
  statusAuthor?: string;
  followups: { id: number; text?: string; author?: string }[];
  solution?: string;
};
type UploadResult = MutationFailure | { kind: "attached" };

type Ticket = Readonly<{
  requesterId: number;
  title: string;
  description: string;
}>;
type Operation =
  | { path: "search/User"; query: URLSearchParams }
  | { path: `User/${number}`; query: URLSearchParams }
  | { path: `User/${number}`; input: object; method: "PUT" }
  | { path: "search/Ticket"; query: URLSearchParams }
  | { path: `Ticket/${number}`; query: URLSearchParams }
  | {
      path: `Ticket/${number}/${"Ticket_User" | "ITILFollowup" | "ITILSolution"}`;
      query: URLSearchParams;
    }
  | { path: "Ticket"; input: object }
  | { path: "Document"; input: FormData };
const tokenSchema = Type.Object({
  session_token: Type.String({ pattern: "^[A-Za-z0-9._~+/=-]{1,256}$" }),
});
const createdItemSchema = Type.Object({ id: Type.Unknown() });
const documentListSchema = Type.Object({
  id: Type.Unknown(),
  _documents: Type.Array(createdItemSchema),
});
const permissionErrors = new Set([
  "ERROR_RIGHT_MISSING",
  "ERROR_NOT_ALLOWED_IP",
  "ERROR_WRONG_APP_TOKEN_PARAMETER",
  "ERROR_APP_TOKEN_PARAMETERS_MISSING",
  "ERROR_GLPI_LOGIN_USER_TOKEN",
  "ERROR_GLPI_LOGIN",
]);
const pageSize = 50;
const pageLimit = 10;

function protocolCode(result: HttpResult): string | undefined {
  if (
    result.kind !== "response" ||
    result.status < 400 ||
    result.status >= 500 ||
    !Array.isArray(result.body)
  )
    return undefined;
  const code: unknown = result.body[0];
  return typeof code === "string" ? code : undefined;
}

function sessionExpired(result: HttpResult): boolean {
  return (
    result.kind === "response" &&
    result.status === 401 &&
    protocolCode(result) === "ERROR_SESSION_TOKEN_INVALID"
  );
}

function responseFailure(result: HttpResult): RequestFailure {
  if (result.kind === "request_failed") return result.reason;
  if (
    result.status === 401 ||
    result.status === 403 ||
    permissionErrors.has(protocolCode(result) ?? "")
  )
    return "permission";
  if (result.status >= 500 || result.status === 429) return "transport";
  return "invalid_response";
}

function mutationResult(
  reply: OperationResult,
): MutationFailure | { kind: "created"; id: number } {
  if (reply.kind === "not_sent") return reply;
  if (reply.kind === "request_failed")
    return { kind: "uncertain", reason: reply.reason };
  if (reply.status === 201 && Value.Check(createdItemSchema, reply.body)) {
    const id = positiveId(reply.body.id);
    if (id) return { kind: "created", id };
  }
  const code = protocolCode(reply);
  if (sessionExpired(reply)) return { kind: "rejected", reason: "session" };
  if (code && permissionErrors.has(code))
    return { kind: "rejected", reason: "permission" };
  if (
    reply.status === 400 &&
    (code === "ERROR_BAD_ARRAY" ||
      code === "ERROR_UPLOAD_FILE_TOO_BIG_POST_MAX_SIZE")
  )
    return { kind: "rejected", reason: "invalid_input" };
  // A gateway or GLPI extension can fail after the database writes.
  return {
    kind: "uncertain",
    reason: reply.status >= 500 ? "transport" : "invalid_response",
  };
}

function ticketInput(ticket: Ticket) {
  const title = ticket.title.trim();
  const description = ticket.description.trim();
  if (
    !Number.isSafeInteger(ticket.requesterId) ||
    ticket.requesterId < 1 ||
    title.length === 0 ||
    title.length > 255 ||
    description.length === 0 ||
    description.length > 16_000 ||
    !title.isWellFormed() ||
    !description.isWellFormed() ||
    /\p{Cc}/u.test(title) ||
    description.includes("\u0000")
  )
    return undefined;

  // GLPI renders ticket descriptions as HTML. Convert plain text at the boundary.
  const escaped = description
    .replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character] ?? character,
    )
    .replace(/\r\n|\r|\n/g, "<br>");
  return {
    name: title,
    content: escaped,
    _users_id_requester: ticket.requesterId,
  };
}

function publicText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = decodeHTML(value.slice(0, 32_000))
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "")
    .replace(/<(?:br\b[^>]*|\/(?:p|div|li|tr|h[1-6])\s*)>/giu, "\n")
    .replace(/<[^>]*>/gu, "")
    .replace(/[\p{Cc}&&[^\n\t]]/gv, "")
    .replace(/[\t ]+/gu, " ")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return text.slice(0, 3000).toWellFormed() || undefined;
}

function publicFlag(flag: unknown, absentIsPublic = false): boolean {
  return (
    flag === false ||
    flag === 0 ||
    flag === "0" ||
    (absentIsPublic && flag === undefined)
  );
}

function children(payload: unknown, ticketId: number) {
  if (!Array.isArray(payload)) return undefined;
  const items = Type.Array(
    Type.Object({
      id: Type.Unknown(),
      itemtype: Type.Literal("Ticket"),
      items_id: Type.Unknown(),
      content: Type.Optional(Type.Unknown()),
      is_private: Type.Optional(Type.Unknown()),
      users_id: Type.Optional(Type.Unknown()),
      timeline_position: Type.Optional(Type.Unknown()),
      status: Type.Optional(Type.Unknown()),
      date_creation: Type.Optional(Type.Unknown()),
    }),
  );
  if (
    !Value.Check(items, payload) ||
    !payload.every(
      (row) => positiveId(row.items_id) === ticketId && positiveId(row.id),
    )
  )
    return undefined;
  return payload;
}

export function createGlpiClient(config: GlpiConfig, fetchGlpi = fetch) {
  type SessionResult =
    | { kind: "active"; session: Session }
    | { kind: "not_sent"; reason: RequestFailure };
  let active: Session | undefined;
  let opening: Promise<SessionResult> | undefined;
  const baseUrl = config.apiUrl.replace(/\/+$/, "") + "/";

  async function request(
    url: URL,
    authHeaders: Record<string, string>,
    input?: object,
    budget?: AbortSignal,
    method = input === undefined ? "GET" : "POST",
  ): Promise<HttpResult> {
    const multipart = input instanceof FormData;
    const requestTimeout = AbortSignal.timeout(multipart ? 16_000 : 3500);
    const signal = budget
      ? AbortSignal.any([requestTimeout, budget])
      : requestTimeout;
    let response: Response;
    try {
      response = await fetchGlpi(url, {
        method,
        headers: {
          accept: "application/json",
          ...(multipart ? {} : { "content-type": "application/json" }),
          "app-token": config.appToken,
          ...authHeaders,
        },
        ...(input === undefined
          ? {}
          : { body: multipart ? input : JSON.stringify({ input }) }),
        redirect: "error",
        signal,
      });
    } catch {
      return {
        kind: "request_failed",
        reason: signal.aborted ? "timeout" : "transport",
      };
    }
    try {
      const body: unknown = await response.json();
      return { kind: "response", status: response.status, body };
    } catch {
      return {
        kind: "request_failed",
        reason: signal.aborted ? "timeout" : "invalid_response",
      };
    }
  }

  async function openSession(): Promise<SessionResult> {
    const result = await request(new URL("initSession", baseUrl), {
      authorization: "user_token " + config.userToken,
    });
    if (
      result.kind === "response" &&
      result.status === 200 &&
      Value.Check(tokenSchema, result.body)
    ) {
      active = { token: result.body.session_token };
      return { kind: "active", session: active };
    }
    return { kind: "not_sent", reason: responseFailure(result) };
  }

  function ensureSession(): Promise<SessionResult> {
    if (active) return Promise.resolve({ kind: "active", session: active });
    opening ??= openSession().finally(() => {
      opening = undefined;
    });
    return opening;
  }

  async function run(
    operation: Operation,
    budget: AbortSignal,
  ): Promise<OperationResult> {
    const url = new URL(operation.path, baseUrl);
    if ("query" in operation) url.search = operation.query.toString();
    const attempts = "query" in operation ? 2 : 1;
    for (let attempt = 0; ; attempt++) {
      if (budget.aborted) return { kind: "not_sent", reason: "timeout" };
      const session = await ensureSession();
      if (session.kind === "not_sent") return session;
      if (budget.aborted) return { kind: "not_sent", reason: "timeout" };

      const reply = await request(
        url,
        { "session-token": session.session.token },
        "input" in operation ? operation.input : undefined,
        budget,
        "method" in operation ? operation.method : undefined,
      );
      if (!sessionExpired(reply)) return reply;
      // A late response using an old session must not evict a newer one.
      if (active === session.session) active = undefined;
      if (attempt + 1 >= attempts) return reply;
    }
  }

  async function searchDirectory(
    query: (offset: number) => URLSearchParams,
    readPage: (
      payload: unknown,
      offset: number,
    ) =>
      | { total: number; candidates: { id: number; matches: boolean }[] }
      | undefined,
    budget = AbortSignal.timeout(8000),
  ): Promise<DirectoryResult> {
    let offset = 0;
    let expectedTotal: number | undefined;
    let match: number | undefined;
    const seen = new Set<number>();
    for (let page = 0; page < pageLimit; page++) {
      const reply = await run(
        {
          path: "search/User",
          query: query(offset),
        },
        budget,
      );
      if (reply.kind === "not_sent")
        return { kind: "unavailable", reason: reply.reason };
      if (
        reply.kind !== "response" ||
        (reply.status !== 200 && reply.status !== 206)
      )
        return { kind: "unavailable", reason: responseFailure(reply) };
      const batch = readPage(reply.body, offset);
      if (
        !batch ||
        (expectedTotal !== undefined && expectedTotal !== batch.total)
      )
        return { kind: "unavailable", reason: "invalid_response" };
      expectedTotal = batch.total;

      for (const user of batch.candidates) {
        if (seen.has(user.id))
          return { kind: "unavailable", reason: "invalid_response" };
        seen.add(user.id);
        if (!user.matches) continue;
        if (match !== undefined) return { kind: "ambiguous" };
        match = user.id;
      }
      offset += batch.candidates.length;
      if (offset === batch.total)
        return match === undefined
          ? { kind: "not_found" }
          : { kind: "found", userId: match };
    }
    return { kind: "unavailable", reason: "directory_limit" };
  }

  function searchDirectoryPhone(
    phone: string,
    activeOnly: boolean,
    budget?: AbortSignal,
  ) {
    return searchDirectory(
      (offset) => phoneDirectoryQuery(phone, offset, pageSize, activeOnly),
      (payload, offset) =>
        readPhoneDirectoryPage(payload, offset, pageSize, phone, activeOnly),
      budget,
    );
  }

  async function readTicketSnapshot(ticketId: number, signal: AbortSignal) {
    const reply = await run(
      {
        path: `Ticket/${ticketId}`,
        query: new URLSearchParams({ get_hateoas: "false" }),
      },
      signal,
    );
    if (reply.kind !== "response") return undefined;
    if (reply.status === 404) return null;
    const ticket = Type.Object({
      id: Type.Unknown(),
      name: Type.Optional(Type.String({ maxLength: 4096 })),
      status: Type.Unknown(),
      closedate: Type.Optional(Type.Unknown()),
      solvedate: Type.Optional(Type.Unknown()),
    });
    if (
      reply.status !== 200 ||
      !Value.Check(ticket, reply.body) ||
      positiveId(reply.body.id) !== ticketId
    )
      return undefined;
    return reply.body;
  }

  async function readRequesterIds(ticketId: number, signal: AbortSignal) {
    const ids = new Set<number>();
    const actorList = Type.Array(
      Type.Object({
        tickets_id: Type.Unknown(),
        type: Type.Unknown(),
        users_id: Type.Unknown(),
      }),
      { maxItems: pageSize },
    );
    for (let page = 0; page < pageLimit; page++) {
      const offset = page * pageSize;
      const reply = await run(
        {
          path: `Ticket/${ticketId}/Ticket_User`,
          query: new URLSearchParams({
            range: offset + "-" + (offset + pageSize - 1),
            sort: "id",
            order: "ASC",
            get_hateoas: "false",
          }),
        },
        signal,
      );
      if (
        reply.kind !== "response" ||
        ![200, 206].includes(reply.status) ||
        !Value.Check(actorList, reply.body) ||
        (reply.status === 206 && reply.body.length !== pageSize)
      )
        return undefined;
      for (const actor of reply.body) {
        if (positiveId(actor.tickets_id) !== ticketId) return undefined;
        const userId = positiveId(actor.users_id);
        if (userId && positiveId(actor.type) === 1) ids.add(userId);
      }
      if (reply.status === 200) return ids;
    }
    return undefined;
  }

  async function readAcceptedSolution(
    ticketId: number,
    solvedAt: unknown,
    signal: AbortSignal,
  ) {
    const reply = await run(
      {
        path: `Ticket/${ticketId}/ITILSolution`,
        query: new URLSearchParams({
          range: "0-49",
          sort: "id",
          order: "DESC",
        }),
      },
      signal,
    );
    if (reply.kind !== "response" || ![200, 206].includes(reply.status))
      return undefined;
    const rows = children(reply.body, ticketId);
    if (!rows) return undefined;
    const active = rows.find(
      (row) =>
        typeof solvedAt === "string" &&
        row.date_creation === solvedAt &&
        positiveId(row.status) === 3 &&
        publicFlag(row.is_private, true),
    );
    return { solution: publicText(active?.content) };
  }

  async function readUserClosurePhones(
    userId: number,
    signal: AbortSignal,
    selection: "all" | "first" | { phone: string },
  ) {
    const reply = await run(
      {
        path: `User/${userId}`,
        query: new URLSearchParams({ get_hateoas: "false" }),
      },
      signal,
    );
    if (reply.kind !== "response") return undefined;
    if (reply.status === 404) return null;
    const contact =
      reply.status === 200 && readPhoneContact(reply.body, userId);
    if (!contact) return undefined;
    if (!contact.active) return null;
    const phones: string[] = [];
    for (const phone of contact.phones) {
      if (typeof selection === "object" && phone !== selection.phone) continue;
      const match = await searchDirectoryPhone(phone, false, signal);
      if (match.kind === "unavailable" || match.kind === "not_found")
        return undefined;
      if (match.kind === "found" && match.userId === userId) {
        phones.push(phone);
        if (selection === "first") break;
      }
    }
    return phones.length ? phones : null;
  }

  function isCurrentClosure(
    ticket: NonNullable<Awaited<ReturnType<typeof readTicketSnapshot>>>,
    event: ClosedTicket,
  ) {
    return (
      positiveId(ticket.status) === 6 && ticket.closedate === event.closedAt
    );
  }

  async function readUserFirstName(
    this: void,
    userId: number,
    signal: AbortSignal,
  ) {
    if (!positiveId(userId)) return undefined;
    const reply = await run(
      {
        path: `User/${userId}`,
        query: new URLSearchParams({ get_hateoas: "false" }),
      },
      AbortSignal.any([signal, AbortSignal.timeout(3500)]),
    );
    const user = Type.Object({
      id: Type.Unknown(),
      firstname: Type.String(),
    });
    if (
      reply.kind !== "response" ||
      reply.status !== 200 ||
      !Value.Check(user, reply.body) ||
      positiveId(reply.body.id) !== userId
    )
      return undefined;
    return reply.body.firstname
      .trim()
      .split(/\s+/u)[0]
      .match(/^[\p{L}][\p{L}\p{M}'’-]{0,59}$/u)?.[0];
  }

  async function readStatusAuthor(
    ticketId: number,
    status: number,
    closedAt: unknown,
    signal: AbortSignal,
  ) {
    if (status === 6 && !Value.Check(glpiDateTime, closedAt)) return undefined;
    const reply = await run(
      {
        path: `Ticket/${ticketId}`,
        query: new URLSearchParams({ get_hateoas: "false", with_logs: "true" }),
      },
      signal,
    );
    const snapshot = Type.Object({
      id: Type.Unknown(),
      status: Type.Unknown(),
      closedate: Type.Optional(Type.Unknown()),
      _logs: Type.Union([
        Type.Array(Type.Unknown()),
        Type.Record(Type.String(), Type.Unknown()),
      ]),
    });
    if (
      reply.kind !== "response" ||
      reply.status !== 200 ||
      !Value.Check(snapshot, reply.body) ||
      positiveId(reply.body.id) !== ticketId ||
      positiveId(reply.body.status) !== status ||
      (status === 6 && reply.body.closedate !== closedAt)
    )
      return undefined;
    // GLPI search option 12 is the ticket status. Never infer the actor from the assignee or last editor.
    const entry = Type.Object({
      id: Type.Unknown(),
      itemtype: Type.Literal("Ticket"),
      items_id: Type.Unknown(),
      id_search_option: Type.Unknown(),
      new_value: Type.Optional(Type.Unknown()),
      date_mod: Type.Optional(Type.Unknown()),
      user_name: Type.Optional(Type.Unknown()),
    });
    let latestId = 0;
    let actor: number | undefined;
    for (const row of Object.values(reply.body._logs)) {
      if (
        !Value.Check(entry, row) ||
        positiveId(row.items_id) !== ticketId ||
        positiveId(row.id_search_option) !== 12
      )
        continue;
      const id = positiveId(row.id);
      if (!id) return undefined;
      if (id <= latestId) continue;
      latestId = id;
      actor =
        positiveId(row.new_value) === status &&
        (status !== 6 || row.date_mod === closedAt) &&
        typeof row.user_name === "string"
          ? positiveId(row.user_name.match(/^[^()]+\(([0-9]+)\)$/u)?.[1])
          : undefined;
    }
    return actor ? readUserFirstName(actor, signal) : undefined;
  }

  function findActiveUserByPhone(
    this: void,
    phone: string,
  ): Promise<DirectoryResult> {
    return isSupportedSenderPhone(phone)
      ? searchDirectoryPhone(phone, true)
      : Promise.resolve({ kind: "not_found" });
  }

  return {
    findActiveUserByPhone,
    readUserFirstName,
    async readUserEmails(this: void, userIds: readonly number[]) {
      const emails = new Map<number, string>();
      if (
        !userIds.length ||
        userIds.length > 25 ||
        userIds.some((id) => !positiveId(id))
      )
        return emails;
      const reply = await run(
        { path: "search/User", query: userEmailsQuery(userIds) },
        AbortSignal.timeout(3500),
      );
      if (reply.kind === "response" && [200, 206].includes(reply.status)) {
        for (const [id, addresses] of readUserEmailCandidates(
          reply.body,
          userIds,
        )) {
          const email = addresses
            .map(normalizeEmail)
            .find((address) => address !== undefined);
          if (email) emails.set(id, email);
        }
      }
      return emails;
    },
    async findActiveUserByEmail(input: string) {
      const email = normalizeEmail(input);
      if (!email) return { kind: "invalid_email" } as const;
      const result = await searchDirectory(
        (offset) => directoryQuery(email, offset, pageSize),
        (payload, offset) => {
          const batch = readDirectoryPage(payload, offset, pageSize);
          if (!batch) return undefined;
          return {
            total: batch.total,
            candidates: batch.candidates.map(({ id, active, emails }) => ({
              id,
              matches:
                active &&
                emails.some((candidate) => normalizeEmail(candidate) === email),
            })),
          };
        },
      );
      return result.kind === "found" ? { ...result, email } : result;
    },

    async isUniqueActiveUserPhone(
      this: void,
      phone: string,
      expectedUserId: number,
    ) {
      const result = await findActiveUserByPhone(phone);
      return result.kind === "found" && result.userId === expectedUserId;
    },

    async syncVerifiedUserPhone(
      this: void,
      phone: string,
      userId: number,
    ): Promise<DirectoryPhoneSync> {
      if (!isSupportedSenderPhone(phone) || !positiveId(userId))
        return "needs_review";
      const budget = AbortSignal.timeout(12_000);
      const match = await searchDirectoryPhone(phone, false, budget);
      if (match.kind === "unavailable") return "unavailable";
      if (
        match.kind === "ambiguous" ||
        (match.kind === "found" && match.userId !== userId)
      )
        return "needs_review";

      const path = `User/${userId}` as const;
      const query = new URLSearchParams({ get_hateoas: "false" });
      async function readContact() {
        const reply = await run({ path, query }, budget);
        return reply.kind === "response" && reply.status === 200
          ? readPhoneContact(reply.body, userId, phone)
          : undefined;
      }
      const current = await readContact();
      if (!current) return "unavailable";
      if (!current.active) return "needs_review";
      if (current.present) return "already_present";
      if (!current.freeField || match.kind !== "not_found")
        return "needs_review";

      // Record only the selected field. Re-read after any write outcome.
      const write = await run(
        {
          path,
          method: "PUT",
          input: { id: userId, [current.freeField]: "+" + phone },
        },
        budget,
      );
      if (write.kind === "not_sent") return "unavailable";
      const updated = await readContact();
      return updated?.active && updated.present ? "updated" : "unavailable";
    },

    async readRecentClosures(
      this: void,
      from: Date,
      until: Date,
      afterId: number,
      signal: AbortSignal,
    ) {
      const budget = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      const response = await run(
        {
          path: "search/Ticket",
          query: closedTicketSearch(from, until, afterId, pageSize),
        },
        budget,
      );
      return response.kind === "response" &&
        [200, 206].includes(response.status)
        ? readClosedTicketPage(response.body, from, until, afterId, pageSize)
        : undefined;
    },

    async readClosureRecipients(
      this: void,
      event: ClosedTicket,
      signal: AbortSignal,
    ) {
      const budget = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const ticket = await readTicketSnapshot(event.id, budget);
      if (ticket === undefined) return undefined;
      if (!ticket || !isCurrentClosure(ticket, event)) return null;
      const requesterIds = await readRequesterIds(event.id, budget);
      if (!requesterIds) return undefined;
      return {
        title: ticket.name ?? "",
        solvedAt: ticket.solvedate,
        requesterIds: [...requesterIds],
      };
    },

    async readClosureSolution(
      this: void,
      ticketId: number,
      solvedAt: unknown,
      signal: AbortSignal,
      closedAt: string,
    ) {
      const result = await readAcceptedSolution(
        ticketId,
        solvedAt,
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      );
      if (!result) return undefined;
      return {
        ...result,
        statusAuthor: await readStatusAuthor(ticketId, 6, closedAt, signal),
      };
    },

    async readClosurePhone(this: void, userId: number, signal: AbortSignal) {
      const phones = await readUserClosurePhones(
        userId,
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        "first",
      );
      return phones ? phones[0] : phones;
    },

    async readClosurePhones(this: void, userId: number, signal: AbortSignal) {
      return readUserClosurePhones(
        userId,
        AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        "all",
      );
    },

    async authorizeClosurePhone(
      this: void,
      event: ClosedTicket,
      userId: number,
      phone: string,
      signal: AbortSignal,
    ) {
      if (
        !Value.Check(glpiDateTime, event.closedAt) ||
        !isSupportedSenderPhone(phone)
      )
        return false;
      const budget = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const [ticket, requesterIds, currentPhone] = await Promise.all([
        readTicketSnapshot(event.id, budget),
        readRequesterIds(event.id, budget),
        readUserClosurePhones(userId, budget, { phone }),
      ]);
      if (
        ticket === null ||
        (ticket && !isCurrentClosure(ticket, event)) ||
        (requesterIds && !requesterIds.has(userId)) ||
        currentPhone === null
      )
        return false;
      if (
        ticket === undefined ||
        requesterIds === undefined ||
        currentPhone === undefined
      )
        return undefined;
      return currentPhone.includes(phone);
    },

    async readOwnedTickets(
      this: void,
      requesterId: number,
      query: TicketQuery,
      signal: AbortSignal,
    ): Promise<TicketLookupResult> {
      const target = query.kind === "detail" ? query.ticketId : query.before;
      if (
        !positiveId(requesterId) ||
        (target !== undefined && !positiveId(target))
      )
        return { kind: "unavailable" };
      const budget = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      const response = await run(
        { path: "search/Ticket", query: ticketSearch(requesterId, query) },
        budget,
      );
      if (
        response.kind !== "response" ||
        (response.status !== 200 && response.status !== 206)
      )
        return { kind: "unavailable" };
      const candidates = readTicketCandidates(response.body, query);
      if (!candidates) return { kind: "unavailable" };
      const ownership = await Promise.all(
        candidates.map(async ({ id }) => {
          const reply = await run(
            {
              path: `Ticket/${id}/Ticket_User`,
              query: new URLSearchParams({
                range: "0-4",
                get_hateoas: "false",
                "searchText[users_id]": "^" + requesterId + "$",
                "searchText[type]": "^1$",
              }),
            },
            budget,
          );
          if (reply.kind !== "response") return undefined;
          if (reply.status === 404) return false;
          if (reply.status !== 200 && reply.status !== 206) return undefined;
          return isTicketRequester(reply.body, id, requesterId);
        }),
      );
      if (ownership.includes(undefined)) return { kind: "unavailable" };
      if (ownership.includes(false))
        return query.kind === "detail"
          ? { kind: "ready", tickets: [] }
          : { kind: "unavailable" };
      const tickets = candidates.slice(0, ticketPageSize);
      return {
        kind: "ready",
        tickets,
        ...(candidates.length > ticketPageSize
          ? { nextBefore: tickets[ticketPageSize - 1].id }
          : {}),
      };
    },

    async readTicketActivity(
      this: void,
      ticketId: number,
      status: number,
      afterFollowupId: number,
      signal: AbortSignal,
      includeStatusAuthor = true,
    ): Promise<TicketActivity | undefined> {
      if (!positiveId(ticketId)) return undefined;
      const budget = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
      const base = `Ticket/${ticketId}` as const;
      const actors = await run(
        {
          path: `${base}/Ticket_User`,
          query: new URLSearchParams({ range: "0-199" }),
        },
        budget,
      );
      const actorList = Type.Array(
        Type.Object({
          tickets_id: Type.Unknown(),
          type: Type.Unknown(),
          users_id: Type.Unknown(),
        }),
      );
      if (
        actors.kind !== "response" ||
        actors.status !== 200 ||
        !Value.Check(actorList, actors.body)
      )
        return undefined;
      const technicianIds = new Set(
        actors.body.flatMap((actor) =>
          positiveId(actor?.tickets_id) === ticketId &&
          positiveId(actor?.type) === 2
            ? [positiveId(actor.users_id)]
            : [],
        ),
      );
      const authors = new Map<number, number>();
      const followups: TicketActivity["followups"] = [];
      for (let page = 0; page < pageLimit; page++) {
        const offset = page * pageSize;
        const reply = await run(
          {
            path: `${base}/ITILFollowup`,
            query: new URLSearchParams({
              range: `${offset}-${offset + pageSize - 1}`,
              sort: "id",
              order: "ASC",
            }),
          },
          budget,
        );
        if (reply.kind !== "response" || ![200, 206].includes(reply.status))
          return undefined;
        const batch = children(reply.body, ticketId);
        if (!batch || (reply.status === 206 && batch.length !== pageSize))
          return undefined;
        for (const row of batch) {
          const id = positiveId(row.id)!;
          if (id <= afterFollowupId) continue;
          const author = positiveId(row.users_id);
          if (author) authors.set(id, author);
          followups.push({
            id,
            text:
              author &&
              publicFlag(row.is_private) &&
              (technicianIds.has(author) ||
                positiveId(row.timeline_position) === 4)
                ? publicText(row.content)
                : undefined,
          });
        }
        if (reply.status === 200) break;
        if (page + 1 === pageLimit) return undefined;
      }
      followups.sort((left, right) => left.id - right.id);
      const activity: TicketActivity = { followups };
      if (status === 6) {
        const ticket = await readTicketSnapshot(ticketId, budget);
        if (!ticket || positiveId(ticket.status) !== 6) return undefined;
        const result = await readAcceptedSolution(
          ticketId,
          ticket.solvedate,
          budget,
        );
        if (!result) return undefined;
        activity.solution = result.solution;
        if (Value.Check(glpiDateTime, ticket.closedate))
          activity.closedAt = ticket.closedate;
      }
      // Optional attribution must not exhaust the budget for required activity reads.
      if (includeStatusAuthor)
        activity.statusAuthor = await readStatusAuthor(
          ticketId,
          status,
          activity.closedAt,
          budget,
        );
      const names = new Map<number, string | undefined>();
      for (const item of followups.slice(0, 20)) {
        const id = authors.get(item.id);
        if (!item.text || !id || budget.aborted) continue;
        if (!names.has(id)) names.set(id, await readUserFirstName(id, budget));
        item.author = names.get(id);
      }
      return activity;
    },

    async verifyTicketDraftReference(
      this: void,
      ticketId: number,
      requesterId: number,
      draftId: string,
      signal: AbortSignal,
    ): Promise<"matched" | "not_matched" | "unavailable"> {
      if (
        !positiveId(ticketId) ||
        !positiveId(requesterId) ||
        !/^[0-9a-f-]{36}$/.test(draftId)
      )
        return "not_matched";
      const budget = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
      const [ticket, actors] = await Promise.all([
        run(
          {
            path: `Ticket/${ticketId}`,
            query: new URLSearchParams({ get_hateoas: "false" }),
          },
          budget,
        ),
        run(
          {
            path: `Ticket/${ticketId}/Ticket_User`,
            query: new URLSearchParams({
              range: "0-4",
              get_hateoas: "false",
              "searchText[users_id]": "^" + requesterId + "$",
              "searchText[type]": "^1$",
            }),
          },
          budget,
        ),
      ]);
      if (
        (ticket.kind === "response" && ticket.status === 404) ||
        (actors.kind === "response" && actors.status === 404)
      )
        return "not_matched";
      if (
        ticket.kind !== "response" ||
        ticket.status !== 200 ||
        actors.kind !== "response" ||
        ![200, 206].includes(actors.status)
      )
        return "unavailable";
      const owned = isTicketRequester(actors.body, ticketId, requesterId);
      if (
        owned === undefined ||
        !Value.Check(
          Type.Object({ id: Type.Unknown(), content: Type.String() }),
          ticket.body,
        )
      )
        return "unavailable";
      if (!owned || positiveId(ticket.body.id) !== ticketId)
        return "not_matched";
      const description = publicText(ticket.body.content.slice(-1200));
      return description?.split("\n").at(-1) === "Referência MNS: " + draftId
        ? "matched"
        : "not_matched";
    },

    async createTicket(
      ticket: Ticket,
      signal?: AbortSignal,
    ): Promise<CreateTicketResult> {
      const input = ticketInput(ticket);
      if (!input) return { kind: "not_sent", reason: "invalid_input" };
      const timeout = AbortSignal.timeout(8000);
      const result = mutationResult(
        await run(
          { path: "Ticket", input },
          signal ? AbortSignal.any([signal, timeout]) : timeout,
        ),
      );
      return result.kind === "created"
        ? { kind: "created", ticketId: result.id }
        : result;
    },

    async attachDocument(
      ticketId: number,
      filename: string,
      file: Blob,
      signal: AbortSignal,
    ): Promise<UploadResult> {
      if (
        !positiveId(ticketId) ||
        !/^[a-z0-9-]{1,100}\.[a-z0-9]{2,5}$/.test(filename)
      )
        return { kind: "not_sent", reason: "invalid_input" };
      const upload = new FormData();
      upload.set(
        "uploadManifest",
        JSON.stringify({
          input: {
            name: filename,
            _filename: [filename],
            itemtype: "Ticket",
            items_id: ticketId,
          },
        }),
      );
      upload.set("filename[0]", file, filename);
      const budget = AbortSignal.any([signal, AbortSignal.timeout(22_000)]);
      const result = mutationResult(
        await run({ path: "Document", input: upload }, budget),
      );
      if (result.kind !== "created") return result;
      const reply = await run(
        {
          path: `Ticket/${ticketId}`,
          query: new URLSearchParams({
            with_documents: "true",
            get_hateoas: "false",
          }),
        },
        budget,
      );
      if (
        reply.kind === "response" &&
        reply.status === 200 &&
        Value.Check(documentListSchema, reply.body) &&
        positiveId(reply.body.id) === ticketId &&
        reply.body._documents.some(({ id }) => positiveId(id) === result.id)
      )
        return { kind: "attached" };
      return { kind: "uncertain", reason: "invalid_response" };
    },
  };
}
