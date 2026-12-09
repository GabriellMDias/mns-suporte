import { createRoute, lazyRouteComponent, Link } from "@tanstack/react-router";
import { coreRoutes, rootRoute } from "./shell.js";
import { Icon } from "./features/admin/icons.js";

const positive = (value: unknown, maximum = Number.MAX_SAFE_INTEGER) =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  value <= maximum
    ? value
    : undefined;
const option = <T extends string>(value: unknown, choices: readonly T[]) =>
  choices.find((choice) => choice === value);
const uuid = (value: unknown) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
    ? value
    : undefined;
const day = (value: unknown) =>
  typeof value === "string" && /^20[2-9][0-9]-[0-9]{2}-[0-9]{2}$/.test(value)
    ? value
    : undefined;
const range = (
  search: Record<string, unknown>,
): { from?: string; to?: string } => ({
  from: day(search.from),
  to: day(search.to),
});
const states = [
  "PENDING",
  "SENDING",
  "ACCEPTED",
  "SENT",
  "DELIVERED",
  "READ",
  "FAILED",
  "UNCERTAIN",
  "EXPIRED",
] as const;
const root = () => rootRoute;
const overview = createRoute({
  getParentRoute: root,
  path: "/",
  validateSearch: range,
  component: lazyRouteComponent(
    () => import("./features/admin/overview.js"),
    "OverviewPage",
  ),
});
type SessionSearch = {
  page?: number;
  userId?: number;
  phone?: string;
  state?: "active" | "closed" | "issue";
  order?: "asc" | "desc";
  id?: string;
  messages?: number;
};
const sessions = createRoute({
  getParentRoute: root,
  path: "/atendimentos",
  validateSearch: (search: Record<string, unknown>): SessionSearch => ({
    page: positive(search.page, 500),
    userId: positive(search.userId),
    phone:
      typeof search.phone === "string" && /^[0-9]{4}$/.test(search.phone)
        ? search.phone
        : undefined,
    state: option(search.state, ["active", "closed", "issue"] as const),
    order: option(search.order, ["asc", "desc"] as const),
    id: uuid(search.id),
    messages: positive(search.messages, 500),
  }),
  component: lazyRouteComponent(
    () => import("./features/admin/sessions.js"),
    "SessionsPage",
  ),
});
type MessageSearch = ReturnType<typeof range> & {
  id?: string;
  page?: number;
  userId?: number;
  ticketId?: number;
  view?: "messages" | "queues" | "submissions";
  state?: (typeof states)[number];
  submission?: "PENDING" | "COMPLETED" | "FAILED" | "UNCERTAIN";
  purpose?: "closure" | "followup" | "reply";
  attachments?: boolean;
  noticeIssue?: boolean;
};
const messages = createRoute({
  getParentRoute: root,
  path: "/mensagens",
  validateSearch: (search: Record<string, unknown>): MessageSearch => ({
    ...range(search),
    id: uuid(search.id),
    page: positive(search.page, 500),
    userId: positive(search.userId),
    ticketId: positive(search.ticketId),
    view: option(search.view, ["messages", "queues", "submissions"] as const),
    state: option(search.state, states),
    submission: option(search.submission, [
      "PENDING",
      "COMPLETED",
      "FAILED",
      "UNCERTAIN",
    ] as const),
    purpose: option(search.purpose, ["closure", "followup", "reply"] as const),
    attachments: search.attachments === true || undefined,
    noticeIssue: search.noticeIssue === true || undefined,
  }),
  component: lazyRouteComponent(
    () => import("./features/admin/messages.js"),
    "MessagesPage",
  ),
});
const costs = createRoute({
  getParentRoute: root,
  path: "/custos",
  validateSearch: range,
  component: lazyRouteComponent(
    () => import("./features/admin/costs-settings.js"),
    "CostsPage",
  ),
});
const settings = createRoute({
  getParentRoute: root,
  path: "/configuracoes",
  component: lazyRouteComponent(
    () => import("./features/admin/costs-settings.js"),
    "SettingsPage",
  ),
});

const identityLinksRoute = createRoute({
  getParentRoute: root,
  path: "/ti/vinculos",
  validateSearch(search: Record<string, unknown>): {
    glpiUserId?: number;
    after?: string;
  } {
    const id = positive(search.glpiUserId);
    if (!id) return {};
    const after =
      typeof search.after === "string" &&
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(search.after)
        ? search.after
        : undefined;
    return { glpiUserId: id, after };
  },
  component: lazyRouteComponent(
    () => import("./features/identity-links/identity-links.js"),
    "IdentityLinksPage",
  ),
});

export const routeTree = rootRoute.addChildren([
  ...coreRoutes,
  overview,
  sessions,
  messages,
  costs,
  settings,
  identityLinksRoute,
]);

const navigation = [
  ["/", "overview", "Visão geral"],
  ["/atendimentos", "sessions", "Atendimentos"],
  ["/mensagens", "messages", "Mensagens"],
  ["/custos", "costs", "Custos"],
  ["/configuracoes", "settings", "Configurações"],
] as const;

export const moduleNavigation = navigation.map(
  ([to, icon, label]) =>
    function Navigation() {
      return (
        <Link to={to} activeOptions={{ exact: to === "/" }}>
          <Icon name={icon} />
          {label}
        </Link>
      );
    },
);
