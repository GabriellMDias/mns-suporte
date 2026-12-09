import { useMutation, useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ApiFailure, apiClient } from "../../api-client.js";
import { Button } from "../../components.js";
import {
  adminData,
  formText,
  adminKey,
  fmt,
  Pager,
  Panel,
  phaseLabels,
  QueryState,
  requestMessage,
  shortDate,
  Status,
  typeLabels,
  whatsAppNumber,
} from "./shared.js";

const route = getRouteApi("/atendimentos");
const feedback: Record<string, string> = {
  RESOLVED: "Resolvido",
  NOT_RESOLVED: "Não resolveu",
  SKIPPED: "Pulou a sugestão",
};

const attachmentErrors: Record<number, string> = {
  404: "O anexo expirou ou não está mais disponível.",
  503: "Não foi possível recuperar o anexo pelo WhatsApp. Tente novamente.",
};

function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SessionsPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { page = 1, id, messages = 1, ...filters } = search;
  const list = useQuery({
    queryKey: [...adminKey, "sessions", filters, page],
    queryFn: async ({ signal }) =>
      adminData(
        await apiClient().GET("/admin/support-sessions", {
          params: { query: { ...filters, page } },
          signal,
        }),
      ),
  });
  const detail = useQuery({
    queryKey: [...adminKey, "session-detail", id, messages],
    enabled: !!id,
    queryFn: async ({ signal }) =>
      adminData(
        await apiClient().GET("/admin/support-sessions/{id}", {
          params: { path: { id: id! }, query: { page: messages } },
          signal,
        }),
      ),
  });
  const files = useMutation({
    mutationFn: async ({
      id,
      messageId,
    }: {
      id: string;
      messageId?: string;
    }) => {
      const client = apiClient();
      if (messageId) {
        const result = await client.POST(
          "/admin/support-sessions/{id}/attachments/{messageId}",
          { params: { path: { id, messageId } }, parseAs: "blob" },
        );
        const file = adminData(result);
        const name = /filename="(anexo-[a-f0-9]{8}\.[a-z0-9]{2,5})"/.exec(
          result.response.headers.get("Content-Disposition") ?? "",
        )?.[1];
        saveFile(file, name ?? "anexo-" + messageId.slice(0, 8));
        return;
      }
      const data = adminData(
        await client.POST("/admin/support-sessions/{id}/export", {
          params: { path: { id } },
        }),
      );
      saveFile(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
        "atendimento-" + id + ".json",
      );
    },
  });
  const fileOperation =
    files.variables?.id === id ? files.variables : undefined;
  return (
    <>
      <div className="mns-heading">
        <h1>Atendimentos</h1>
      </div>
      <Panel>
        <form
          className="mns-filters"
          key={JSON.stringify(filters)}
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const userId = Number(form.get("userId")) || undefined;
            const phone = formText(form, "phone") || undefined;
            const state = form.get("state") as typeof search.state;
            const order = form.get("order") as typeof search.order;
            void navigate({
              search: {
                userId,
                phone,
                state: state || undefined,
                order,
                page: 1,
              },
            });
          }}
        >
          <label>
            ID no GLPI
            <input
              name="userId"
              type="number"
              min="1"
              max={Number.MAX_SAFE_INTEGER}
              defaultValue={filters.userId}
            />
          </label>
          <label>
            Final do WhatsApp
            <input
              name="phone"
              type="text"
              inputMode="numeric"
              pattern="[0-9]{4}"
              maxLength={4}
              defaultValue={filters.phone}
            />
          </label>
          <label>
            Situação
            <select name="state" defaultValue={filters.state}>
              <option value="">Todas</option>
              <option value="active">Em andamento</option>
              <option value="closed">Encerrado por inatividade</option>
              <option value="issue">Com ocorrência</option>
            </select>
          </label>
          <label>
            Ordenar
            <select name="order" defaultValue={filters.order ?? "desc"}>
              <option value="desc">Mais recentes</option>
              <option value="asc">Mais antigos</option>
            </select>
          </label>
          <Button type="submit" variant="primary">
            Pesquisar
          </Button>
        </form>
      </Panel>
      <div className="mns-split">
        <Panel title="Atendimentos registrados" className="mns-session-list">
          <QueryState
            pending={list.isPending}
            error={list.error}
            reload={() => void list.refetch()}
          />
          {list.data?.items.length === 0 && (
            <p className="mns-empty">
              Nenhum atendimento encontrado. A lista inclui os atendimentos
              registrados pelo painel e ainda retidos.
            </p>
          )}
          {list.data?.items.map((item) => (
            <Link
              key={item.id}
              to="/atendimentos"
              aria-current={id === item.id ? "true" : undefined}
              search={{ ...search, id: item.id, messages: 1 }}
            >
              <strong>
                {item.userId
                  ? "Usuário GLPI #" + item.userId
                  : "Colaborador não identificado"}
              </strong>
              <small>
                {item.phoneNumber
                  ? whatsAppNumber(item.phoneNumber)
                  : item.phone
                    ? "WhatsApp final " + item.phone
                    : "WhatsApp indisponível"}{" "}
                · {shortDate.format(new Date(item.lastAt))}
              </small>
              {item.email && <small>{item.email}</small>}
              <small>
                {phaseLabels[item.phase] ?? "Etapa desconhecida"} ·{" "}
                {item.active ? "Em andamento" : "Encerrado"}
                {item.ticketId ? " · Chamado #" + item.ticketId : ""}
              </small>
              {item.hasIssue && (
                <span className="mns-warn">Com ocorrência</span>
              )}
            </Link>
          ))}
          {list.data && (
            <Pager
              page={page}
              next={list.data.next}
              change={(next) =>
                void navigate({
                  search: {
                    ...search,
                    page: next,
                    id: undefined,
                    messages: undefined,
                  },
                })
              }
            />
          )}
        </Panel>
        <Panel title="Detalhes do atendimento">
          {!id && (
            <p className="mns-empty">
              Selecione um atendimento para consultar as interações e os
              chamados associados.
            </p>
          )}
          {id && (
            <QueryState
              pending={detail.isPending}
              error={detail.error}
              reload={() => void detail.refetch()}
            />
          )}
          {detail.data && (
            <>
              <div className="mns-between mns-session-actions">
                <p className="mns-muted">
                  Início em{" "}
                  {shortDate.format(new Date(detail.data.session.startedAt))} ·{" "}
                  {phaseLabels[detail.data.session.phase] ??
                    "Etapa desconhecida"}
                </p>
                <Button
                  disabled={files.isPending}
                  pending={
                    !!fileOperation &&
                    !fileOperation.messageId &&
                    files.isPending
                  }
                  onClick={() => files.mutate({ id: detail.data.session.id })}
                >
                  Exportar JSON
                </Button>
              </div>
              {fileOperation && !fileOperation.messageId && files.error && (
                <p role="alert">{requestMessage(files.error)}</p>
              )}
              <div className="mns-record mns-contact">
                <strong>
                  {detail.data.session.userId
                    ? "Usuário GLPI #" + detail.data.session.userId
                    : "Colaborador não identificado"}
                </strong>
                <span>
                  {detail.data.session.phoneNumber
                    ? whatsAppNumber(detail.data.session.phoneNumber)
                    : detail.data.session.phone
                      ? "WhatsApp final " + detail.data.session.phone
                      : "WhatsApp indisponível"}
                </span>
                <span>
                  {detail.data.session.email ?? "E-mail indisponível"}
                </span>
              </div>
              {detail.data.draft && (
                <div className="mns-record">
                  <h3>
                    {detail.data.draft.title ?? "Rascunho e autoatendimento"}
                  </h3>
                  {detail.data.draft.description && (
                    <p className="mns-user-text">
                      {detail.data.draft.description}
                    </p>
                  )}
                  <small>
                    {phaseLabels[detail.data.draft.step] ??
                      "Etapa desconhecida"}{" "}
                    · {fmt(detail.data.draft.attachments)} anexos no rascunho
                  </small>
                  {detail.data.draft.feedback && (
                    <p>
                      Autoatendimento:{" "}
                      {feedback[detail.data.draft.feedback] ??
                        "Resultado desconhecido"}
                    </p>
                  )}
                </div>
              )}
              {detail.data.submissions.map((item) => (
                <div className="mns-record" key={item.id}>
                  <div className="mns-between">
                    {item.ticketUrl ? (
                      <a
                        href={item.ticketUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Chamado #{item.ticketId} no GLPI
                      </a>
                    ) : (
                      <strong>
                        {item.ticketId
                          ? "Chamado #" + item.ticketId
                          : "Submissão " + item.id.slice(0, 8)}
                      </strong>
                    )}
                    <Status state={item.state} />
                  </div>
                  <small>
                    {item.attached} de {item.attachments} anexos confirmados
                    {item.uncertainAttachments
                      ? " · " + item.uncertainAttachments + " incertos"
                      : ""}
                  </small>
                </div>
              ))}
              <h3>Mensagens recentes</h3>
              <p className="mns-muted">
                O conteúdo é exibido conforme a retenção e a proteção de dados
                da identificação. Os anexos podem ser baixados por até 48 horas.
              </p>
              {!detail.data.messages.items.length && (
                <p className="mns-empty">Nenhuma mensagem disponível.</p>
              )}
              <ol className="mns-conversation">
                {detail.data.messages.items.map((item) => (
                  <li className={item.direction} key={item.direction + item.id}>
                    <div className="mns-between">
                      <strong>
                        {item.direction === "inbound"
                          ? "Colaborador"
                          : "MNS Suporte"}
                      </strong>
                      <time dateTime={item.at}>
                        {shortDate.format(new Date(item.at))}
                      </time>
                    </div>
                    <p className="mns-user-text">
                      {item.body ??
                        (item.type === "text"
                          ? "Conteúdo indisponível ou protegido"
                          : (typeLabels[item.type] ?? "Conteúdo indisponível"))}
                    </p>
                    <div className="mns-between">
                      {item.step && (
                        <small>
                          {phaseLabels[item.step] ?? "Etapa desconhecida"}
                        </small>
                      )}
                      {item.state && <Status state={item.state} />}
                    </div>
                    {item.downloadable && (
                      <Button
                        disabled={files.isPending}
                        pending={
                          fileOperation?.messageId === item.id &&
                          files.isPending
                        }
                        onClick={() =>
                          files.mutate({
                            id: detail.data.session.id,
                            messageId: item.id,
                          })
                        }
                      >
                        Baixar anexo
                      </Button>
                    )}
                    {fileOperation?.messageId === item.id && files.error && (
                      <p role="alert">
                        {(files.error instanceof ApiFailure &&
                          attachmentErrors[files.error.status]) ||
                          requestMessage(files.error)}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
              <Pager
                page={messages}
                next={detail.data.messages.next}
                change={(next) =>
                  void navigate({ search: { ...search, messages: next } })
                }
              />
            </>
          )}
        </Panel>
      </div>
    </>
  );
}
