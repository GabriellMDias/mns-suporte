import { Link, Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import brandMark from "../../assets/brand-mark.svg";
import { apiClient, unwrap } from "../../api-client.js";
import { Button, TextField } from "../../components.js";
import { useModuleNavigation } from "../../module-navigation.js";
import { Icon } from "./icons.js";
import {
  adminData,
  formText,
  adminKey,
  QueryState,
  requestMessage,
  sessionExpired,
  sessionKey,
} from "./shared.js";
import "./admin.css";

type Theme = "dark" | "light";
const themeKey = "mns-suporte-theme";
function initialTheme(): Theme {
  try {
    return localStorage.getItem(themeKey) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function Brand() {
  return (
    <Link to="/" className="mns-brand">
      <img src={brandMark} height="32" width="32" alt="" />
      MNS Suporte
    </Link>
  );
}

function clearAdminData(client: ReturnType<typeof useQueryClient>) {
  client.setQueryData(sessionKey, null);
  client.removeQueries({ queryKey: adminKey });
}

function Login({
  toggleTheme,
  theme,
}: {
  toggleTheme: () => void;
  theme: Theme;
}) {
  const client = useQueryClient();
  const login = useMutation({
    gcTime: 0,
    mutationFn: async (body: { username: string; password: string }) =>
      unwrap(await apiClient().POST("/admin/session", { body })),
    onSuccess: (session) => {
      client.removeQueries({ queryKey: adminKey });
      client.setQueryData(sessionKey, session);
    },
  });
  return (
    <main className="mns-login">
      <section className="mns-panel">
        <Brand />
        <h1>Acesso administrativo</h1>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            login.mutate({
              username: formText(data, "username"),
              password: formText(data, "password"),
            });
          }}
        >
          <TextField
            label="Usuário ou e-mail"
            name="username"
            autoComplete="username"
            maxLength={254}
            required
          />
          <TextField
            label="Senha"
            name="password"
            type="password"
            autoComplete="current-password"
            minLength={6}
            maxLength={256}
            required
          />
          {login.isError && (
            <p role="alert" className="mns-error">
              {requestMessage(login.error)}
            </p>
          )}
          <Button variant="primary" type="submit" pending={login.isPending}>
            Entrar
          </Button>
        </form>
        <button className="mns-text-button" type="button" onClick={toggleTheme}>
          {theme === "dark" ? "Usar tema claro" : "Usar tema escuro"}
        </button>
      </section>
    </main>
  );
}

export function AdminShell() {
  const inDocs = useRouterState({
    select: ({ location }) =>
      location.pathname === "/docs" || location.pathname.startsWith("/docs/"),
  });
  if (__ORION_INTERNAL_DOCS__ && inDocs) return <Outlet />;
  return <AuthenticatedShell />;
}

function AuthenticatedShell() {
  const current = useRouterState({
    select: ({ location }) => location.pathname,
  });
  const navigation = useModuleNavigation();
  const client = useQueryClient();
  const [theme, setTheme] = useState(initialTheme);
  const [accountOpen, setAccountOpen] = useState(false);
  const session = useQuery({
    queryKey: sessionKey,
    refetchInterval: 60000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const result = await apiClient().GET("/admin/session", { signal });
      if (
        result.response.status === 401 ||
        result.response.status === 503 ||
        result.response.status === 404
      )
        return null;
      return unwrap(result);
    },
  });
  const logout = useMutation({
    mutationFn: async () =>
      adminData(await apiClient().DELETE("/admin/session")),
    onSuccess: () => {
      setAccountOpen(false);
      clearAdminData(client);
    },
  });
  const notifications = useQuery({
    queryKey: [...adminKey, "health"],
    enabled: !!session.data,
    refetchInterval: 30000,
    queryFn: async ({ signal }) =>
      adminData(await apiClient().GET("/admin/queues", { signal })),
  });
  useEffect(() => {
    const onExpire = () => clearAdminData(client);
    window.addEventListener(sessionExpired, onExpire);
    return () => window.removeEventListener(sessionExpired, onExpire);
  }, [client]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(themeKey, theme);
    } catch {
      /* Theme persists for the active page. */
    }
    return () => {
      delete document.documentElement.dataset.theme;
    };
  }, [theme]);

  function toggleTheme() {
    setTheme(theme === "dark" ? "light" : "dark");
  }
  if (session.isPending || session.isError)
    return (
      <main className="mns-login">
        <QueryState
          pending={session.isPending}
          error={session.error}
          reload={() => void session.refetch()}
        />
      </main>
    );
  if (!session.data)
    return current === "/entrar" ? (
      <Login theme={theme} toggleTheme={toggleTheme} />
    ) : (
      <Navigate to="/entrar" replace />
    );
  if (current === "/entrar") return <Navigate to="/" replace />;
  const queue = notifications.data?.queues;
  const hasAlerts =
    !!queue &&
    queue.failed +
      queue.uncertain +
      queue.expired +
      queue.ticketFailed +
      queue.ticketUncertain +
      queue.attachmentIssues +
      queue.delayedInbound +
      queue.delayedOutbound +
      queue.delayedTicket +
      queue.sendingOverdue >
      0;
  return (
    <div className="mns-shell">
      <a className="mns-skip" href="#main-content">
        Ir ao conteúdo
      </a>
      <header className="mns-header">
        <Brand />
        <div className="mns-header-actions">
          <Link
            to="/mensagens"
            search={{ view: "queues" }}
            className="mns-icon-button"
            aria-label={
              hasAlerts
                ? "Ocorrências operacionais pendentes"
                : "Filas e ocorrências"
            }
          >
            <Icon name="bell" />
            {hasAlerts && <i />}
          </Link>
          <div className="mns-account">
            <button
              type="button"
              className="mns-icon-button"
              aria-expanded={accountOpen}
              aria-label="Opções da conta"
              onClick={() => setAccountOpen(!accountOpen)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setAccountOpen(false);
              }}
            >
              <Icon name="account" />
            </button>
            {accountOpen && (
              <div
                className="mns-account-menu"
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setAccountOpen(false);
                    event.currentTarget.parentElement
                      ?.querySelector("button")
                      ?.focus();
                  }
                }}
              >
                <strong>{session.data.username}</strong>
                <button type="button" onClick={toggleTheme}>
                  {theme === "dark" ? "Usar tema claro" : "Usar tema escuro"}
                </button>
                <button
                  type="button"
                  onClick={() => logout.mutate()}
                  disabled={logout.isPending}
                >
                  Sair
                </button>
                {logout.isError && (
                  <p role="alert">{requestMessage(logout.error)}</p>
                )}
                {__ORION_INTERNAL_DOCS__ && (
                  <Link to="/docs">Documentação interna</Link>
                )}
              </div>
            )}
          </div>
        </div>
      </header>
      <nav className="mns-sidebar" aria-label="Navegação principal">
        {navigation.map((Item, index) => (
          <Item key={index} />
        ))}
      </nav>
      <main id="main-content" className="mns-content" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}
