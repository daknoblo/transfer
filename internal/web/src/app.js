import DOMPurify from "dompurify";
import { availableLanguages, createEditor } from "./editor.js";

const $ = id => document.getElementById(id);
const typeNames = { code: "Quellcode", markdown: "Markdown", rich: "Text mit Formatierung", text: "Reiner Text", files: "Dateien" };
const typeIcons = { code: "</>", markdown: "M↓", rich: "Aa", text: "Tx", files: "↗" };
const selected = new Set();
let config, currentEntry = null, queued = [], uploading = false, activeXHR = null, paused = false, listGeneration = 0;
const editor = createEditor($("editor"), $("language-hint"));

function notice(text, error = false) {
  $("notice").textContent = text;
  $("notice").classList.toggle("error", error);
  $("notice").hidden = !text;
}
function handleError(error) {
  notice(error.message || "Ein unerwarteter Fehler ist aufgetreten.", true);
}
function task(fn) {
  const invoke = async event => fn(event);
  return event => invoke(event).catch(handleError);
}
function bytes(n) {
  if (!n) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const p = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: p ? 1 : 0 }).format(n / 1024 ** p)} ${units[p]}`;
}
function date(value) {
  return new Date(value).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });
}
function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
async function api(path, options = {}) {
  const headers = { "X-Transfer-Request": "1", ...options.headers };
  if (options.body && typeof options.body !== "string") {
    options.body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(path, { ...options, headers, cache: "no-store" });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Anfrage fehlgeschlagen (HTTP ${response.status}).`);
  }
  return response.status === 204 ? null : response.json();
}
function show(view) {
  for (const name of ["list", "new", "detail"]) $(`${name}-view`).hidden = name !== view;
}
function newEntry() {
  if (uploading) throw new Error("Bitte den laufenden Upload zuerst pausieren.");
  history.pushState({}, "", "/?neu");
  notice("");
  show("new");
  $("title").focus();
}
async function route() {
  if (location.pathname.startsWith("/entry/")) {
    await loadEntry(location.pathname.split("/")[2]);
  } else if (location.search === "?neu") {
    show("new");
  } else {
    show("list");
    await loadList();
  }
}

function updateSelected() {
  $("delete-selected").disabled = selected.size === 0;
  $("delete-selected").textContent = selected.size ? `${selected.size} ausgewählte löschen` : "Auswahl löschen";
  const inputs = [...$("entries").querySelectorAll('input[type="checkbox"]')];
  $("select-all").checked = inputs.length > 0 && inputs.every(i => i.checked);
  $("select-all").indeterminate = inputs.some(i => i.checked) && !inputs.every(i => i.checked);
}
async function loadList() {
  const generation = ++listGeneration;
  const query = new URLSearchParams({ q: $("search").value, sort: $("sort").value, order: $("order").value });
  const data = await api(`/api/entries?${query}`);
  if (generation !== listGeneration) return;
  selected.clear();
  $("entries").replaceChildren();
  $("disk-usage").textContent = bytes(data.disk_usage);
  $("entry-count").textContent = `${data.entries.length} ${data.entries.length === 1 ? "Eintrag" : "Einträge"}`;
  $("empty").hidden = data.entries.length > 0;
  for (const entry of data.entries) {
    const row = element("article", "entry-row card");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.setAttribute("aria-label", `${entry.title || "Ohne Titel"} auswählen`);
    check.addEventListener("change", () => { check.checked ? selected.add(entry.id) : selected.delete(entry.id); updateSelected(); });
    const info = element("div", "entry-info");
    const link = element("a", "entry-title", entry.title || entry.files[0]?.name || "Ohne Titel");
    link.href = `/entry/${entry.id}`;
    const pending = entry.files.filter(f => !f.complete).length;
    info.append(link, element("div", "entry-meta", `${typeNames[entry.type]} · ${date(entry.created)} · ${entry.expires ? `Läuft ab: ${date(entry.expires)}` : "Kein Ablaufdatum"}${pending ? ` · ${pending} Upload(s) unvollständig` : ""}`));
    const remove = element("button", "delete secondary danger", "Löschen");
    remove.type = "button";
    remove.addEventListener("click", task(async () => {
      if (!confirm("Diesen Eintrag einschließlich aller Dateien unwiderruflich löschen?")) return;
      await api(`/api/entries/${entry.id}`, { method: "DELETE" });
      await loadList();
    }));
    row.append(check, element("div", "type-icon", typeIcons[entry.type]), info, element("span", "entry-size", bytes(entry.size)), remove);
    $("entries").append(row);
  }
  updateSelected();
}

