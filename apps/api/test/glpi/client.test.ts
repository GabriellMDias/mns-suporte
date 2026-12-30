import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import {
  clientConfigFrom,
  glpiConfigFrom,
  parseServerConfig,
} from "../../src/config.js";
import { createGlpiClient } from "../../src/integrations/glpi/client.js";

const env = {
  ORION_ENV: "test",
  GLPI_API_URL: "https://glpi.example.test/itsm/apirest.php",
  GLPI_APP_TOKEN: "synthetic-glpi-client-token",
  GLPI_USER_TOKEN: "synthetic-glpi-service-token",
};
const config = glpiConfigFrom(parseServerConfig(env))!;
const userEmail = "employee@example.test";
const ticket = {
  requesterId: 37,
  title: "Impressora",
  description: "Linha 1\nLinha <2> & teste",
};
const row = (
  id: number | string,
  email: string | string[],
  active: number | string | boolean = 1,
) => ({ "2": id, "5": email, "8": active });
const ticketRow = (id: number, status = 2) => ({
  "1": "Legacy ticket " + id,
  "2": String(id),
  "12": String(status),
  "19": "2026-08-20 13:14:15",
});
const ticketSignal = new AbortController().signal;

function page(totalcount: number, data: object[], status = 200) {
  return Response.json({ totalcount, count: data.length, data }, { status });
}

function glpiError(code: string, status: number) {
  return Response.json([code, "synthetic provider detail"], { status });
}

function requestUrl(input: Parameters<typeof fetch>[0]): URL {
  if (!(input instanceof URL)) throw new Error("Expected an absolute URL");
  return input;
}

it("reads e-mail addresses in one bounded directory search for the displayed users", async () => {
  const fetchGlpi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ session_token: "test-session" }))
    .mockResolvedValueOnce(
      page(3, [
        row(37, ["invalid", "EMPLOYEE@example.test"]),
        { "2": 48, "5": null },
        row(49, "another@example.test"),
      ]),
    )
    .mockResolvedValueOnce(glpiError("synthetic_failure", 503));
  const client = createGlpiClient(config, fetchGlpi);

  expect(await client.readUserEmails([37, 48, 50])).toEqual(
    new Map([[37, userEmail]]),
  );
  const request = requestUrl(fetchGlpi.mock.calls[1][0]);
  expect(request.pathname).toBe("/itsm/apirest.php/search/User");
  expect(request.searchParams.get("forcedisplay[1]")).toBe("5");
  expect(request.searchParams.get("criteria[0][searchtype]")).toBe("equals");
  expect(request.searchParams.get("criteria[0][value]")).toBe("37");
  expect(request.searchParams.get("criteria[1][link]")).toBe("OR");
  expect(request.searchParams.get("criteria[1][value]")).toBe("48");
  expect(request.searchParams.get("range")).toBe("0-2");
  expect(await client.readUserEmails([37])).toEqual(new Map());
  expect(fetchGlpi).toHaveBeenCalledTimes(3);
});

it("requires a unique exact match across the three GLPI phone fields", async () => {
  const fetchGlpi = vi.fn<typeof fetch>();
  const client = createGlpiClient(config, fetchGlpi);
  const sender = "5511990000100";
  const candidate = {
    "2": 37,
    "6": null,
    "8": 1,
    "10": null,
    "11": "(11) 99000-0100",
  };
  const other = { ...candidate, "2": 48, "11": "5516990000100" };
  fetchGlpi
    .mockResolvedValueOnce(Response.json({ session_token: "test-session" }))
    .mockResolvedValueOnce(page(2, [candidate, other]))
    .mockResolvedValueOnce(
      page(2, [candidate, { ...other, "10": "+55 (11) 99000-0100" }]),
    )
    .mockResolvedValueOnce(page(1, [{ ...candidate, "8": 0 }]))
    .mockResolvedValueOnce(
      page(1, [{ ...candidate, "11": "(11) 99000-0100 r.2" }]),
    )
    .mockResolvedValueOnce(
      page(1, [{ ...candidate, "11": "(11) 99000-0100", "10": undefined }]),
    )
    .mockResolvedValueOnce(glpiError("synthetic_failure", 503));
  expect(await client.isUniqueActiveUserPhone(sender, 37)).toBe(true);
  const params = requestUrl(fetchGlpi.mock.calls[1][0]).searchParams;
  for (const [index, field] of ["6", "10", "11"].entries()) {
    expect(params.get("criteria[0][criteria][" + index + "][field]")).toBe(
      field,
    );
    expect(params.get("criteria[0][criteria][" + index + "][value]")).toBe(
      "0100",
    );
  }
  expect(params.get("criteria[1][field]")).toBe("8");
  for (let scenario = 0; scenario < 5; scenario++)
    expect(await client.isUniqueActiveUserPhone(sender, 37)).toBe(false);
  const requests = fetchGlpi.mock.calls.length;
  expect(await client.isUniqueActiveUserPhone("11990000100", 37)).toBe(false);
  expect(fetchGlpi).toHaveBeenCalledTimes(requests);
});

