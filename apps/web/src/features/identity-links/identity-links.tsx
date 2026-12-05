import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import type { paths } from "@mns-suporte/sdk";
import { apiClient, ApiFailure } from "../../api-client.js";
import { Button, TextField } from "../../components.js";
import { adminData, adminKey, shortDate } from "../admin/shared.js";
import "./identity-links.css";

const route = getRouteApi("/ti/vinculos");
const linksKey = [...adminKey, "identity-links"] as const;
type LinkRecord =
  paths["/admin/whatsapp/identity-links"]["get"]["responses"][200]["content"]["application/json"]["items"][number];
const statusLabels = {
  active: "Ativo",
  expired: "Expirado",
  revoked: "Revogado",
} as const;

function readFailure(error: unknown) {
  if (!(error instanceof ApiFailure))
    return "Não foi possível consultar os vínculos.";
  if (error.status === 401) return "Sua sessão expirou.";
  if (error.status === 403)
    return "Seu acesso não permite consultar os vínculos.";
  if (error.status === 503) return "A autenticação da TI está indisponível.";
  return "Não foi possível consultar os vínculos.";
}

function revokeFailure(error: unknown) {
  if (error instanceof ApiFailure && error.status === 403)
    return "Seu acesso não permite revogar vínculos.";
  if (error instanceof ApiFailure && error.status === 401)
    return "Sua sessão expirou.";
  return "Consulte a lista atual antes de tentar revogar novamente.";
}

export function IdentityLinksPage() {
  const { glpiUserId, after } = route.useSearch();
  return (
    <>
      <div className="mns-heading">
        <h1>Vínculos de WhatsApp</h1>
        <Link to="/configuracoes">Voltar a configurações</Link>
      </div>
      <LinkSession
        key={String(glpiUserId ?? "") + ":" + (after ?? "")}
        glpiUserId={glpiUserId}
        after={after}
      />
    </>
  );
}

function LinkSession({
  glpiUserId,
  after,
}: {
  glpiUserId?: number;
  after?: string;
}) {
  const [input, setInput] = useState(String(glpiUserId ?? ""));
  const [selected, setSelected] = useState<LinkRecord>();
  const [feedback, setFeedback] = useState("");
  const navigate = route.useNavigate();
  const queryClient = useQueryClient();
  const key = [...linksKey, glpiUserId, after] as const;
  const list = useQuery({
    queryKey: key,
    enabled: glpiUserId !== undefined,
    queryFn: async ({ signal }) =>
      adminData(
        await apiClient().GET("/admin/whatsapp/identity-links", {
          params: { query: { glpiUserId: glpiUserId!, after } },
          signal,
        }),
      ),
  });
  const revoke = useMutation({
    mutationFn: async (linkId: string) =>
      adminData(
        await apiClient().POST(
          "/admin/whatsapp/identity-links/{linkId}/revoke",
          {
            params: { path: { linkId } },
          },
        ),
      ),
  });

  const page = list.isError ? undefined : list.data;

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = Number(input);
    if (!Number.isSafeInteger(id) || id < 1) return;
    setFeedback("");
    if (glpiUserId === id && !after) void list.refetch();
    else void navigate({ search: { glpiUserId: id } });
  }

  function dropLink() {
    if (!selected || revoke.isPending) return;
    const id = selected.id;
    revoke.mutate(id, {
      onSuccess: () => {
        setSelected(undefined);
        setFeedback("Vínculo revogado.");
        void queryClient.invalidateQueries({ queryKey: linksKey });
      },
      onError: () => setSelected(undefined),
    });
  }

  const id = Number(input);
  return (
    <>
      <form
        className="mns-panel identity-links-panel identity-links-search"
        onSubmit={search}
      >
        <TextField
          label="ID do usuário no GLPI"
          inputMode="numeric"
          pattern="[1-9][0-9]*"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          required
        />
        <Button
          type="submit"
          variant="primary"
          pending={list.isFetching}
          disabled={!Number.isSafeInteger(id) || id < 1 || revoke.isPending}
        >
          Consultar
        </Button>
      </form>
      {glpiUserId !== undefined && (
        <section
          className="mns-panel identity-links-panel"
          aria-labelledby="identity-results"
        >
          <h2 id="identity-results">Vínculos do usuário {glpiUserId}</h2>
          {feedback && <p role="status">{feedback}</p>}
          {list.isPending && <p role="status">Carregando vínculos…</p>}
          {list.isError && <p role="alert">{readFailure(list.error)}</p>}
          {revoke.isError && (
            <div role="alert">
              <p>{revokeFailure(revoke.error)}</p>
              <Button
                onClick={() => {
                  revoke.reset();
                  void list.refetch();
                }}
              >
                Recarregar lista
              </Button>
            </div>
          )}
          {page && page.items.length === 0 && (
            <p className="empty-state">Nenhum vínculo encontrado.</p>
          )}
          {page && page.items.length > 0 && (
            <div
              className="identity-table-wrap"
              role="region"
              aria-label="Tabela de vínculos"
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">WhatsApp</th>
                    <th scope="col">Situação</th>
                    <th scope="col">Verificado em</th>
                    <th scope="col">Validade</th>
                    <th scope="col">Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((link) => (
                    <tr key={link.id}>
                      <th scope="row">
                        {link.phoneLastFour
                          ? "Final " + link.phoneLastFour
                          : "Telefone oculto"}
                        <span className="identity-reference">
                          {link.id.slice(0, 8)}
                        </span>
                      </th>
                      <td>{statusLabels[link.status]}</td>
                      <td>{shortDate.format(new Date(link.verifiedAt))}</td>
                      <td>{shortDate.format(new Date(link.expiresAt))}</td>
                      <td>
                        {link.status === "active" ? (
                          <Button
                            aria-label={
                              "Revogar vínculo " +
                              (link.phoneLastFour ?? link.id.slice(0, 8))
                            }
                            disabled={revoke.isPending || revoke.isError}
                            onClick={() => {
                              setFeedback("");
                              setSelected(link);
                            }}
                          >
                            Revogar
                          </Button>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {selected && (
            <section
              className="identity-revoke"
              aria-label="Confirmar revogação"
            >
              <p>
                Revogar o vínculo{" "}
                {selected.phoneLastFour
                  ? "do número com final " + selected.phoneLastFour
                  : selected.id.slice(0, 8)}
                ? Esse WhatsApp precisará se verificar novamente.
              </p>
              <div className="identity-actions">
                <Button
                  onClick={() => setSelected(undefined)}
                  disabled={revoke.isPending}
                >
                  Cancelar
                </Button>
                <Button
                  variant="primary"
                  pending={revoke.isPending}
                  onClick={dropLink}
                >
                  Confirmar revogação
                </Button>
              </div>
            </section>
          )}
          {(after || page?.next) && (
            <div className="pagination">
              <Button
                disabled={!after || revoke.isPending}
                onClick={() => void navigate({ search: { glpiUserId } })}
              >
                Primeira página
              </Button>
              <Button
                disabled={!page?.next || revoke.isPending}
                onClick={() =>
                  void navigate({
                    search: { glpiUserId, after: page?.next ?? undefined },
                  })
                }
              >
                Próxima página
              </Button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
