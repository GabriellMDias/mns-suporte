import type { ReactNode } from "react";
import { ApiFailure, unwrap } from "../../api-client.js";
import { Button } from "../../components.js";

export const adminKey = ["mns-admin"] as const;
export const sessionKey = ["mns-session"] as const;
export const sessionExpired = "mns-session-expired";
export const shortDate = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});
const dateParts = new Intl.DateTimeFormat("sv-SE", {
  dateStyle: "short",
  timeZone: "America/Sao_Paulo",
});
export const today = () => dateParts.format(new Date());
export function whatsAppNumber(number: string) {
  const brazil = /^55([0-9]{2})([0-9]{4,5})([0-9]{4})$/.exec(number);
  return brazil ? `+55 (${brazil[1]}) ${brazil[2]}-${brazil[3]}` : "+" + number;
}

export const fmt = (n: number) => n.toLocaleString("pt-BR");
export const money = (value: string | null, currency: string) =>
  value === null
    ? "Indisponível"
    : new Intl.NumberFormat("pt-BR", {
        style: "currency",
        currency,
        maximumFractionDigits: 6,
        minimumFractionDigits: 2,
      }).format(Number(value));

export function formText(data: FormData, name: string) {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}

export function adminData<T>(result: Parameters<typeof unwrap<T>>[0]) {
  if (result.response.status === 401)
    window.dispatchEvent(new Event(sessionExpired));
  return unwrap(result);
}

export function requestMessage(error: unknown) {
  if (!(error instanceof ApiFailure))
    return "Falha de conexão. Tente novamente.";
  const messages: Record<number, string> = {
    400: "Confira os campos e tente novamente.",
    401: "Usuário ou senha inválidos.",
    403: "A operação foi recusada.",
    404: "O registro não está disponível.",
    409: "Os dados foram alterados ou essa versão já existe. Atualize a página e confira os valores.",
    429: "Muitas tentativas. Aguarde um minuto e tente novamente.",
    503: "O acesso administrativo está indisponível.",
  };
  return (
    messages[error.status] ?? "O serviço não conseguiu concluir a operação."
  );
}

export function QueryState({
  pending,
  error,
  reload,
}: {
  pending: boolean;
  error: unknown;
  reload: () => void;
}) {
  if (pending)
    return (
      <p className="mns-empty" role="status">
        Carregando…
      </p>
    );
  if (error)
    return (
      <div className="mns-error" role="alert">
        <p>{requestMessage(error)}</p>
        <Button onClick={reload}>Tentar novamente</Button>
      </div>
    );
  return null;
}

export const stateLabels: Record<string, string> = {
  PENDING: "Pendente",
  SENDING: "Enviando",
  ACCEPTED: "Aceita pela Meta",
  SENT: "Enviada",
  DELIVERED: "Entregue",
  READ: "Lida",
  FAILED: "Falha",
  UNCERTAIN: "Resultado incerto",
  EXPIRED: "Expirada",
  COMPLETED: "Concluído",
  operational: "Operacional",
  degraded: "Degradado",
  unavailable: "Indisponível",
  unverified: "Não verificado",
};
export const phaseLabels: Record<string, string> = {
  new: "Início",
  email: "Identificação por e-mail",
  code: "Verificação",
  menu: "Menu",
  intake: "Abertura de chamado",
  title: "Título",
  description: "Descrição",
  attachments: "Anexos",
  review: "Revisão",
  guidance: "Autoatendimento",
  edit: "Edição",
};
export const typeLabels: Record<string, string> = {
  text: "Texto",
  template: "Modelo da Meta",
  buttons: "Resposta interativa",
  reply: "Seleção de opção",
  image: "Imagem",
  audio: "Áudio",
  document: "Documento",
  redacted: "Conteúdo removido pela retenção",
  verification_code: "Verificação protegida",
  unknown: "Tipo desconhecido",
};
export const purposeLabels = {
  closure: "Aviso de chamado",
  followup: "Resposta pública",
  reply: "Resposta do bot",
};
export const categoryLabels: Record<string, string> = {
  service: "Serviço",
  utility: "Utilidade",
  authentication: "Autenticação",
  authentication_international: "Autenticação internacional",
  marketing: "Marketing",
  unknown: "Desconhecida",
};

export function Status({ state }: { state: string }) {
  const tone = ["operational", "COMPLETED", "DELIVERED", "READ"].includes(state)
    ? "good"
    : ["FAILED", "UNCERTAIN", "degraded", "EXPIRED"].includes(state)
      ? "warn"
      : state === "unavailable"
        ? "bad"
        : "neutral";
  return (
    <span className={"mns-status is-" + tone}>
      <span aria-hidden="true" />
      {stateLabels[state] ?? "Desconhecido"}
    </span>
  );
}

export function Panel({
  title,
  children,
  className = "",
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={"mns-panel " + className}>
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}

export function Metric({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="mns-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  );
}

export function Pager({
  page,
  next,
  change,
}: {
  page: number;
  next: boolean;
  change: (page: number) => void;
}) {
  if (page === 1 && !next) return null;
  return (
    <nav className="mns-pager" aria-label="Paginação">
      <Button disabled={page === 1} onClick={() => change(page - 1)}>
        Anterior
      </Button>
      <span>Página {page}</span>
      <Button disabled={!next || page >= 500} onClick={() => change(page + 1)}>
        Próxima
      </Button>
    </nav>
  );
}

export type Period = { from: string; to: string };

export function periodFor(days: number | "month"): Period {
  const to = today();
  const from =
    days === "month"
      ? to.slice(0, 7) + "-01"
      : new Date(Date.parse(to) - (days - 1) * 86400000)
          .toISOString()
          .slice(0, 10);
  return { from, to };
}

export function PeriodSelect({
  value,
  onChange,
}: {
  value: Period;
  onChange: (period: Period) => void;
}) {
  const options = [
    [1, "Hoje"],
    [7, "Últimos 7 dias"],
    [30, "Últimos 30 dias"],
    ["month", "Mês atual"],
  ] as const;
  const match = options.find(([key]) => {
    const range = periodFor(key);
    return range.from === value.from && range.to === value.to;
  });
  const current = match ? String(match[0]) : "custom";
  // The custom fields remain local until the operator submits both dates.
  return (
    <div className="mns-period">
      <select
        aria-label="Período"
        value={current}
        onChange={(event) => {
          const selected = options.find(
            ([key]) => String(key) === event.target.value,
          );
          if (selected) onChange(periodFor(selected[0]));
          else
            onChange({
              ...value,
              from: new Date(Date.parse(value.to) - 13 * 86400000)
                .toISOString()
                .slice(0, 10),
            });
        }}
      >
        {options.map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
        <option value="custom">Personalizado</option>
      </select>
      {current === "custom" && (
        <form
          key={value.from + ":" + value.to}
          className="mns-filters"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            onChange({
              from: formText(form, "from"),
              to: formText(form, "to"),
            });
          }}
        >
          <label>
            De
            <input
              name="from"
              type="date"
              required
              defaultValue={value.from}
              max={today()}
            />
          </label>
          <label>
            Até
            <input
              name="to"
              type="date"
              required
              defaultValue={value.to}
              max={today()}
            />
          </label>
          <Button type="submit">Aplicar</Button>
        </form>
      )}
    </div>
  );
}