it.each([
  { mobile: null, phone2: null, field: "mobile", result: "updated" },
  {
    mobile: "5521980000000",
    phone2: "5521980000001",
    field: "phone",
    result: "updated",
  },
  { mobile: "5521980000000", phone2: null, field: "phone2", result: "updated" },
  {
    mobile: "5521980000000",
    phone2: "5521980000001",
    field: undefined,
    result: "needs_review",
  },
  {
    mobile: null,
    phone2: "(11) 99000-0100",
    field: undefined,
    result: "already_present",
  },
] as const)(
  "adds only an available GLPI phone field ($result, $field)",
  async ({ mobile, phone2, field, result }) => {
    const contact = {
      id: 37,
      phone: result === "needs_review" ? "5521980000002" : null,
      mobile,
      phone2,
      is_active: 1,
      is_deleted: 0,
    };
    const fetchGlpi = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ session_token: "test-session" }))
      .mockResolvedValueOnce(page(0, []))
      .mockResolvedValueOnce(Response.json(contact));
    if (field) {
      fetchGlpi
        .mockRejectedValueOnce(new Error("Simulated lost write response"))
        .mockResolvedValueOnce(
          Response.json({ ...contact, [field]: "+5511990000100" }),
        );
    }
    const client = createGlpiClient(config, fetchGlpi);
    expect(await client.syncVerifiedUserPhone("5511990000100", 37)).toBe(
      result,
    );
    const search = requestUrl(fetchGlpi.mock.calls[1][0]);
    expect(search.searchParams.has("criteria[1][field]")).toBe(false);
    const writes = fetchGlpi.mock.calls.filter(
      ([, init]) => init?.method === "PUT",
    );
    expect(writes).toHaveLength(field ? 1 : 0);
    if (field) {
      const [[target, init]] = writes;
      expect(requestUrl(target).pathname).toBe("/itsm/apirest.php/User/37");
      expect(init?.body).toBe(
        JSON.stringify({ input: { id: 37, [field]: "+5511990000100" } }),
      );
    }
  },
);

it("leaves GLPI unchanged when a different account already has the number", async () => {
  const fetchGlpi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ session_token: "test-session" }))
    .mockResolvedValueOnce(
      page(1, [
        { "2": 48, "6": null, "8": 0, "10": null, "11": "(11) 99000-0100" },
      ]),
    );
  const client = createGlpiClient(config, fetchGlpi);
  expect(await client.syncVerifiedUserPhone("5511990000100", 37)).toBe(
    "needs_review",
  );
  expect(fetchGlpi).toHaveBeenCalledTimes(2);
});