function setFormat() {
  const type = $("type").value;
  $("source-panel").hidden = type === "rich" || type === "files";
  $("rich-panel").hidden = type !== "rich";
  $("language-label").hidden = type !== "code";
  $("language-hint").hidden = type !== "code";
  return editor.setLanguage(type === "markdown" ? "Markdown" : type === "code" ? $("language").value : "");
}
function validateFiles(files) {
  for (const file of files) {
    if (file.size > config.max_file_size) throw new Error(`„${file.name}“ ist zu groß. Maximal ${bytes(config.max_file_size)} pro Datei.`);
  }
  if (files.length > 100) throw new Error("Maximal 100 Dateien pro Eintrag.");
}
function queueFiles(files) {
  validateFiles([...queued, ...files]);
  queued.push(...files);
  renderQueue();
}
function renderQueue() {
  $("queued-files").replaceChildren();
  queued.forEach((file, i) => {
    const row = element("div", "file-row");
    const info = element("div", "file-info");
    info.append(element("div", "file-name", file.name), element("div", "file-state", bytes(file.size)));
    const remove = element("button", "secondary", "Entfernen");
    remove.type = "button";
    remove.addEventListener("click", () => { queued.splice(i, 1); renderQueue(); });
    row.append(info, remove);
    $("queued-files").append(row);
  });
}
function bindDropzone(id, inputID, receive) {
  const zone = $(id), input = $(inputID);
  input.addEventListener("change", task(async () => {
    const files = [...input.files];
    input.value = "";
    await receive(files);
  }));
  for (const event of ["dragenter", "dragover"]) zone.addEventListener(event, e => { e.preventDefault(); zone.classList.add("drag-over"); });
  for (const event of ["dragleave", "drop"]) zone.addEventListener(event, e => { e.preventDefault(); zone.classList.remove("drag-over"); });
  zone.addEventListener("drop", task(async e => { await receive([...e.dataTransfer.files]); }));
}

async function saveEntry(event) {
  event.preventDefault();
  $("save").disabled = true;
  notice("");
  try {
    validateFiles(queued);
    const kind = $("type").value;
    const content = kind === "rich" ? $("rich-editor").innerHTML : kind === "files" ? "" : editor.getText();
    if (new TextEncoder().encode(content).length > config.max_content) throw new Error("Textinhalt darf maximal 10 MiB groß sein.");
    const entry = await api("/api/entries", {
      method: "POST",
      body: { title: $("title").value, type: kind, content, language: kind === "code" ? $("language").value : "", expires: $("expires").value ? new Date($("expires").value).toISOString() : null },
    });
    history.pushState({}, "", `/entry/${entry.id}`);
    const files = queued;
    queued = [];
    $("create-form").reset();
    $("rich-editor").replaceChildren();
    await editor.setText("");
    await setFormat();
    renderQueue();
    await loadEntry(entry.id);
    if (files.length) await uploadFiles(files);
    else notice("Eintrag wurde verschlüsselt gespeichert.");
  } finally {
    $("save").disabled = false;
  }
}

async function loadEntry(id) {
  const entry = await api(`/api/entries/${encodeURIComponent(id)}`);
  currentEntry = entry;
  show("detail");
  $("detail-title").textContent = entry.title || "Ohne Titel";
  $("detail-type").textContent = typeNames[entry.type];
  $("detail-meta").textContent = `Erstellt am ${date(entry.created)} · ${entry.expires ? `Läuft ab: ${date(entry.expires)}` : "Wird nie automatisch gelöscht"}`;
  $("detail-content").hidden = entry.type === "files" && !entry.content;
  $("rendered").className = `rendered ${entry.type === "text" ? "plain" : entry.type}`;
  if (entry.type === "text") $("rendered").textContent = entry.content;
  else $("rendered").innerHTML = DOMPurify.sanitize(entry.html);
  $("copy-source").hidden = !["code", "markdown", "text"].includes(entry.type);
  $("copy-source").textContent = entry.type === "text" ? "Text kopieren" : "Quelltext kopieren";
  $("copy-formatted").hidden = !["markdown", "rich"].includes(entry.type);
  $("copy-plain").hidden = entry.type !== "rich";
  $("source-details").hidden = entry.type !== "markdown";
  $("source-preview").textContent = entry.content;
  $("raw-link").href = `/raw/${entry.id}`;
  $("download-link").href = `/download/${entry.id}`;
  $("detail-files").replaceChildren();
  if (!entry.files.length) $("detail-files").append(element("p", "muted", "Noch keine Dateien angehängt."));
  for (const file of entry.files) {
    const row = element("div", "file-row");
    const info = element("div", "file-info");
    info.append(element("div", "file-name", file.name), element("div", "file-state", file.complete ? bytes(file.size) : `${bytes(file.offset)} von ${bytes(file.size)} · Upload unvollständig`));
    if (file.complete) {
      const link = element("a", "button secondary", "Herunterladen");
      link.href = `/api/entries/${entry.id}/files/${file.id}/download`;
      link.download = file.name;
      row.append(info, link);
    } else {
      const resume = element("button", "secondary", "Fortsetzen");
      resume.type = "button";
      resume.addEventListener("click", () => $("detail-file-input").click());
      row.append(info, resume);
    }
    const remove = element("button", "secondary danger", "Entfernen");
    remove.type = "button";
    remove.addEventListener("click", task(async () => {
      if (uploading) throw new Error("Bitte den Upload zuerst pausieren.");
      if (!confirm(`„${file.name}“ unwiderruflich entfernen?`)) return;
      await api(`/api/entries/${entry.id}/files/${file.id}`, { method: "DELETE" });
      await loadEntry(entry.id);
    }));
    row.append(remove);
    $("detail-files").append(row);
  }
}

