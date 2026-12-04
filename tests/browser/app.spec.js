import { test, expect } from "@playwright/test";

const diagnostics = new WeakMap();
test.beforeEach(async ({ page }) => {
  const errors = [];
  diagnostics.set(page, errors);
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", e => {
    window.__cspErrors = [...(window.__cspErrors || []), e.violatedDirective];
  }));
});
test.afterEach(async ({ page }) => {
  expect(diagnostics.get(page)).toEqual([]);
  expect(await page.evaluate(() => window.__cspErrors || [])).toEqual([]);
});

test("code import, raw output, clipboard and multi-delete preserve the source", async ({ page, context, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.getByRole("button", { name: "+ Neuer Eintrag" }).click();
  await page.getByLabel("Titel (optional)").fill("Code Byte Test");
  const source = "\ufeffpackage main\r\n\r\nfunc main() {\r\n\tprintln(\"genau so\")  \r\n}\n";
  await page.locator("#source-file").setInputFiles({ name: "original.go", mimeType: "text/plain", buffer: Buffer.from(source) });
  await expect(page.locator("#notice")).toContainText("ohne Änderungen");
  await page.getByRole("button", { name: "Verschlüsselt speichern" }).click();
  await expect(page.locator("#detail-title")).toHaveText("Code Byte Test");
  const id = page.url().split("/").pop();
  const raw = await request.get(`/raw/${id}`);
  expect(await raw.body()).toEqual(Buffer.from(source));
  await page.getByRole("button", { name: "Quelltext kopieren" }).click();
  await expect(page.locator("#notice")).toContainText("unverändert kopiert");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  await expect(page.locator(".chroma .ln").first()).toBeVisible();
  await request.post("/api/entries", {
    headers: { "X-Transfer-Request": "1" },
    data: { type: "text", content: "zweiter Eintrag" },
  });
  await page.locator(".back-link").click();
  await expect(page.locator("#entries .entry-row")).toHaveCount(2);
  await page.getByLabel("Alle auswählen", { exact: true }).check();
  await expect(page.locator("#delete-selected")).toHaveText("2 ausgewählte löschen");
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#delete-selected").click();
  await expect(page.locator("#entries .entry-row")).toHaveCount(0);
});

test("Markdown is rendered server-side and formatted clipboard contains HTML and plain text", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/?neu");
  await page.getByRole("combobox", { name: "Format", exact: true }).selectOption("markdown");
  await page.locator("#source-file").setInputFiles({ name: "note.md", mimeType: "text/plain", buffer: Buffer.from("# Hallo\n\n**Fett** und ~~weg~~\n\n```go\npackage main\n```\n\n<script>alert('unsafe')</script>") });
  await page.getByRole("button", { name: "Verschlüsselt speichern" }).click();
  await expect(page.locator("#rendered h1")).toHaveText("Hallo");
  await expect(page.locator("#rendered del")).toHaveText("weg");
  await expect(page.locator("#rendered script")).toHaveCount(0);
  await page.getByRole("button", { name: "Darstellung kopieren" }).click();
  await expect(page.locator("#notice")).toContainText("Formatierter Inhalt");
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return { html: await (await item.getType("text/html")).text(), plain: await (await item.getType("text/plain")).text() };
  });
  expect(copied.html).toContain("<h1>Hallo</h1>");
  expect(copied.plain).toContain("Hallo");
  expect(copied.html).not.toContain("<script");
});