it("scopes open ticket pages and verifies the requester of every candidate before returning it", async () => {
  function providerResponse(input: Parameters<typeof fetch>[0]) {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/initSession"))
      return Response.json({ session_token: "test-session" });
    if (url.pathname.endsWith("/search/Ticket")) {
      expect(url.searchParams.get("criteria[0][field]")).toBe("4");
      expect(url.searchParams.get("criteria[0][value]")).toBe("37");
      expect(url.searchParams.get("criteria[1][value]")).toBe("notold");
      expect(url.searchParams.get("order")).toBe("DESC");
      expect(url.searchParams.get("range")).toBe("0-5");
      expect(url.searchParams.get("is_deleted")).toBe("false");
      const before = url.searchParams.get("criteria[2][value]");
      if (before === "<44") {
        expect(url.searchParams.get("criteria[2][searchtype]")).toBe(
          "contains",
        );
        return page(1, [ticketRow(43)]);
      }
      return page(
        6,
        [48, 47, 46, 45, 44, 43].map((id) => ticketRow(id)),
      );
    }
    const id = Number(url.pathname.split("/").at(-2));
    expect(url.pathname.endsWith("/Ticket_User")).toBe(true);
    expect(url.searchParams.get("searchText[users_id]")).toBe("^37$");
    expect(url.searchParams.get("searchText[type]")).toBe("^1$");
    return Response.json([
      { tickets_id: String(id), users_id: "37", type: "1" },
    ]);
  }
  const fetchGlpi = vi.fn<typeof fetch>((input) =>
    Promise.resolve(providerResponse(input)),
  );
  const client = createGlpiClient(config, fetchGlpi);
  expect(
    await client.readOwnedTickets(37, { kind: "open" }, ticketSignal),
  ).toMatchObject({
    kind: "ready",
    nextBefore: 44,
    tickets: [48, 47, 46, 45, 44].map((id) => ({
      id,
      title: "Legacy ticket " + id,
      status: 2,
    })),
  });
  expect(fetchGlpi).toHaveBeenCalledTimes(8);
  expect(
    await client.readOwnedTickets(
      37,
      { kind: "open", before: 44 },
      ticketSignal,
    ),
  ).toEqual({
    kind: "ready",
    tickets: [
      {
        id: 43,
        title: "Legacy ticket 43",
        status: 2,
        updatedAt: "2026-08-20 13:14:15",
      },
    ],
  });
});

it("requires an exact ticket and requester relation and gives inaccessible and missing details the same result", async () => {
  const fetchGlpi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ session_token: "test-session" }))
    .mockResolvedValueOnce(page(1, [ticketRow(91, 6)]))
    .mockResolvedValueOnce(
      Response.json([{ tickets_id: 91, users_id: 37, type: 1 }]),
    )
    .mockResolvedValueOnce(page(1, [ticketRow(91, 6)]))
    .mockResolvedValueOnce(
      Response.json([
        { tickets_id: 91, users_id: 37, type: 2 },
        { tickets_id: 91, users_id: 37, type: 3 },
        { tickets_id: 91, users_id: 48, type: 1 },
      ]),
    )
    .mockResolvedValueOnce(page(0, []))
    .mockResolvedValueOnce(page(1, [ticketRow(89)]))
    .mockResolvedValueOnce(
      Response.json([{ tickets_id: 91, users_id: 37, type: 1 }]),
    );
  const client = createGlpiClient(config, fetchGlpi);
  expect(
    await client.readOwnedTickets(
      37,
      { kind: "detail", ticketId: 91 },
      ticketSignal,
    ),
  ).toEqual({
    kind: "ready",
    tickets: [
      {
        id: 91,
        title: "Legacy ticket 91",
        status: 6,
        updatedAt: "2026-08-20 13:14:15",
      },
    ],
  });
  const detailQuery = requestUrl(fetchGlpi.mock.calls[1][0]).searchParams;
  expect(detailQuery.get("criteria[1][field]")).toBe("2");
  expect(detailQuery.get("criteria[1][value]")).toBe("91");
  const unavailable = { kind: "ready", tickets: [] };
  expect(
    await client.readOwnedTickets(
      37,
      { kind: "detail", ticketId: 91 },
      ticketSignal,
    ),
  ).toEqual(unavailable);
  expect(
    await client.readOwnedTickets(
      37,
      { kind: "detail", ticketId: 92 },
      ticketSignal,
    ),
  ).toEqual(unavailable);
  expect(
    await client.readOwnedTickets(37, { kind: "open" }, ticketSignal),
  ).toEqual({ kind: "unavailable" });
});

