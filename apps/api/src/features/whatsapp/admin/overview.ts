import { checkDatabase, type Database } from "../../../database.js";
import { withDeadline } from "../../../lifecycle.js";
import { Prisma } from "../../../generated/prisma/client.js";
import type { OperationalEvidence } from "./evidence.js";

const dayMs = 86400000;
const zone = "America/Sao_Paulo";
export const localDay = (date = new Date()) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);

// All supported report dates are in the current Brazilian standard-time era.
export function startOfDay(day: string) {
  return new Date(day + "T00:00:00-03:00");
}

export function reportPeriod(
  query: { from?: string; to?: string },
  now = new Date(),
) {
  const today = localDay(now);
  const to = query.to ?? today;
  const last = startOfDay(to);
  if (!Number.isFinite(+last) || localDay(last) !== to || to > today)
    return null;
  const from = query.from ?? localDay(new Date(+last - 6 * dayMs));
  const start = startOfDay(from);
  if (
    !Number.isFinite(+start) ||
    localDay(start) !== from ||
    last < start ||
    +last - +start >= 92 * dayMs
  )
    return null;
  return { start, end: new Date(+last + dayMs), from, to };
}

export type ReportPeriod = NonNullable<ReturnType<typeof reportPeriod>>;

export async function queues(store: Database, phone: string, now: Date) {
  const fiveAgo = new Date(+now - 5 * 60000);
  const twoAgo = new Date(+now - 2 * 60000);
  const minuteAgo = new Date(+now - 60000);
  const [row] = await store.$queryRaw<
    Array<
      Record<
        | "inbound"
        | "pending"
        | "sending"
        | "sendingOverdue"
        | "delayedInbound"
        | "delayedOutbound"
        | "delayedTicket"
        | "failed"
        | "uncertain"
        | "expired"
        | "ticketPending"
        | "ticketFailed"
        | "ticketUncertain"
        | "attachmentIssues"
        | "noticeIssues",
        number
      >
    >
  >`
    SELECT * FROM (
      SELECT count(*)::int AS inbound, count(*) FILTER (WHERE received_at < ${fiveAgo})::int AS "delayedInbound"
      FROM whatsapp_inbound_messages WHERE business_phone_id = ${phone} AND conversation_processed_at IS NULL
    ) i CROSS JOIN (
      SELECT count(*) FILTER (WHERE state = 'PENDING')::int AS pending,
        count(*) FILTER (WHERE state = 'SENDING')::int AS sending,
        count(*) FILTER (WHERE state = 'SENDING' AND attempt_started_at < ${minuteAgo})::int AS "sendingOverdue",
        count(*) FILTER (WHERE state = 'PENDING' AND available_at < ${twoAgo} AND expires_at > ${now})::int AS "delayedOutbound",
        count(*) FILTER (WHERE state = 'FAILED')::int AS failed,
        count(*) FILTER (WHERE state = 'UNCERTAIN')::int AS uncertain,
        count(*) FILTER (WHERE state = 'EXPIRED')::int AS expired,
        count(*) FILTER (WHERE (payload ? 'closure') AND state IN ('FAILED','UNCERTAIN','EXPIRED'))::int AS "noticeIssues"
      FROM whatsapp_outbound_messages WHERE business_phone_id = ${phone}
      AND state IN ('PENDING','SENDING','FAILED','UNCERTAIN','EXPIRED')
    ) o CROSS JOIN (
      SELECT count(*) FILTER (WHERE state = 'PENDING')::int AS "ticketPending",
        count(*) FILTER (WHERE state = 'PENDING' AND available_at < ${fiveAgo})::int AS "delayedTicket",
        count(*) FILTER (WHERE state = 'FAILED')::int AS "ticketFailed",
        count(*) FILTER (WHERE state = 'UNCERTAIN')::int AS "ticketUncertain",
        count(*) FILTER (WHERE uncertain_attachments > 0 OR
            (ticket_id IS NOT NULL AND state <> 'PENDING' AND attached_count < attachment_count))::int AS "attachmentIssues"
      FROM whatsapp_ticket_submissions WHERE business_phone_id = ${phone}
    ) t
  `;
  return row;
}