function sendChunk(entryID, file, blob) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    activeXHR = xhr;
    xhr.open("PUT", `/api/entries/${entryID}/files/${file.id}`);
    xhr.setRequestHeader("X-Transfer-Request", "1");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("Upload-Offset", String(file.offset));
    xhr.upload.onprogress = event => {
      const done = file.offset + event.loaded;
      const percent = file.size ? Math.min(100, done / file.size * 100) : 100;
      $("upload-progress").value = percent;
      $("upload-status").textContent = `${bytes(done)} von ${bytes(file.size)} · ${percent.toFixed(1).replace(".", ",")} %`;
    };
    xhr.onerror = () => reject(new Error("Verbindung unterbrochen. Originaldatei erneut auswählen, um den Upload fortzusetzen."));
    xhr.onabort = () => reject(new Error("Upload pausiert. Bereits bestätigte Chunks bleiben gespeichert; Originaldatei zum Fortsetzen erneut auswählen."));
    xhr.onload = () => {
      let data;
      try { data = JSON.parse(xhr.responseText); } catch { reject(new Error(`Ungültige Upload-Antwort (HTTP ${xhr.status}).`)); return; }
      if (xhr.status < 200 || xhr.status >= 300) reject(new Error(data.error || `Upload fehlgeschlagen (HTTP ${xhr.status}).`));
      else resolve(data);
    };
    xhr.send(blob);
  });
}

async function uploadFiles(files) {
  if (uploading) throw new Error("Es läuft bereits ein Upload.");
  if (!files.length) return;
  validateFiles(files);
  const entryID = currentEntry.id;
  uploading = true;
  paused = false;
  $("upload-panel").hidden = false;
  $("delete-entry").disabled = true;
  notice("");
  let uploadError;
  try {
    for (const original of files) {
      if (paused) throw new Error("Upload pausiert. Dateien zum Fortsetzen erneut auswählen.");
      const latest = await api(`/api/entries/${entryID}`);
      let file = latest.files.find(f => !f.complete && f.name === original.name && f.size === original.size && f.last_modified === original.lastModified);
      if (!file) file = await api(`/api/entries/${entryID}/files`, { method: "POST", body: { name: original.name, size: original.size, last_modified: original.lastModified } });
      $("upload-title").textContent = original.name;
      while (file.offset < file.size) {
        if (paused) throw new Error("Upload pausiert. Dateien zum Fortsetzen erneut auswählen.");
        file = await sendChunk(entryID, file, original.slice(file.offset, Math.min(file.size, file.offset + config.chunk_size)));
      }
      if (paused) throw new Error("Upload pausiert. Dateien zum Fortsetzen erneut auswählen.");
      await api(`/api/entries/${entryID}/files/${file.id}/complete`, { method: "POST" });
    }
  } catch (error) {
    uploadError = error;
  } finally {
    activeXHR = null;
    uploading = false;
    $("upload-panel").hidden = true;
    $("delete-entry").disabled = false;
  }
  try { await loadEntry(entryID); } catch (error) {
    if (!uploadError) throw error;
    uploadError.message += ` Status konnte nicht geladen werden: ${error.message}`;
  }
  if (uploadError) throw uploadError;
  notice("Alle Dateien wurden verschlüsselt gespeichert.");
}