it("requires complete server-only credentials and protects the configured target", () => {
  expect(
    glpiConfigFrom(parseServerConfig({ ORION_ENV: "test" })),
  ).toBeUndefined();
  expect(config).toEqual({
    apiUrl: env.GLPI_API_URL,
    appToken: env.GLPI_APP_TOKEN,
    userToken: env.GLPI_USER_TOKEN,
  });
  expect(clientConfigFrom(parseServerConfig(env))).toEqual({});
  for (const missing of ["GLPI_API_URL", "GLPI_APP_TOKEN", "GLPI_USER_TOKEN"])
    expect(() => parseServerConfig({ ...env, [missing]: undefined })).toThrow(
      "incomplete GLPI integration",
    );
  for (const url of [
    "file:///tmp/glpi",
    "http://glpi.example.test/apirest.php",
    "https://user:password@glpi.example.test/apirest.php",
    "https://glpi.example.test/apirest.php?token=synthetic",
    "https://glpi.example.test/apirest.php#fragment",
  ])
    expect(() => parseServerConfig({ ...env, GLPI_API_URL: url })).toThrow(
      "GLPI URL",
    );
  const loopback = {
    ...env,
    GLPI_API_URL: "http://127.0.0.1:18000/apirest.php",
  };
  expect(glpiConfigFrom(parseServerConfig(loopback))?.apiUrl).toBe(
    loopback.GLPI_API_URL,
  );
  expect(() =>
    parseServerConfig({ ...loopback, ORION_ENV: "production" }),
  ).toThrow("GLPI URL");
});

it.each([403, 503])(
  "keeps a closure lookup retriable when GLPI returns %i for requester relations",
  async (status) => {
    const fetchGlpi = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ session_token: "test-session" }))
      .mockResolvedValueOnce(page(1, [ticketRow(91, 6)]))
      .mockResolvedValueOnce(glpiError("synthetic", status));
    const client = createGlpiClient(config, fetchGlpi);
    expect(
      await client.readOwnedTickets(
        37,
        { kind: "detail", ticketId: 91 },
        ticketSignal,
      ),
    ).toEqual({ kind: "unavailable" });
  },
);

it("checks every page for one exact active email and ignores similar addresses", async () => {
  const fetchGlpi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ session_token: "session-one" }))
    .mockResolvedValueOnce(
      page(
        3,
        [row(1, "employee@example.test.invalid"), row(2, userEmail, "0")],
        206,
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        totalcount: "3",
        count: "1",
        data: {
          "37": row(
            "37",
            ["alias@example.test", "Employee@EXAMPLE.TEST"],
            true,
          ),
        },
      }),
    );
  const client = createGlpiClient(config, fetchGlpi);
  expect(await client.findActiveUserByEmail(" EMPLOYEE@Example.Test ")).toEqual(
    {
      kind: "found",
      userId: 37,
      email: userEmail,
    },
  );
  expect(fetchGlpi.mock.calls).toHaveLength(3);

  const [loginUrl, login] = fetchGlpi.mock.calls[0];
  expect(requestUrl(loginUrl).pathname).toBe("/itsm/apirest.php/initSession");
  expect(new Headers(login?.headers).get("authorization")).toBe(
    "user_token " + config.userToken,
  );
  expect(new Headers(login?.headers).get("session-token")).toBeNull();
  for (const [input, options] of fetchGlpi.mock.calls.slice(1)) {
    const lookup = requestUrl(input);
    expect(lookup.pathname).toBe("/itsm/apirest.php/search/User");
    expect(lookup.searchParams.get("criteria[0][value]")).toBe(userEmail);
    expect(lookup.searchParams.get("criteria[1][field]")).toBe("8");
    expect(lookup.searchParams.getAll("forcedisplay[1]")).toEqual(["5"]);
    const headers = new Headers(options?.headers);
    expect(headers.get("app-token")).toBe(config.appToken);
    expect(headers.get("session-token")).toBe("session-one");
    expect(headers.get("authorization")).toBeNull();
    expect(options?.redirect).toBe("error");
  }
  expect(requestUrl(fetchGlpi.mock.calls[1][0]).searchParams.get("range")).toBe(
    "0-49",
  );
  expect(requestUrl(fetchGlpi.mock.calls[2][0]).searchParams.get("range")).toBe(
    "2-51",
  );
});