export function readWorkers(evidence: OperationalEvidence, now: Date) {
  return ["inbox", "tickets", "dispatch", "closures", "directory"].map(
    (worker) => {
      const id = "worker:" + worker;
      const observed = evidence.read(id);
      if (!observed)
        return { id, state: "unverified" as const, checkedAt: null };
      if (+now - Date.parse(observed.checkedAt) > 5 * 60000)
        return { ...observed, state: "unavailable" as const };
      return observed;
    },
  );
}

async function integrationHealth(
  store: Database,
  evidence: OperationalEvidence,
  now: Date,
) {
  const postgres = await withDeadline(checkDatabase(store), 500).then(
    () => true,
    () => false,
  );
  const workers = readWorkers(evidence, now).filter(
    ({ state }) => state !== "unverified",
  );
  return [
    ...["whatsapp", "glpi", "smtp"].map((id) => {
      const check = evidence.read(id);
      return check && +now - Date.parse(check.checkedAt) <= dayMs
        ? check
        : {
            id,
            state: "unverified" as const,
            checkedAt: check?.checkedAt ?? null,
          };
    }),
    {
      id: "postgres",
      state: postgres ? ("operational" as const) : ("unavailable" as const),
      checkedAt: now.toISOString(),
    },
    {
      id: "workers",
      state:
        workers.length === 0
          ? ("unverified" as const)
          : workers.every(({ state }) => state === "operational")
            ? ("operational" as const)
            : ("degraded" as const),
      checkedAt:
        workers
          .map(({ checkedAt }) => checkedAt ?? "")
          .sort()
          .at(-1) ?? null,
    },
  ];
}

type Counts = {
  sessions: number;
  collaborators: number;
  tickets: number;
  delivered: number;
  terminal: number;
};
async function counts(
  store: Database,
  phone: string,
  { start, end }: ReportPeriod,
) {
  const [row] = await store.$queryRaw<Counts[]>`
    SELECT * FROM (
      SELECT count(*)::int AS sessions, count(DISTINCT glpi_user_id)::int AS collaborators
      FROM whatsapp_support_sessions WHERE business_phone_id=${phone} AND started_at >= ${start} AND started_at < ${end}
    ) s CROSS JOIN (
      SELECT count(DISTINCT ticket_id)::int AS tickets
      FROM whatsapp_ticket_submissions WHERE business_phone_id=${phone} AND opened_at >= ${start} AND opened_at < ${end}
    ) t CROSS JOIN (
      SELECT count(*) FILTER (WHERE state IN ('DELIVERED','READ'))::int AS delivered,
        count(*)::int AS terminal
      FROM whatsapp_outbound_messages WHERE business_phone_id=${phone} AND created_at >= ${start} AND created_at < ${end}
      AND state IN ('DELIVERED','READ','FAILED')
    ) o
  `;
  return row;
}

