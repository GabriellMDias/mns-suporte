import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("downloads a retained attachment and exports the selected support session", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = "35f555ee-cf1d-4fcf-b00f-268312235c62";
  const live = "a".repeat(32);
  const expired = "b".repeat(32);
  const at = "2026-12-09T12:11:00.000Z";
  const session = {
    id,
    startedAt: at,
    lastAt: at,
    phase: "menu",
    active: false,
    ticketId: 121,
    hasIssue: false,
  };
  const contact = {
    userId: 37,
    phone: "0100",
    phoneNumber: "5511990000100",
    email: "employee@example.test",
  };
  const message = {
    at,
    direction: "inbound",
    type: "document",
    body: null,
    state: null,
    step: "description",
    ticketId: null,
  };
  const exported = {
    version: 1,
    exportedAt: at,
    session,
    draft: null,
    messages: [{ ...message, id: live }],
    submissions: [],
    messagesTruncated: false,
    submissionsTruncated: false,
  };

  await page.route("**/api/admin/session", (route) =>
    route.fulfill({
      json: { username: "it", expiresAt: "2099-12-09T20:00:00.000Z" },
    }),
  );
  await page.route("**/api/admin/support-sessions?*", (route) =>
    route.fulfill({
      json: { items: [{ ...session, ...contact }], next: false },
    }),
  );
  await page.route("**/api/admin/support-sessions/" + id + "?*", (route) =>
    route.fulfill({
      json: {
        session: { ...session, ...contact },
        draft: null,
        submissions: [],
        messages: {
          items: [
            { ...message, id: live, downloadable: true },
            { ...message, id: expired, downloadable: false },
          ],
          next: false,
        },
      },
    }),
  );
  await page.route(
    "**/api/admin/support-sessions/" + id + "/export",
    (route) => {
      expect(route.request().method()).toBe("POST");
      return route.fulfill({ json: exported });
    },
  );
  await page.route(
    "**/api/admin/support-sessions/" + id + "/attachments/" + live,
    (route) => {
      expect(route.request().method()).toBe("POST");
      return route.fulfill({
        contentType: "application/octet-stream",
        headers: {
          "Content-Disposition": 'attachment; filename="anexo-aaaaaaaa.pdf"',
        },
        body: "%PDF fixture",
      });
    },
  );
  await page.goto(process.env.ORION_E2E_WEB_URL + "/atendimentos?id=" + id);
  await expect(page.getByRole("button", { name: "Baixar anexo" })).toHaveCount(
    1,
  );

  await expect(page.getByText(contact.email)).toHaveCount(2);
  await expect(
    page.getByText("+55 (11) 99000-0100", { exact: true }),
  ).toBeVisible();

  const attachmentEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Baixar anexo" }).click();
  const attachment = await attachmentEvent;
  expect(attachment.suggestedFilename()).toBe("anexo-aaaaaaaa.pdf");
  expect(await readFile(await attachment.path(), "utf8")).toBe("%PDF fixture");

  const exportEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar JSON" }).click();
  const json = await exportEvent;
  expect(json.suggestedFilename()).toBe("atendimento-" + id + ".json");
  expect(JSON.parse(await readFile(await json.path(), "utf8"))).toEqual(
    exported,
  );
});
