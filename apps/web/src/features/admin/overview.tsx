import { getRouteApi, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { paths } from "@mns-suporte/sdk";
import { apiClient } from "../../api-client.js";
import {
  adminData,
  adminKey,
  fmt,
  Metric,
  money,
  Panel,
  periodFor,
  PeriodSelect,
  QueryState,
  shortDate,
  Status,
} from "./shared.js";

const route = getRouteApi("/");
type Overview =
  paths["/admin/overview"]["get"]["responses"][200]["content"]["application/json"];
type Point = Overview["series"][number];
const dateLabel = new Intl.DateTimeFormat("pt-BR", {
  weekday: "short",
  day: "numeric",
  month: "numeric",
  timeZone: "UTC",
});
const integrationLabels: Record<string, string> = {
  whatsapp: "WhatsApp Cloud API",
  glpi: "GLPI",
  smtp: "SMTP",
  postgres: "PostgreSQL",
  workers: "Processamento interno",
};

function Chart({
  points,
  series,
  title,
}: {
  points: Point[];
  series: readonly (readonly [Exclude<keyof Point, "day">, string])[];
  title: string;
}) {
  const max = Math.max(
    1,
    ...points.flatMap((point) => series.map(([key]) => point[key])),
  );
  const step = max <= 5 ? 1 : Math.ceil(max / 4);
  const scale = Math.ceil(max / step) * step;
  const marks = Array.from(
    { length: scale / step + 1 },
    (_, index) => scale - index * step,
  );
  if (
    !points.length ||
    points.every((point) => series.every(([key]) => !point[key]))
  )
    return (
      <Panel title={title}>
        <p className="mns-empty">Nenhum registro para o período selecionado.</p>
      </Panel>
    );
  return (
    <Panel title={title} className="mns-chart">
      <div
        className="mns-chart-scroll"
        role="region"
        aria-label={title}
        tabIndex={0}
      >
        <div
          className="mns-plot"
          role="img"
          aria-label={title}
          style={{ minWidth: Math.max(290, points.length * 38) }}
        >
          <div className="mns-gridlines" aria-hidden="true">
            {marks.map((mark) => (
              <span key={mark}>{fmt(mark)}</span>
            ))}
          </div>
          <div className="mns-bars" aria-hidden="true">
            {points.map((point) => (
              <div className="mns-bar-group" key={point.day}>
                <div className="mns-bar-stack">
                  {series.map(([key, label], index) => (
                    <span
                      key={key}
                      className={"mns-bar mns-series-" + index}
                      title={label + ": " + fmt(point[key])}
                      style={{ height: (point[key] * 100) / scale + "%" }}
                    />
                  ))}
                </div>
                <span className="mns-axis-day">
                  {points.length <= 14 ||
                  Number(point.day.slice(8)) % 5 === 0 ? (
                    <>
                      <span className="mns-axis-full">
                        {dateLabel.format(new Date(point.day))}
                      </span>
                      <span className="mns-axis-compact">
                        {point.day.slice(8) + "/" + point.day.slice(5, 7)}
                      </span>
                    </>
                  ) : (
                    ""
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="mns-chart-legend">
        {series.map(([key, label], index) => (
          <span key={key}>
            <i className={"mns-series-" + index} />
            {label}
          </span>
        ))}
      </div>
      <details className="mns-chart-data">
        <summary>Ver dados do gráfico</summary>
        <div
          className="mns-table-wrap"
          role="region"
          aria-label="Dados do gráfico"
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                <th scope="col">Data</th>
                {series.map(([key, label]) => (
                  <th scope="col" key={key}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.map((point) => (
                <tr key={point.day}>
                  <th scope="row">{dateLabel.format(new Date(point.day))}</th>
                  {series.map(([key]) => (
                    <td key={key}>{fmt(point[key])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Panel>
  );
}

function Occurrences({
  queues,
  integrations,
}: {
  queues: Overview["queues"];
  integrations: Overview["integrations"];
}) {
  const items = [
    ["Mensagens com falha", queues.failed, { state: "FAILED" }],
    [
      "Mensagens com resultado incerto",
      queues.uncertain,
      { state: "UNCERTAIN" },
    ],
    [
      "Chamados com resultado incerto",
      queues.ticketUncertain,
      { view: "submissions", submission: "UNCERTAIN" },
    ],
    [
      "Chamados com falha",
      queues.ticketFailed,
      { view: "submissions", submission: "FAILED" },
    ],
    [
      "Submissões com problemas de anexo",
      queues.attachmentIssues,
      { view: "submissions", attachments: true },
    ],
    [
      "Notificações com falha, expiradas ou incertas",
      queues.noticeIssues,
      { noticeIssue: true },
    ],
    [
      "Mensagens e tarefas com atraso",
      queues.delayedInbound +
        queues.delayedOutbound +
        queues.delayedTicket +
        queues.sendingOverdue,
      { view: "queues" },
    ],
  ] as const;
  const current = items.filter(([, count]) => count > 0);
  const issues = integrations.filter(
    ({ state }) => state === "degraded" || state === "unavailable",
  );
  const to = periodFor(92);
  return (
    <Panel title="Ocorrências operacionais">
      {!current.length && !issues.length ? (
        <p className="mns-empty">Nenhuma ocorrência pendente.</p>
      ) : (
        <ul className="mns-occurrences">
          {current.map(([label, count, search]) => (
            <li key={label}>
              <Link to="/mensagens" search={{ ...to, ...search }}>
                <i aria-hidden="true" />
                {label}
                <strong>{fmt(count)}</strong>
              </Link>
            </li>
          ))}
          {issues.map(({ id, state }) => (
            <li key={id}>
              <Link to="/mensagens" search={{ view: "queues" }}>
                <i aria-hidden="true" />
                {integrationLabels[id]}
                <Status state={state} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function OverviewPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const period =
    search.from && search.to
      ? { from: search.from, to: search.to }
      : periodFor(7);
  const query = useQuery({
    queryKey: [...adminKey, "overview", period],
    refetchInterval: 30000,
    queryFn: async ({ signal }) =>
      adminData(
        await apiClient().GET("/admin/overview", {
          params: { query: period },
          signal,
        }),
      ),
  });
  const data = query.data;
  return (
    <>
      <div className="mns-heading">
        <h1>Visão geral</h1>
        <PeriodSelect
          value={period}
          onChange={(next) => void navigate({ search: next })}
        />
      </div>
      <QueryState
        pending={query.isPending}
        error={query.error}
        reload={() => void query.refetch()}
      />
      {data && (
        <>
          <div className="mns-metrics">
            <Metric
              label="Chamados abertos"
              value={fmt(data.tickets)}
              note="Abertura confirmada no GLPI"
            />
            <Metric
              label="Atendimentos"
              value={fmt(data.sessions)}
              note={fmt(data.collaborators) + " colaboradores identificados"}
            />
            <Metric
              label="Taxa de entrega"
              value={
                data.deliveryRate === null
                  ? "Indisponível"
                  : data.deliveryRate.toLocaleString("pt-BR", {
                      style: "percent",
                      maximumFractionDigits: 1,
                    })
              }
              note="Entre mensagens com entrega ou falha confirmada"
            />
            <Metric
              label="Custo estimado"
              value={money(data.cost.total, data.cost.currency)}
              note={
                data.cost.unknown + data.cost.unpriced
                  ? "Cobertura parcial · " +
                    fmt(data.cost.unknown + data.cost.unpriced) +
                    " sem valor"
                  : "WhatsApp · Meta"
              }
            />
          </div>
          <Chart
            title="Volume de atendimento"
            points={data.series}
            series={[
              ["sessions", "Atendimentos"],
              ["tickets", "Chamados"],
            ]}
          />
          <Panel title="Integrações">
            <dl className="mns-integrations">
              {data.integrations.map(({ id, state, checkedAt }) => (
                <div key={id}>
                  <dt>{integrationLabels[id] ?? id}</dt>
                  <dd>
                    {checkedAt && (
                      <time dateTime={checkedAt}>
                        {shortDate.format(new Date(checkedAt))}
                      </time>
                    )}
                    <Status state={state} />
                  </dd>
                </div>
              ))}
            </dl>
          </Panel>
          <Occurrences queues={data.queues} integrations={data.integrations} />
          <Chart
            title="Mensagens e falhas por data de registro"
            points={data.series}
            series={[
              ["inbound", "Recebidas"],
              ["outbound", "Tentativas de envio"],
              ["failures", "Falhas, incertezas e expirações"],
            ]}
          />
        </>
      )}
    </>
  );
}