async function dailySeries(
  store: Database,
  phone: string,
  { from, to, start, end }: ReportPeriod,
) {
  const series = await store.$queryRaw<
    Array<{
      day: string;
      sessions: number;
      tickets: number;
      inbound: number;
      outbound: number;
      failures: number;
    }>
  >`
    WITH events AS (
      SELECT started_at AS instant, 'session' AS kind, 0 AS failure FROM whatsapp_support_sessions
        WHERE business_phone_id = ${phone} AND started_at >= ${start} AND started_at < ${end}
      UNION ALL SELECT opened_at, 'ticket', 0 FROM whatsapp_ticket_submissions
        WHERE business_phone_id = ${phone} AND opened_at >= ${start} AND opened_at < ${end}
      UNION ALL SELECT received_at, 'inbound', 0 FROM whatsapp_inbound_messages
        WHERE business_phone_id = ${phone} AND received_at >= ${start} AND received_at < ${end}
      UNION ALL SELECT created_at, 'outbound', (state IN ('FAILED','UNCERTAIN','EXPIRED'))::int FROM whatsapp_outbound_messages
        WHERE business_phone_id = ${phone} AND created_at >= ${start} AND created_at < ${end} AND attempts > 0
    )
    SELECT to_char(d.day,'YYYY-MM-DD') AS day,
      count(*) FILTER (WHERE kind='session')::int AS sessions, count(*) FILTER (WHERE kind='ticket')::int AS tickets,
      count(*) FILTER (WHERE kind='inbound')::int AS inbound, count(*) FILTER (WHERE kind='outbound')::int AS outbound,
      coalesce(sum(failure),0)::int AS failures
    FROM generate_series(${from}::date::timestamp,${to}::date::timestamp,'1 day') AS d(day)
    LEFT JOIN events e ON (e.instant AT TIME ZONE 'America/Sao_Paulo')::date=d.day::date GROUP BY d.day ORDER BY d.day
  `;
  return series;
}

type CostRow = {
  delivered: number;
  free: number;
  billable: number;
  unknown: number;
  unpriced: number;
  total: string | null;
};
const billFields = Prisma.sql`
  count(*)::int AS delivered, count(*) FILTER (WHERE billing='free')::int AS free,
  count(*) FILTER (WHERE billing='billable')::int AS billable, count(*) FILTER (WHERE billing='unknown')::int AS unknown,
  count(*) FILTER (WHERE billing='billable' AND amount IS NULL)::int AS unpriced,
  sum(CASE WHEN billing='free' THEN 0 WHEN billing='billable' THEN amount END)::text AS total
`;

async function costRows(
  store: Database,
  phone: string,
  period: ReportPeriod,
  currency: string,
) {
  return store.$queryRaw<
    Array<CostRow & { dimension: string | null; key: string | null }>
  >`
    WITH delivered AS (
      SELECT coalesce(m.delivered_at,m.delivery_status_at) AS instant, m.pricing
      FROM whatsapp_outbound_messages m WHERE m.business_phone_id=${phone} AND m.state IN ('DELIVERED','READ')
      AND ((m.delivered_at >= ${period.start} AND m.delivered_at < ${period.end})
        OR (m.delivered_at IS NULL AND m.delivery_status_at >= ${period.start} AND m.delivery_status_at < ${period.end}))
    ), costs AS (
      SELECT coalesce(pricing->>'category','unknown') AS category,
        to_char(instant AT TIME ZONE 'America/Sao_Paulo','YYYY-MM-DD') AS day,
        to_char(instant AT TIME ZONE 'America/Sao_Paulo','YYYY-MM') AS month,
        CASE pricing->>'billable' WHEN 'true' THEN 'billable' WHEN 'false' THEN 'free' ELSE 'unknown' END AS billing,
        rate.unit_amount AS amount
      FROM delivered d
      LEFT JOIN LATERAL (
        SELECT unit_amount FROM whatsapp_pricing_rates
        WHERE market=d.pricing->>'market' AND category=d.pricing->>'category' AND currency=${currency}
        AND effective_from<=d.instant ORDER BY effective_from DESC LIMIT 1
      ) rate ON d.pricing->>'billable'='true'
    )
    SELECT CASE WHEN category IS NOT NULL THEN 'category' WHEN day IS NOT NULL THEN 'day'
        WHEN month IS NOT NULL THEN 'month' END AS dimension,
      coalesce(category,day,month) AS key, ${billFields}
    FROM costs GROUP BY GROUPING SETS ((),(category),(day),(month)) ORDER BY dimension,key
  `;
}

