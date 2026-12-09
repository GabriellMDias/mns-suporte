import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { apiClient } from "../../api-client.js";
import { Button } from "../../components.js";
import {
  adminData,
  adminKey,
  Metric,
  Pager,
  Panel,
  PeriodSelect,
  periodFor,
  purposeLabels,
  QueryState,
  requestMessage,
  shortDate,
  stateLabels,
  Status,
  typeLabels,
  whatsAppNumber,
} from "./shared.js";

const route = getRouteApi("/mensagens");
const labels: Record<string, string> = {
  inbound: "Entradas pendentes",
  pending: "Aguardando envio",
  sending: "Em envio",
  sendingOverdue: "Envio com atraso",
  delayedInbound: "Entradas com atraso",
  delayedOutbound: "Saídas com atraso",
  delayedTicket: "Submissões com atraso",
  failed: "Mensagens com falha",
  uncertain: "Mensagens incertas",
  expired: "Mensagens expiradas",
  ticketPending: "Chamados pendentes",
  ticketFailed: "Chamados com falha",
  ticketUncertain: "Chamados incertos",
  attachmentIssues: "Problemas de anexo",
  noticeIssues: "Problemas em avisos",
};
const workerNames: Record<string, string> = {
  "worker:inbox": "Fluxo de atendimento",
  "worker:tickets": "Submissão de chamados",
  "worker:dispatch": "Envio de mensagens",
  "worker:closures": "Notificações de chamados",
  "worker:directory": "Encerramentos vindos do GLPI",
};

function Reconcile({ draftId }: { draftId: string }) {
  const cache = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (ticketId: number) =>
      adminData(
        await apiClient().POST("/admin/submissions/{id}/reconcile", {
          params: { path: { id: draftId } },
          body: { ticketId },
        }),
      ),
    onSuccess: () => void cache.invalidateQueries({ queryKey: adminKey }),
  });
  return (
    <details className="mns-reconcile">
      <summary>Vincular chamado existente</summary>
      <form
        className="mns-filters"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          mutation.mutate(Number(data.get("ticket")));
        }}
      >
        <label>
          Número no GLPI
          <input
            name="ticket"
            type="number"
            min="1"
            max={Number.MAX_SAFE_INTEGER}
            required
          />
        </label>
        <Button type="submit" pending={mutation.isPending}>
          Verificar e vincular
        </Button>
      </form>
      <p className="mns-muted">
        O GLPI deve confirmar a referência completa do rascunho e o solicitante.
      </p>
      {mutation.isError && (
        <p role="alert" className="mns-error">
          {requestMessage(mutation.error)}
        </p>
      )}
      {mutation.isSuccess && <p role="status">Chamado vinculado.</p>}
    </details>
  );
}