it("leaves ambiguous, absent, malformed or incomplete directory results unlinked", async () => {
  const fetchGlpi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ session_token: "session-one" }))
    .mockResolvedValueOnce(page(2, [row(1, userEmail)], 206))
    .mockResolvedValueOnce(page(2, [row(2, userEmail)]))
    .mockResolvedValueOnce(Response.json({ totalcount: 0, count: 0 }))
    .mockResolvedValueOnce(page(2, [row(1, userEmail)], 206))
    .mockResolvedValueOnce(page(2, [row(1, userEmail)]))
    .mockResolvedValueOnce(page(1, [{ "2": 37, "5": userEmail }]))
    .mockResolvedValueOnce(glpiError("ERROR_RIGHT_MISSING", 403));
  const client = createGlpiClient(config, fetchGlpi);
  expect(await client.findActiveUserByEmail("invalid address")).toEqual({
    kind: "invalid_email",
  });
  expect(fetchGlpi).not.toHaveBeenCalled();
  expect(await client.findActiveUserByEmail(userEmail)).toEqual({
    kind: "ambiguous",
  });
  expect(await client.findActiveUserByEmail(userEmail)).toEqual({
    kind: "not_found",
  });
  for (let invalid = 0; invalid < 2; invalid++)
    expect(await client.findActiveUserByEmail(userEmail)).toEqual({
      kind: "unavailable",
      reason: "invalid_response",
    });
  expect(await client.findActiveUserByEmail(userEmail)).toEqual({
    kind: "unavailable",
    reason: "permission",
  });
});

it("shares session creation and does not let a late expired-session response reset a new session", async () => {
  let logins = 0;
  let expired = false;
  const releaseLate = Promise.withResolvers<void>();
  const fetchGlpi = vi
    .fn<typeof fetch>()
    .mockImplementation(async (input, options) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/initSession"))
        return Response.json({ session_token: "session-" + ++logins });
      const token = new Headers(options?.headers).get("session-token");
      const email = url.searchParams.get("criteria[0][value]") ?? "";
      if (expired && token === "session-1") {
        if (email.startsWith("late@")) await releaseLate.promise;
        return glpiError("ERROR_SESSION_TOKEN_INVALID", 401);
      }
      if (token === "session-2") releaseLate.resolve();
      return page(1, [row(37, email)]);
    });
  const client = createGlpiClient(config, fetchGlpi);
  expect(
    (
      await Promise.all([
        client.findActiveUserByEmail(userEmail),
        client.findActiveUserByEmail("late@example.test"),
      ])
    ).map(({ kind }) => kind),
  ).toEqual(["found", "found"]);
  expect(logins).toBe(1);

  expired = true;
  expect(
    (
      await Promise.all([
        client.findActiveUserByEmail(userEmail),
        client.findActiveUserByEmail("late@example.test"),
      ])
    ).map(({ kind }) => kind),
  ).toEqual(["found", "found"]);
  expect(logins).toBe(2);
  const attempts = fetchGlpi.mock.calls.filter(([input]) =>
    requestUrl(input).pathname.endsWith("/search/User"),
  );
  expect(attempts).toHaveLength(6);
});

it("keeps write acceptance, rejection and unknown outcomes distinct without resending", async () => {
  const fetchGlpi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(glpiError("ERROR_GLPI_LOGIN_USER_TOKEN", 401))
    .mockResolvedValueOnce(Response.json({ session_token: "session-one" }))
    .mockResolvedValueOnce(glpiError("ERROR_SESSION_TOKEN_INVALID", 401))
    .mockResolvedValueOnce(Response.json({ session_token: "session-two" }))
    .mockResolvedValueOnce(Response.json({ id: "409" }, { status: 201 }))
    .mockResolvedValueOnce(glpiError("ERROR_RIGHT_MISSING", 403))
    .mockResolvedValueOnce(glpiError("ERROR_GLPI_ADD", 400))
    .mockResolvedValueOnce(
      Response.json({ unexpected: "success without ID" }, { status: 201 }),
    )
    .mockRejectedValueOnce(new Error("synthetic socket lost after write"));
  const client = createGlpiClient(config, fetchGlpi);
  expect(await client.createTicket({ ...ticket, requesterId: 0 })).toEqual({
    kind: "not_sent",
    reason: "invalid_input",
  });
  expect(fetchGlpi).not.toHaveBeenCalled();
  expect(await client.createTicket(ticket)).toEqual({
    kind: "not_sent",
    reason: "permission",
  });
  expect(await client.createTicket(ticket)).toEqual({
    kind: "rejected",
    reason: "session",
  });
  expect(fetchGlpi.mock.calls).toHaveLength(3);
  expect(await client.createTicket(ticket)).toEqual({
    kind: "created",
    ticketId: 409,
  });
  expect(await client.createTicket(ticket)).toEqual({
    kind: "rejected",
    reason: "permission",
  });
  expect(await client.createTicket(ticket)).toEqual({
    kind: "uncertain",
    reason: "invalid_response",
  });
  expect(await client.createTicket(ticket)).toEqual({
    kind: "uncertain",
    reason: "invalid_response",
  });
  expect(await client.createTicket(ticket)).toEqual({
    kind: "uncertain",
    reason: "transport",
  });
  expect(fetchGlpi.mock.calls).toHaveLength(9);

  const [input, options] = fetchGlpi.mock.calls[4];
  expect(requestUrl(input).pathname).toBe("/itsm/apirest.php/Ticket");
  expect(options?.method).toBe("POST");
  expect(options?.body).toBe(
    JSON.stringify({
      input: {
        name: "Impressora",
        content: "Linha 1<br>Linha &lt;2&gt; &amp; teste",
        _users_id_requester: 37,
      },
    }),
  );
  expect(new Headers(options?.headers).get("authorization")).toBeNull();
});