function selectCosts(rows: Awaited<ReturnType<typeof costRows>>) {
  const totals = rows.find(({ dimension }) => dimension === null);
  const summarize = ({
    delivered,
    free,
    billable,
    unknown,
    unpriced,
    total,
  }: CostRow) => ({
    delivered,
    free,
    billable,
    unknown,
    unpriced,
    total:
      total !== null &&
      unknown + unpriced > 0 &&
      new Prisma.Decimal(total).isZero()
        ? null
        : total,
  });
  return {
    totals: summarize(
      totals ?? {
        delivered: 0,
        free: 0,
        billable: 0,
        unknown: 0,
        unpriced: 0,
        total: null,
      },
    ),
    categories: rows
      .filter(({ dimension }) => dimension === "category")
      .map((row) => ({ category: row.key!, ...summarize(row) })),
    daily: rows
      .filter(({ dimension }) => dimension === "day")
      .map((row) => ({ period: row.key!, ...summarize(row) })),
    monthly: rows
      .filter(({ dimension }) => dimension === "month")
      .map((row) => ({ period: row.key!, ...summarize(row) })),
  };
}

export async function financials(
  store: Database,
  phone: string,
  period: ReportPeriod,
  now: Date,
) {
  const settings = await store.whatsAppOperationalSettings.findUnique({
    where: { id: 1 },
  });
  const currency =
    settings?.currency === "USD" ? ("USD" as const) : ("BRL" as const);
  const today = localDay(now);
  const month = reportPeriod(
    { from: today.slice(0, 7) + "-01", to: today },
    now,
  )!;
  const [rows, monthlyRows, volume] = await Promise.all([
    costRows(store, phone, period, currency),
    costRows(store, phone, month, currency),
    counts(store, phone, period),
  ]);
  const { totals, ...series } = selectCosts(rows);
  const monthly = selectCosts(monthlyRows).totals;
  const complete = (row: CostRow) =>
    row.total !== null && row.unknown + row.unpriced === 0
      ? new Prisma.Decimal(row.total)
      : null;
  const estimate = complete(totals);
  const actualMonth = complete(monthly);
  const daysElapsed = Number(today.slice(8));
  const daysInMonth = new Date(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0),
  ).getUTCDate();
  return {
    ...totals,
    ...series,
    currency,
    official: null,
    budget: settings?.budget?.toFixed(6) ?? null,
    forecast:
      actualMonth && daysElapsed > 1
        ? actualMonth.mul(daysInMonth).div(daysElapsed).toFixed(6)
        : null,
    monthTotal: monthly.total,
    budgetPercent:
      actualMonth && settings?.budget
        ? actualMonth.mul(100).div(settings.budget).toNumber()
        : null,
    perSession:
      estimate && volume.sessions && +period.start >= +now - 30 * dayMs
        ? estimate.div(volume.sessions).toFixed(6)
        : null,
    perTicket:
      estimate && volume.tickets
        ? estimate.div(volume.tickets).toFixed(6)
        : null,
  };
}

export async function overview(
  store: Database,
  phone: string,
  period: ReportPeriod,
  evidence: OperationalEvidence,
  now: Date,
) {
  const settings = await store.whatsAppOperationalSettings.findUnique({
    where: { id: 1 },
  });
  const currency =
    settings?.currency === "USD" ? ("USD" as const) : ("BRL" as const);
  const [volume, series, integrations, backlog, rows] = await Promise.all([
    counts(store, phone, period),
    dailySeries(store, phone, period),
    integrationHealth(store, evidence, now),
    queues(store, phone, now),
    costRows(store, phone, period, currency),
  ]);
  return {
    sessions: volume.sessions,
    collaborators: volume.collaborators,
    tickets: volume.tickets,
    deliveryRate:
      volume.terminal === 0 ? null : volume.delivered / volume.terminal,
    integrations,
    series,
    queues: backlog,
    cost: { ...selectCosts(rows).totals, currency },
  };
}