async function copySource() {
  if (!navigator.clipboard) throw new Error("Die Zwischenablage benötigt HTTPS oder localhost.");
  await navigator.clipboard.writeText(currentEntry.content);
  notice("Quelltext wurde unverändert kopiert.");
}
async function copyFormatted() {
  if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error("Dieser Browser unterstützt keine formatierte Zwischenablage. Bitte HTTPS und einen aktuellen Browser verwenden.");
  const html = DOMPurify.sanitize(currentEntry.html);
  const plain = $("rendered").innerText;
  await navigator.clipboard.write([new ClipboardItem({
    "text/html": new Blob([html], { type: "text/html" }),
    "text/plain": new Blob([plain], { type: "text/plain" }),
  })]);
  notice("Formatierter Inhalt und Klartext wurden kopiert.");
}

async function start() {
  config = await api("/api/config");
  document.querySelectorAll(".file-limit").forEach(n => { n.textContent = `Bis ${bytes(config.max_file_size)} pro Datei · verschlüsselte 50-MiB-Chunks`; });
  for (const desc of [...availableLanguages].sort((a, b) => a.name.localeCompare(b.name, "de"))) {
    const option = element("option", "", desc.name);
    option.value = desc.name;
    $("language").append(option);
  }
  $("nav-new").addEventListener("click", task(newEntry));
  $("empty-new").addEventListener("click", task(newEntry));
  $("create-form").addEventListener("submit", task(saveEntry));
  $("type").addEventListener("change", task(setFormat));
  $("language").addEventListener("change", task(() => editor.setLanguage($("language").value)));
  editor.view.contentDOM.addEventListener("blur", task(() => $("type").value === "code" ? editor.setLanguage($("language").value) : null));
  $("import-source").addEventListener("click", () => $("source-file").click());
  $("source-file").addEventListener("change", task(async () => {
    const file = $("source-file").files[0];
    $("source-file").value = "";
    if (!file) return;
    if (file.size > config.max_content) throw new Error("Textdatei darf maximal 10 MiB groß sein.");
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    await editor.setText(source, file.name);
    notice("Textdatei wurde ohne Änderungen eingelesen.");
  }));
  $("rich-toolbar").addEventListener("mousedown", event => {
    const button = event.target.closest("button[data-command]");
    if (!button) return;
    event.preventDefault();
    $("rich-editor").focus();
    document.execCommand(button.dataset.command, false, button.dataset.value || null);
  });
  $("rich-editor").addEventListener("paste", event => {
    event.preventDefault();
    const html = event.clipboardData.getData("text/html");
    if (html) {
      const safe = DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "img", "video", "audio", "iframe", "object", "form", "input", "svg", "math"], FORBID_ATTR: ["style", "class", "id"] });
      document.execCommand("insertHTML", false, safe);
    } else document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
  });
  $("rich-editor").addEventListener("drop", event => event.preventDefault());
  bindDropzone("new-dropzone", "new-file-input", queueFiles);
  bindDropzone("detail-dropzone", "detail-file-input", uploadFiles);
  let debounce;
  $("search").addEventListener("input", () => { clearTimeout(debounce); debounce = setTimeout(() => loadList().catch(handleError), 200); });
  $("sort").addEventListener("change", task(loadList));
  $("order").addEventListener("change", task(loadList));
  $("select-all").addEventListener("change", () => {
    const checked = $("select-all").checked;
    $("entries").querySelectorAll('input[type="checkbox"]').forEach(input => { input.checked = checked; input.dispatchEvent(new Event("change")); });
    updateSelected();
  });
  $("delete-selected").addEventListener("click", task(async () => {
    if (!confirm(`${selected.size} Einträge einschließlich Dateien unwiderruflich löschen?`)) return;
    await api("/api/entries/delete", { method: "POST", body: { ids: [...selected] } });
    await loadList();
  }));
  $("delete-entry").addEventListener("click", task(async () => {
    if (!confirm("Diesen Eintrag einschließlich aller Dateien unwiderruflich löschen?")) return;
    await api(`/api/entries/${currentEntry.id}`, { method: "DELETE" });
    location.href = "/";
  }));
  $("copy-source").addEventListener("click", task(copySource));
  $("copy-formatted").addEventListener("click", task(copyFormatted));
  $("copy-plain").addEventListener("click", task(async () => {
    if (!navigator.clipboard) throw new Error("Die Zwischenablage benötigt HTTPS oder localhost.");
    await navigator.clipboard.writeText($("rendered").innerText);
    notice("Nur Text wurde kopiert.");
  }));
  $("pause-upload").addEventListener("click", () => { paused = true; activeXHR?.abort(); });
  window.addEventListener("beforeunload", event => { if (uploading) { event.preventDefault(); event.returnValue = ""; } });
  window.addEventListener("popstate", task(route));
  await route();
}
start().catch(handleError);