it("bounds a dispatched write and leaves a timeout uncertain", async () => {
  const fetchGlpi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ session_token: "session-one" }))
    .mockImplementation(
      (_input, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => reject(new Error("synthetic time limit")),
            { once: true },
          );
        }),
    );
  const startedAt = Date.now();
  expect(
    await createGlpiClient(config, fetchGlpi).createTicket(ticket),
  ).toEqual({
    kind: "uncertain",
    reason: "timeout",
  });
  expect(Date.now() - startedAt).toBeLessThan(6000);
  expect(fetchGlpi.mock.calls).toHaveLength(2);
}, 8000);

it("does not follow a provider redirect on the real HTTP transport", async () => {
  let redirected = false;
  const server = createServer((request, response) => {
    if (request.url === "/glpi/apirest.php/initSession") {
      response.writeHead(302, { location: "/unexpected" }).end();
    } else {
      redirected = true;
      response.writeHead(200).end('{"session_token":"unrelated"}');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing local fixture port");
    const loopback = glpiConfigFrom(
      parseServerConfig({
        ...env,
        GLPI_API_URL: "http://127.0.0.1:" + address.port + "/glpi/apirest.php",
      }),
    )!;
    expect(
      await createGlpiClient(loopback).findActiveUserByEmail(userEmail),
    ).toEqual({
      kind: "unavailable",
      reason: "transport",
    });
    expect(redirected).toBe(false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

it("reads only eligible public ticket replies and the current accepted solution", async () => {
  const solvedate = "2026-11-26 11:00:00";
  const item = { itemtype: "Ticket", items_id: 44 };
  const provider = (...[input, init]: Parameters<typeof fetch>) => {
    const url = requestUrl(input);
    expect(init?.method).toBe("GET");
    if (url.pathname.endsWith("/initSession"))
      return Response.json({ session_token: "test-session" });
    if (url.pathname.endsWith("/Ticket_User"))
      return Response.json([{ tickets_id: 44, users_id: 52, type: 2 }]);
    if (url.pathname.endsWith("/ITILFollowup"))
      return Response.json([
        {
          ...item,
          id: 4,
          users_id: 52,
          is_private: 0,
          content: "<p>First &amp; second</p><p>Done.</p>",
        },
        {
          ...item,
          id: 5,
          users_id: 52,
          is_private: 1,
          content: "Private notes",
        },
        {
          ...item,
          id: 6,
          users_id: 37,
          is_private: 0,
          content: "Requester message",
        },
        {
          ...item,
          id: 7,
          users_id: 58,
          is_private: 0,
          timeline_position: 4,
          content: "Another technician",
        },
      ]);
    if (url.pathname.endsWith("/ITILSolution"))
      return Response.json([
        {
          ...item,
          id: 11,
          date_creation: solvedate,
          status: 4,
          content: "Rejected solution",
        },
        {
          ...item,
          id: 12,
          date_creation: solvedate,
          status: 3,
          is_private: 1,
          content: "Private solution",
        },
        {
          ...item,
          id: 13,
          date_creation: "2026-11-20 11:00:00",
          status: 3,
          content: "Previous solution",
        },
        {
          ...item,
          id: 14,
          date_creation: solvedate,
          status: 3,
          content: "<p>Relat&oacute;rio atualizado</p>",
        },
      ]);
    if (url.pathname.endsWith("/User/52"))
      return Response.json({ id: 52, firstname: "José Carlos" });
    if (url.pathname.endsWith("/User/61"))
      return Response.json({ id: 61, firstname: "Ana" });
    const log = {
      ...item,
      date_mod: solvedate,
      id_search_option: "12",
      new_value: "6",
    };
    return Response.json({
      id: 44,
      status: 6,
      solvedate,
      closedate: solvedate,
      _logs: url.searchParams.get("with_logs")
        ? {
            9: { ...log, id: 9, user_name: "Silva Ana (61)" },
            8: { ...log, id: 8, user_name: "Carlos José (52)" },
            10: {
              ...log,
              id: 10,
              id_search_option: 1,
              user_name: "Carlos José (52)",
            },
          }
        : undefined,
    });
  };
  const fetchGlpi: typeof fetch = (...args) =>
    Promise.resolve(provider(...args));
  const result = await createGlpiClient(config, fetchGlpi).readTicketActivity(
    44,
    6,
    3,
    ticketSignal,
  );
  expect(result).toEqual({
    followups: [
      { id: 4, author: "José", text: "First & second\nDone." },
      { id: 5 },
      { id: 6 },
      { id: 7, text: "Another technician" },
    ],
    closedAt: solvedate,
    statusAuthor: "Ana",
    solution: "Relatório atualizado",
  });
});

it.each([
  { user_name: "cron" },
  { user_name: "Silva Ana (61)", date_mod: "2026-11-25 10:00:00" },
  { user_name: "Silva Ana (61) impersonated by José (52)" },
  { user_name: null },
])("omits uncertain closure attribution for %o", async (latest) => {
  const closedAt = "2026-11-26 11:00:00";
  const log = {
    itemtype: "Ticket",
    items_id: 44,
    id_search_option: 12,
    new_value: 6,
    date_mod: closedAt,
  };
  const provider = (input: Parameters<typeof fetch>[0]) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/initSession"))
      return Response.json({ session_token: "test-session" });
    if (url.pathname.endsWith("/ITILSolution")) return Response.json([]);
    if (url.pathname.includes("/User/"))
      return Response.json({
        id: Number(url.pathname.split("/").at(-1)),
        firstname: "Ana",
      });
    return Response.json({
      id: 44,
      status: 6,
      closedate: closedAt,
      _logs: [
        { ...log, id: 2, ...latest },
        { ...log, id: 1, user_name: "Silva Ana (61)" },
      ],
    });
  };
  const client = createGlpiClient(config, (input) =>
    Promise.resolve(provider(input)),
  );
  expect(
    await client.readClosureSolution(44, undefined, ticketSignal, closedAt),
  ).toEqual({ solution: undefined, statusAuthor: undefined });
});

it("chooses Phone, then Phone 2, then Mobile for closure and rejects a shared contact", async () => {
  const contact = {
    id: 37,
    is_active: 1,
    is_deleted: 0,
    phone: "+55 15 99843-0100",
    phone2: "(15) 99843-0200",
    mobile: "5515998430300",
  };
  const candidate = {
    "2": 37,
    "8": 1,
    "6": contact.phone,
    "10": contact.phone2,
    "11": contact.mobile,
  };
  const fetchGlpi = vi.fn<typeof fetch>();
  const client = createGlpiClient(config, fetchGlpi);
  fetchGlpi
    .mockResolvedValueOnce(Response.json({ session_token: "test-session" }))
    .mockResolvedValueOnce(Response.json(contact))
    .mockResolvedValueOnce(page(1, [candidate]))
    .mockResolvedValueOnce(Response.json(contact))
    .mockResolvedValueOnce(
      page(2, [
        candidate,
        { ...candidate, "2": 48, "6": null, "10": null, "11": contact.phone },
      ]),
    )
    .mockResolvedValueOnce(page(1, [candidate]))
    .mockResolvedValueOnce(
      Response.json({ ...contact, phone: "", phone2: null }),
    )
    .mockResolvedValueOnce(page(1, [candidate]));
  expect(await client.readClosurePhone(37, ticketSignal)).toBe("5515998430100");
  expect(await client.readClosurePhone(37, ticketSignal)).toBe("5515998430200");
  expect(await client.readClosurePhone(37, ticketSignal)).toBe("5515998430300");
});
