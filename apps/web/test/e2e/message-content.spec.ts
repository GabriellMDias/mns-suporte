import { expect, test } from "@playwright/test";

test("opens public replies and ticket notices without a linked support session", async ({
  page,
}) => {
  const reply = "446d0344-e064-421e-ae5f-111111111111";
  const notice = "302ed0af-2172-496e-a1a2-222222222222";
  const messages = [
    {
      id: reply,
      purpose: "followup",
      body: "Resposta enviada pela equipe de TI.",
    },
    {
      id: notice,
      purpose: "closure",
      body: "Chamado encerrado pela equipe de TI.",
    },
  ];
  const at = "2026-12-09T12:11:00Z";
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({
      json: { username: "it", expiresAt: "2099-12-09T20:00:00Z" },
    }),
  );
  await page.route("**/api/admin/messages?*", (route) =>
    route.fulfill({
      json: {
        items: messages.map(({ id, purpose }) => ({
          id,
          purpose,
          kind: "text",
          state: "READ",
          createdAt: at,
          updatedAt: at,
          attempts: 1,
          errorCode: null,
          sessionId: null,
          ticketId: 801,
          phone: "0100",
          phoneNumber: "5511990000100",
          email: "employee@example.test",
          userId: 37,
        })),
        next: false,
      },
    }),
  );
  for (const item of messages) {
    await page.route("**/api/admin/messages/" + item.id, (route) =>
      route.fulfill({ json: { body: item.body, buttons: [] } }),
    );
  }
  await page.goto(process.env.ORION_E2E_WEB_URL + "/mensagens");
  for (const [index, label] of [
    "Resposta pública",
    "Aviso de chamado",
  ].entries()) {
    const row = page.getByRole("row").filter({ hasText: label });
    const recipient = row.getByRole("cell", { name: /employee@example\.test/ });
    await expect(recipient).toContainText("+55 (11) 99000-0100");
    await expect(row.getByText("employee@example.test")).toBeVisible();
    await expect(row.getByText("GLPI #37")).toBeVisible();
    await row.getByRole("button", { name: "Ver conteúdo" }).click();
    await expect(page.getByText(messages[index].body)).toBeVisible();
    await row.getByRole("button", { name: "Ocultar conteúdo" }).click();
    await expect(page.getByText(messages[index].body)).toHaveCount(0);
  }
});
