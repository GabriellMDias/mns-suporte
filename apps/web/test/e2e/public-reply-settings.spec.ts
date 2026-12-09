import { expect, test } from "@playwright/test";

test("persists the public reply template selection in the administrator settings", async ({
  page,
}) => {
  const template = "mns_chamado_nova_resposta_v1";
  let settings = {
    revision: 1,
    supportContact: null,
    environmentContact: null,
    budget: null,
    currency: "BRL",
    intakeEnabled: true,
    guidanceEnabled: true,
    publicReplyTemplateEnabled: false,
    rates: [],
  };
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({
      json: { username: "it", expiresAt: "2099-12-09T20:00:00Z" },
    }),
  );
  await page.route("**/api/admin/settings", (route) => {
    if (route.request().method() === "PUT") {
      const request = route.request().postDataJSON() as {
        revision: number;
        publicReplyTemplateEnabled: boolean;
      };
      expect(request.revision).toBe(settings.revision);
      settings = {
        ...settings,
        revision: settings.revision + 1,
        publicReplyTemplateEnabled: request.publicReplyTemplateEnabled,
      };
    }
    return route.fulfill({ json: settings });
  });
  await page.goto(process.env.ORION_E2E_WEB_URL + "/configuracoes");
  const select = page.getByLabel("Modelo de resposta pública fora de 24 horas");
  const save = page.getByRole("button", { name: "Salvar configurações" });

  await expect(select).toHaveValue("");
  await select.selectOption(template);
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Configurações salvas.");
  expect(settings.publicReplyTemplateEnabled).toBe(true);

  await page.reload();
  await expect(select).toHaveValue(template);
  await select.selectOption("");
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Configurações salvas.");
  expect(settings.publicReplyTemplateEnabled).toBe(false);
});