export function MessagesPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const {
    view = "messages",
    id,
    page = 1,
    state,
    submission,
    attachments,
    purpose,
    userId,
    ticketId,
    noticeIssue,
  } = search;
  const period =
    search.from && search.to
      ? { from: search.from, to: search.to }
      : periodFor(7);
  const outgoing = {
    ...period,
    page,
    state,
    purpose,
    userId,
    ticketId,
    noticeIssue,
  };
  const submissionQuery = { page, state: submission, attachments };
  const list = useQuery({
    queryKey: [...adminKey, "messages", outgoing],
    enabled: view === "messages",
    queryFn: async ({ signal }) =>
      adminData(
        await apiClient().GET("/admin/messages", {
          params: { query: outgoing },
          signal,
        }),
      ),
  });
  const content = useQuery({
    queryKey: [...adminKey, "message-content", id],
    enabled: view === "messages" && !!id,
    queryFn: async ({ signal }) =>
      adminData(
        await apiClient().GET("/admin/messages/{id}", {
          params: { path: { id: id! } },
          signal,
        }),
      ),
  });
  const tickets = useQuery({
    queryKey: [...adminKey, "submissions", submissionQuery],
    enabled: view === "submissions",
    queryFn: async ({ signal }) =>
      adminData(
        await apiClient().GET("/admin/submissions", {
          params: { query: submissionQuery },
          signal,
        }),
      ),
  });
  const health = useQuery({
    queryKey: [...adminKey, "health"],
    enabled: view === "queues",
    refetchInterval: 30000,
    queryFn: async ({ signal }) =>
      adminData(await apiClient().GET("/admin/queues", { signal })),
  });
  const pagination = (next: number) =>
    void navigate({ search: { ...search, id: undefined, page: next } });
  return (
    <>
      <div className="mns-heading">
        <h1>Mensagens</h1>
        {view === "messages" && (
          <PeriodSelect
            value={period}
            onChange={(next) =>
              void navigate({
                search: { ...search, ...next, id: undefined, page: 1 },
              })
            }
          />
        )}
      </div>
      <nav aria-label="Monitor de mensagens" className="mns-tabs">
        {(
          [
            ["messages", "Mensagens enviadas"],
            ["queues", "Filas e workers"],
            ["submissions", "Chamados e anexos"],
          ] as const
        ).map(([name, text]) => (
          <Link
            key={name}
            to="/mensagens"
            search={{ view: name }}
            aria-current={view === name ? "page" : undefined}
          >
            {text}
          </Link>
        ))}
      </nav>
      {view === "messages" && (
        <>
          <Panel>
            <form
              className="mns-filters"
              key={JSON.stringify(outgoing)}
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                void navigate({
                  search: {
                    ...search,
                    id: undefined,
                    page: 1,
                    state: (form.get("state") || undefined) as typeof state,
                    purpose: (form.get("purpose") ||
                      undefined) as typeof purpose,
                    userId: Number(form.get("userId")) || undefined,
                    ticketId: Number(form.get("ticketId")) || undefined,
                    noticeIssue: form.has("noticeIssue") || undefined,
                  },
                });
              }}
            >
              <label>
                Estado
                <select name="state" defaultValue={state}>
                  <option value="">Todos</option>
                  {[
                    "PENDING",
                    "SENDING",
                    "ACCEPTED",
                    "SENT",
                    "DELIVERED",
                    "READ",
                    "FAILED",
                    "UNCERTAIN",
                    "EXPIRED",
                  ].map((item) => (
                    <option key={item} value={item}>
                      {stateLabels[item]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Finalidade
                <select name="purpose" defaultValue={purpose}>
                  <option value="">Todas</option>
                  {Object.entries(purposeLabels).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                ID no GLPI
                <input
                  name="userId"
                  type="number"
                  min="1"
                  max={Number.MAX_SAFE_INTEGER}
                  defaultValue={userId}
                />
              </label>
              <label>
                Chamado
                <input
                  name="ticketId"
                  type="number"
                  min="1"
                  max={Number.MAX_SAFE_INTEGER}
                  defaultValue={ticketId}
                />
              </label>
              <label className="mns-check">
                <input
                  type="checkbox"
                  name="noticeIssue"
                  defaultChecked={noticeIssue}
                />
                Apenas avisos com ocorrência
              </label>
              <Button type="submit">Aplicar filtros</Button>
            </form>
          </Panel>
          <Panel title="Operações do WhatsApp">
            <QueryState
              pending={list.isPending}
              error={list.error}
              reload={() => void list.refetch()}
            />
            {list.data?.items.length === 0 && (
              <p className="mns-empty">
                Nenhuma mensagem corresponde aos filtros.
              </p>
            )}
            {!!list.data?.items.length && (
              <div
                className="mns-table-wrap"
                role="region"
                aria-label="Tabela de operações"
                tabIndex={0}
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Referência</th>
                      <th scope="col">Destinatário</th>
                      <th scope="col">Finalidade</th>
                      <th scope="col">Estado</th>
                      <th scope="col">Criação / atualização</th>
                      <th scope="col">Tentativas</th>
                      <th scope="col">Código Meta</th>
                      <th scope="col">Chamado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.data.items.map((item) => (
                      <Fragment key={item.id}>
                        <tr>
                          <th scope="row" title={item.id}>
                            <code>{item.id.slice(0, 8)}</code>
                            <Button
                              className="mns-message-toggle"
                              aria-expanded={id === item.id}
                              onClick={() =>
                                void navigate({
                                  search: {
                                    ...search,
                                    id: id === item.id ? undefined : item.id,
                                  },
                                })
                              }
                            >
                              {id === item.id
                                ? "Ocultar conteúdo"
                                : "Ver conteúdo"}
                            </Button>
                            {item.sessionId && (
                              <small>
                                <Link
                                  to="/atendimentos"
                                  search={{ id: item.sessionId }}
                                >
                                  Ver atendimento
                                </Link>
                              </small>
                            )}
                          </th>
                          <td>
                            {item.phoneNumber
                              ? whatsAppNumber(item.phoneNumber)
                              : item.phone
                                ? "WhatsApp final " + item.phone
                                : "WhatsApp indisponível"}
                            {item.userId && <small>GLPI #{item.userId}</small>}
                            {item.email && (
                              <small className="mns-contact-email">
                                {item.email}
                              </small>
                            )}
                          </td>
                          <td>
                            {purposeLabels[item.purpose]}
                            <small>
                              {typeLabels[item.kind] ?? "Tipo desconhecido"}
                            </small>
                          </td>
                          <td>
                            <Status state={item.state} />
                          </td>
                          <td>
                            {shortDate.format(new Date(item.createdAt))}
                            <small>
                              {shortDate.format(new Date(item.updatedAt))}
                            </small>
                          </td>
                          <td>{item.attempts}</td>
                          <td>{item.errorCode ?? "—"}</td>
                          <td>{item.ticketId ? "#" + item.ticketId : "—"}</td>
                        </tr>
                        {id === item.id && (
                          <tr>
                            <td colSpan={8}>
                              <div className="mns-message-preview">
                                <h3>Conteúdo registrado para envio</h3>
                                <QueryState
                                  pending={content.isPending}
                                  error={content.error}
                                  reload={() => void content.refetch()}
                                />
                                {content.data && (
                                  <>
                                    <p className="mns-user-text">
                                      {content.data.body ??
                                        "Conteúdo indisponível ou protegido."}
                                    </p>
                                    {!!content.data.buttons.length && (
                                      <ul aria-label="Opções da mensagem">
                                        {content.data.buttons.map(
                                          (title, index) => (
                                            <li key={index}>{title}</li>
                                          ),
                                        )}
                                      </ul>
                                    )}
                                    {item.purpose === "closure" && (
                                      <small className="mns-muted">
                                        Avisos enviados por um modelo da Meta
                                        podem ter outra formatação.
                                      </small>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {list.data && (
              <Pager page={page} next={list.data.next} change={pagination} />
            )}
          </Panel>
          <Panel title="Reconciliação de mensagens">
            <p className="mns-muted">
              Para resultados incertos, confira a evidência de entrega na Meta
              usando a referência interna. O webhook assinado atualiza o
              registro quando chega uma confirmação. Um novo envio pode duplicar
              uma mensagem já aceita.
            </p>
          </Panel>
        </>
      )}
      {view === "queues" && (
        <>
          <QueryState
            pending={health.isPending}
            error={health.error}
            reload={() => void health.refetch()}
          />
          {health.data && (
            <>
              <div className="mns-metrics mns-queue-metrics">
                {Object.entries(health.data.queues).map(([key, value]) => (
                  <Metric key={key} label={labels[key]} value={value} />
                ))}
              </div>
              <Panel title="Processamento interno">
                <dl className="mns-integrations">
                  {health.data.workers.map((worker) => (
                    <div key={worker.id}>
                      <dt>{workerNames[worker.id] ?? worker.id}</dt>
                      <dd>
                        {worker.checkedAt && (
                          <time dateTime={worker.checkedAt}>
                            {shortDate.format(new Date(worker.checkedAt))}
                          </time>
                        )}
                        <Status state={worker.state} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </Panel>
            </>
          )}
        </>
      )}
      {view === "submissions" && (
        <>
          <Panel>
            <form
              className="mns-filters"
              key={JSON.stringify(submissionQuery)}
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                void navigate({
                  search: {
                    view,
                    page: 1,
                    submission: (form.get("state") ||
                      undefined) as typeof submission,
                    attachments: form.has("attachments") || undefined,
                  },
                });
              }}
            >
              <label>
                Estado
                <select name="state" defaultValue={submission}>
                  <option value="">Todos</option>
                  {["PENDING", "COMPLETED", "FAILED", "UNCERTAIN"].map(
                    (item) => (
                      <option key={item} value={item}>
                        {stateLabels[item]}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <label className="mns-check">
                <input
                  type="checkbox"
                  name="attachments"
                  defaultChecked={attachments}
                />
                Problemas de anexo
              </label>
              <Button type="submit">Aplicar filtros</Button>
            </form>
          </Panel>
          <Panel title="Submissões ao GLPI">
            <QueryState
              pending={tickets.isPending}
              error={tickets.error}
              reload={() => void tickets.refetch()}
            />
            {tickets.data?.items.length === 0 && (
              <p className="mns-empty">
                Nenhuma submissão corresponde aos filtros.
              </p>
            )}
            {!!tickets.data?.items.length && (
              <div
                className="mns-table-wrap"
                role="region"
                aria-label="Tabela de operações"
                tabIndex={0}
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Referência do rascunho</th>
                      <th scope="col">Colaborador</th>
                      <th scope="col">Chamado</th>
                      <th scope="col">Estado</th>
                      <th scope="col">Anexos confirmados</th>
                      <th scope="col">Atualização</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tickets.data.items.map((item) => (
                      <tr key={item.id}>
                        <th scope="row">
                          <code>{item.id}</code>
                          {item.sessionId && (
                            <small>
                              <Link
                                to="/atendimentos"
                                search={{ id: item.sessionId }}
                              >
                                Ver atendimento
                              </Link>
                            </small>
                          )}
                        </th>
                        <td>GLPI #{item.userId}</td>
                        <td>
                          {item.ticketUrl ? (
                            <a
                              href={item.ticketUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              #{item.ticketId}
                            </a>
                          ) : (
                            (item.ticketId ?? "—")
                          )}
                        </td>
                        <td>
                          <Status state={item.state} />
                          {item.state === "UNCERTAIN" && !item.ticketId && (
                            <Reconcile draftId={item.id} />
                          )}
                        </td>
                        <td>
                          {item.attached}/{item.attachments}
                          {item.uncertainAttachments ? (
                            <small>{item.uncertainAttachments} incertos</small>
                          ) : null}
                        </td>
                        <td>{shortDate.format(new Date(item.updatedAt))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {tickets.data && (
              <Pager page={page} next={tickets.data.next} change={pagination} />
            )}
          </Panel>
          <Panel title="Reconciliação de chamados">
            <p className="mns-muted">
              Se a criação estiver incerta, procure no GLPI a referência
              completa do rascunho e confirme o solicitante. Para anexos
              incertos, confira os documentos no chamado e complemente pelo GLPI
              após verificar o que já foi incluído.
            </p>
          </Panel>
        </>
      )}
    </>
  );
}
