import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { paths } from "@mns-suporte/sdk";
import { apiClient } from "../../api-client.js";
import { Button, TextField } from "../../components.js";
import {
  adminData,
  formText,
  adminKey,
  categoryLabels,
  fmt,
  Metric,
  money,
  Panel,
  periodFor,
  PeriodSelect,
  QueryState,
  requestMessage,
  today,
} from "./shared.js";

const costsRoute = getRouteApi("/custos");
type Settings =
  paths["/admin/settings"]["get"]["responses"][200]["content"]["application/json"];
type SettingsInput =
  paths["/admin/settings"]["put"]["requestBody"]["content"]["application/json"];
type RateInput =
  paths["/admin/pricing-rates"]["post"]["requestBody"]["content"]["application/json"];
const settingsKey = [...adminKey, "settings"] as const;
type Charges = {
  delivered: number;
  free: number;
  billable: number;
  unknown: number;
  unpriced: number;
  total: string | null;
};

function Breakdown({
  label,
  rows,
  currency,
}: {
  label: string;
  rows: Array<Charges & { key: string; label: string }>;
  currency: string;
}) {
  return rows.length ? (
    <div
      className="mns-table-wrap"
      role="region"
      aria-label="Tabela de custos"
      tabIndex={0}
    >
      <table>
        <thead>
          <tr>
            <th scope="col">{label}</th>
            <th scope="col">Entregues</th>
            <th scope="col">Gratuitas</th>
            <th scope="col">Tarifáveis</th>
            <th scope="col">Classificação desconhecida</th>
            <th scope="col">Sem tarifa aplicável</th>
            <th scope="col">Estimativa</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{row.label}</th>
              <td>{fmt(row.delivered)}</td>
              <td>{fmt(row.free)}</td>
              <td>{fmt(row.billable)}</td>
              <td>{fmt(row.unknown)}</td>
              <td>{fmt(row.unpriced)}</td>
              <td>{money(row.total, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="mns-empty">Nenhuma entrega registrada no período.</p>
  );
}

const dayLabel = (value: string) => value.split("-").reverse().join("/");
export function CostsPage() {
  const search = costsRoute.useSearch();
  const navigate = costsRoute.useNavigate();
  const period =
    search.from && search.to
      ? { from: search.from, to: search.to }
      : periodFor("month");
  const query = useQuery({
    queryKey: [...adminKey, "costs", period],
    queryFn: async ({ signal }) =>
      adminData(
        await apiClient().GET("/admin/costs", {
          params: { query: period },
          signal,
        }),
      ),
  });
  const data = query.data;
  return (
    <>
      <div className="mns-heading">
        <h1>Custos</h1>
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
              label="Estimativa no período"
              value={money(data.total, data.currency)}
              note={
                data.unknown + data.unpriced
                  ? "Cobertura parcial dos registros"
                  : "Com base nas tarifas configuradas"
              }
            />
            <Metric
              label="Projeção do mês"
              value={money(data.forecast, data.currency)}
              note="Projeção linear com cobertura suficiente"
            />
            <Metric
              label="Entregues / gratuitas"
              value={fmt(data.delivered) + " / " + fmt(data.free)}
              note={fmt(data.billable) + " tarifáveis"}
            />
            <Metric
              label="Faturamento oficial da Meta"
              value="Indisponível"
              note="Consulte a fatura da conta empresarial"
            />
          </div>
          <Panel title="Orçamento do mês">
            <div className="mns-between">
              <p>
                {data.budget
                  ? money(data.budget, data.currency) + " de referência"
                  : "Nenhum orçamento configurado."}
              </p>
              <Link to="/configuracoes">Configurar orçamento</Link>
            </div>
            <p className="mns-muted">
              Estimativa acumulada no mês{" "}
              {money(data.monthTotal, data.currency)}
            </p>
            {data.budgetPercent !== null && (
              <>
                <progress
                  aria-label="Percentual do orçamento consumido"
                  value={Math.min(data.budgetPercent, 100)}
                  max={100}
                />
                <p
                  className={data.budgetPercent >= 80 ? "mns-warn" : undefined}
                >
                  {data.budgetPercent.toLocaleString("pt-BR", {
                    maximumFractionDigits: 1,
                  })}
                  % consumido
                  {data.budgetPercent >= 100
                    ? " · Orçamento atingido"
                    : data.budgetPercent >= 80
                      ? " · Próximo do orçamento"
                      : ""}
                </p>
              </>
            )}
          </Panel>
          <Panel title="Custo médio no período">
            <dl className="mns-integrations">
              <div>
                <dt>Por atendimento</dt>
                <dd>{money(data.perSession, data.currency)}</dd>
              </div>
              <div>
                <dt>Por chamado aberto</dt>
                <dd>{money(data.perTicket, data.currency)}</dd>
              </div>
            </dl>
          </Panel>
          <Panel title="Consumo por categoria">
            <Breakdown
              label="Categoria"
              rows={data.categories.map((row) => ({
                ...row,
                key: row.category,
                label: categoryLabels[row.category] ?? "Desconhecida",
              }))}
              currency={data.currency}
            />
          </Panel>
          <Panel title="Consumo diário">
            <Breakdown
              label="Dia"
              rows={data.daily.map((row) => ({
                ...row,
                key: row.period,
                label: dayLabel(row.period),
              }))}
              currency={data.currency}
            />
          </Panel>
          <Panel title="Consumo mensal no período">
            <Breakdown
              label="Mês"
              rows={data.monthly.map((row) => ({
                ...row,
                key: row.period,
                label: dayLabel(row.period),
              }))}
              currency={data.currency}
            />
          </Panel>
        </>
      )}
    </>
  );
}