test("rich paste is sanitized and both rich/plain copy modes work", async ({ page, context, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/?neu");
  await page.getByRole("combobox", { name: "Format", exact: true }).selectOption("rich");
  await page.locator("#rich-editor").click();
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", '<p>Hallo <strong>Welt</strong></p><script>window.__pasteRan=true</script><img src="https://example.com/image" onerror="window.__pasteRan=true">');
    document.getElementById("rich-editor").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(page.locator("#rich-editor strong")).toHaveText("Welt");
  await expect(page.locator("#rich-editor img, #rich-editor script")).toHaveCount(0);
  await page.getByRole("button", { name: "Verschlüsselt speichern" }).click();
  await expect(page.locator("#rendered strong")).toHaveText("Welt");
  const id = page.url().split("/").pop();
  const entry = await (await request.get(`/api/entries/${id}`)).json();
  expect(entry.content).toContain("<strong>Welt</strong>");
  expect(entry.content).not.toContain("<script");
  expect(entry.content).not.toContain("<img");
  await page.getByRole("button", { name: "Darstellung kopieren" }).click();
  await expect(page.locator("#notice")).toContainText("Formatierter Inhalt");
  const html = await page.evaluate(async () => (await (await navigator.clipboard.read())[0].getType("text/html")).text());
  expect(html).toContain("<strong>Welt</strong>");
  await page.getByRole("button", { name: "Nur Text kopieren", exact: true }).click();
  await expect(page.locator("#notice")).toContainText("Nur Text wurde kopiert");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Hallo Welt");
  expect(await page.evaluate(() => window.__pasteRan)).toBeUndefined();
  await page.getByRole("button", { name: "+ Neuer Eintrag" }).click();
  await page.getByRole("combobox", { name: "Format", exact: true }).selectOption("text");
  const plain = "\tReiner Text  \r\n\r\n";
  await page.locator("#source-file").setInputFiles({ name: "plain.txt", mimeType: "text/plain", buffer: Buffer.from(plain) });
  await expect(page.locator("#notice")).toContainText("ohne Änderungen");
  await page.getByRole("button", { name: "Verschlüsselt speichern" }).click();
  await expect(page.locator("#detail-type")).toHaveText("Reiner Text");
  await page.getByRole("button", { name: "Text kopieren", exact: true }).click();
  await expect(page.locator("#notice")).toContainText("unverändert kopiert");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(plain);
});

test("multiple files upload, download and resume an interrupted browser session", async ({ page, request }) => {
  await page.goto("/?neu");
  await page.getByLabel("Titel (optional)").fill("Mehrere Dateien");
  await page.getByRole("combobox", { name: "Format", exact: true }).selectOption("files");
  await page.locator("#new-file-input").setInputFiles([
    { name: "eins.txt", mimeType: "text/plain", buffer: Buffer.from("eins\r\n") },
    { name: "zwei.html", mimeType: "text/html", buffer: Buffer.from("<b>zwei</b>") },
  ]);
  await page.getByRole("button", { name: "Verschlüsselt speichern" }).click();
  await expect(page.locator("#notice")).toContainText("Alle Dateien", { timeout: 15000 });
  await expect(page.locator("#detail-files .file-row")).toHaveCount(2);
  const id = page.url().split("/").pop();
  const entry = await (await request.get(`/api/entries/${id}`)).json();
  for (const file of entry.files) {
    const response = await request.get(`/api/entries/${id}/files/${file.id}/download`);
    expect(response.headers()["content-disposition"]).toContain("attachment;");
    expect(await response.text()).toBe(file.name === "eins.txt" ? "eins\r\n" : "<b>zwei</b>");
  }
  // Persist the first 50-MiB chunk through the real HTTP protocol, then reload
  // before selecting the same original browser File to send only the tail.
  const original = Buffer.alloc(50 * 1024 * 1024 + 8, 0x61);
  const file = await (await request.post(`/api/entries/${id}/files`, {
    headers: { "X-Transfer-Request": "1" },
    data: { name: "fortsetzen.bin", size: original.length, last_modified: 123 },
  })).json();
  const first = await request.put(`/api/entries/${id}/files/${file.id}`, {
    headers: { "X-Transfer-Request": "1", "Upload-Offset": "0", "Content-Type": "application/octet-stream" },
    data: original.subarray(0, 50 * 1024 * 1024),
  });
  expect(first.status()).toBe(200);
  await page.reload();
  await expect(page.locator("#detail-files")).toContainText("Upload unvollständig");
  const offsets = [];
  page.on("request", r => { if (r.method() === "PUT") offsets.push(r.headers()["upload-offset"]); });
  // Construct the same original File in the browser without transporting
  // another 50 MiB of base64 through Playwright.
  await page.evaluate(size => {
    const input = document.getElementById("detail-file-input");
    const transfer = new DataTransfer();
    const data = new Uint8Array(size);
    data.fill(0x61);
    transfer.items.add(new File([data], "fortsetzen.bin", { lastModified: 123 }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change"));
  }, original.length);
  await expect(page.locator("#notice")).toContainText("Alle Dateien", { timeout: 15000 });
  expect(offsets).toEqual(["52428800"]);
  const downloaded = await request.get(`/api/entries/${id}/files/${file.id}/download`);
  expect(await downloaded.body()).toEqual(original);
});
