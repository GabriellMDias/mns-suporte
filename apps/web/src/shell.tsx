import {
  createRootRoute,
  createRoute,
  lazyRouteComponent,
} from "@tanstack/react-router";
import { AdminShell } from "./features/admin/shell.js";

export const rootRoute = createRootRoute({
  component: AdminShell,
  notFoundComponent: () => (
    <div role="status">
      <h1>Página não encontrada</h1>
    </div>
  ),
  errorComponent: () => (
    <main className="mns-login">
      <p role="alert">
        Não foi possível carregar a página. Atualize o navegador e tente
        novamente.
      </p>
    </main>
  ),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/entrar",
  component: () => null,
});

const documentationSearch = (
  search: Record<string, unknown>,
): { q?: string; scope?: string; group?: string; page?: number } => ({
  ...(typeof search.q === "string" ? { q: search.q.slice(0, 200) } : {}),
  ...(typeof search.scope === "string" ? { scope: search.scope } : {}),
  ...(typeof search.group === "string" ? { group: search.group } : {}),
  ...(Number.isSafeInteger(Number(search.page)) && Number(search.page) > 1
    ? { page: Math.min(Number(search.page), 100000) }
    : {}),
});
function createDocumentationRoutes() {
  const documentationComponent = lazyRouteComponent(
    () => import("./documentation.js"),
    "DocumentationPage",
  );
  const documentationRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/docs",
    component: documentationComponent,
    validateSearch: documentationSearch,
  });
  const documentationDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/docs/$",
    component: documentationComponent,
    validateSearch: documentationSearch,
  });
  return [documentationRoute, documentationDetailRoute] as const;
}

/** Local engineering routes are removed with their imports in product builds. */
const documentationRoutes: ReadonlyArray<
  ReturnType<typeof createDocumentationRoutes>[number]
> = __ORION_INTERNAL_DOCS__ ? createDocumentationRoutes() : [];
export const coreRoutes = [loginRoute, ...documentationRoutes] as const;