const publicReplyTemplate = "mns_chamado_nova_resposta_v1";

function SettingsForms({ data }: { data: Settings }) {
  const client = useQueryClient();
  async function update(saved: Settings) {
    client.setQueryData(settingsKey, saved);
    await client.invalidateQueries({ queryKey: adminKey });
  }
  const save = useMutation({
    mutationFn: async (body: SettingsInput) =>
      adminData(await apiClient().PUT("/admin/settings", { body })),
    onSuccess: update,
  });
  const add = useMutation({
    mutationFn: async (body: RateInput) =>
      adminData(await apiClient().POST("/admin/pricing-rates", { body })),
    onSuccess: update,
  });
  return (
    <>
      <Panel title="Operação do atendimento">
        <form
          key={data.revision}
          className="mns-settings-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            save.mutate({
              revision: data.revision,
              supportContact: formText(form, "contact").trim() || null,
              budget: formText(form, "budget").trim().replace(",", ".") || null,
              currency: form.get("currency") as SettingsInput["currency"],
              intakeEnabled: form.has("intake"),
              guidanceEnabled: form.has("guidance"),
              publicReplyTemplateEnabled:
                form.get("publicReplyTemplate") === publicReplyTemplate,
            });
          }}
        >
          <TextField
            label="Contato da TI"
            name="contact"
            maxLength={400}
            defaultValue={data.supportContact ?? ""}
            hint={
              data.environmentContact
                ? "Padrão do ambiente: " + data.environmentContact
                : "Deixe vazio para usar o padrão do ambiente."
            }
          />
          <label className="mns-check">
            <input
              type="checkbox"
              name="intake"
              defaultChecked={data.intakeEnabled}
            />
            Permitir iniciar novos chamados. Rascunhos existentes podem
            continuar.
          </label>
          <label className="mns-check">
            <input
              type="checkbox"
              name="guidance"
              defaultChecked={data.guidanceEnabled}
            />
            Oferecer novas sugestões de autoatendimento.
          </label>
          <div className="mns-filters">
            <label>
              Modelo de resposta pública fora de 24 horas
              <select
                name="publicReplyTemplate"
                defaultValue={
                  data.publicReplyTemplateEnabled ? publicReplyTemplate : ""
                }
              >
                <option value="">Desativado</option>
                <option value={publicReplyTemplate}>
                  {publicReplyTemplate}
                </option>
              </select>
            </label>
          </div>
          <div className="mns-filters">
            <TextField
              label="Orçamento mensal"
              name="budget"
              inputMode="decimal"
              defaultValue={data.budget?.replace(".", ",") ?? ""}
            />
            <label>
              Moeda da cobrança
              <select name="currency" defaultValue={data.currency}>
                <option value="BRL">Real brasileiro</option>
                <option value="USD">Dólar americano</option>
              </select>
            </label>
          </div>
          <div>
            <Button type="submit" variant="primary" pending={save.isPending}>
              Salvar configurações
            </Button>
          </div>
          {save.isError && (
            <p role="alert" className="mns-error">
              {requestMessage(save.error)}
            </p>
          )}
          {save.isSuccess && <p role="status">Configurações salvas.</p>}
        </form>
      </Panel>
      <Panel title="Tarifas do WhatsApp · Brasil">
        <p className="mns-muted">
          Use a tabela vigente da Meta para a moeda da conta. Cada versão vale a
          partir da data informada. O total usa a tarifa configurada e pode
          divergir da fatura em faixas de volume ou exceções aplicadas pela
          Meta.
        </p>
        <form
          className="mns-filters"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            add.mutate({
              category: form.get("category") as RateInput["category"],
              currency: form.get("currency") as RateInput["currency"],
              effectiveFrom: formText(form, "date"),
              unitAmount: formText(form, "amount").trim().replace(",", "."),
            });
          }}
        >
          <label>
            Categoria
            <select name="category" defaultValue="service">
              {Object.entries(categoryLabels)
                .filter(([key]) => key !== "unknown")
                .map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Moeda da tarifa
            <select name="currency" defaultValue={data.currency}>
              <option value="BRL">BRL</option>
              <option value="USD">USD</option>
            </select>
          </label>
          <label>
            Início da vigência
            <input
              required
              type="date"
              name="date"
              min="2026-01-01"
              defaultValue={today()}
            />
          </label>
          <TextField
            label="Valor por mensagem"
            name="amount"
            inputMode="decimal"
            required
          />
          <Button type="submit" pending={add.isPending}>
            Adicionar tarifa
          </Button>
        </form>
        {add.isError && (
          <p role="alert" className="mns-error">
            {requestMessage(add.error)}
          </p>
        )}
        {add.isSuccess && <p role="status">Tarifa registrada.</p>}
        {data.rates.length ? (
          <div
            className="mns-table-wrap"
            role="region"
            aria-label="Tabela de custos"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Categoria</th>
                  <th scope="col">Vigência</th>
                  <th scope="col">Valor</th>
                </tr>
              </thead>
              <tbody>
                {data.rates.map((rate) => (
                  <tr key={rate.category + rate.currency + rate.effectiveFrom}>
                    <th scope="row">
                      {categoryLabels[rate.category] ?? "Desconhecida"}
                    </th>
                    <td>{dayLabel(rate.effectiveFrom)}</td>
                    <td>{money(rate.unitAmount, rate.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mns-empty">Nenhuma tarifa cadastrada.</p>
        )}
      </Panel>
    </>
  );
}

export function SettingsPage() {
  const query = useQuery({
    queryKey: settingsKey,
    queryFn: async ({ signal }) =>
      adminData(await apiClient().GET("/admin/settings", { signal })),
  });
  return (
    <>
      <div className="mns-heading">
        <h1>Configurações</h1>
      </div>
      <Panel title="Vínculos de WhatsApp">
        <p className="mns-muted">
          Consulte e revogue números verificados por usuário do GLPI.
        </p>
        <Link className="mns-link" to="/ti/vinculos">
          Administrar vínculos
        </Link>
      </Panel>
      <QueryState
        pending={query.isPending}
        error={query.error}
        reload={() => void query.refetch()}
      />
      {query.data && <SettingsForms data={query.data} />}
    </>
  );
}
