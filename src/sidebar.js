"use strict";

// Hybrid Sidebar: folders of sites that double as tabs.
// State lives in storage.local. The link between an entry and its tab is stored
// on the tab itself (sessions.setTabValue), so it survives restarts.
// No content scripts, no host permissions, no network requests of its own.

const STORE_KEY = "hybridSidebar.v1";
const BIND_KEY = "hs-item";
const MAX_ICON_LEN = 8192;
const DRAG_ITEM = "text/x-hs-item";
const DRAG_TAB = "text/x-hs-tab";

let state = { folders: [] };
let itemTabs = new Map(); // item id -> tab
let looseTabs = []; // tabs in this window that belong to no entry
let windowId = null;
let editing = null; // { kind: "folder" | "item", id }
let dragging = false;
let pending = false;
let syncTimer = null;
let flashTimer = null;
const closing = new Set();

const $ = (id) => document.getElementById(id);
const uid = () => crypto.randomUUID();
const isOpenable = (url) => /^https?:\/\//i.test(url || "");

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const kid of kids) if (kid) node.append(kid);
  return node;
}

function flash(message) {
  $("flash").textContent = message;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { $("flash").textContent = ""; }, 4000);
}

// ---------- state ----------

const allItems = () => state.folders.flatMap((folder) => folder.items);

function findItem(id) {
  for (const folder of state.folders) {
    const index = folder.items.findIndex((item) => item.id === id);
    if (index !== -1) return { folder, item: folder.items[index], index };
  }
  return null;
}

async function loadState() {
  const stored = await browser.storage.local.get(STORE_KEY);
  const value = stored[STORE_KEY];
  state = value && Array.isArray(value.folders) ? value : { folders: [] };
}

async function saveState() {
  await browser.storage.local.set({ [STORE_KEY]: state });
}

async function commit() {
  await saveState();
  await sync();
}

// ---------- tabs ----------

function sameOrigin(a, b) {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch (_) {
    return false;
  }
}

function rememberIcons() {
  let changed = false;
  for (const [id, tab] of itemTabs) {
    const found = findItem(id);
    const icon = tab.favIconUrl;
    if (!found || !icon || icon.length > MAX_ICON_LEN) continue;
    if (tab.status !== "complete" || !sameOrigin(tab.url, found.item.url)) continue;
    if (found.item.icon !== icon) {
      found.item.icon = icon;
      changed = true;
    }
  }
  return changed;
}

async function sync() {
  await loadState();
  const tabs = (await browser.tabs.query({})).filter((tab) => !closing.has(tab.id));
  const known = new Set(allItems().map((item) => item.id));
  const claims = [];

  await Promise.all(tabs.map(async (tab) => {
    let id;
    try {
      id = await browser.sessions.getTabValue(tab.id, BIND_KEY);
    } catch (_) {
      return;
    }
    if (!id) return;
    if (!known.has(id)) {
      browser.sessions.removeTabValue(tab.id, BIND_KEY).catch(() => {});
      return;
    }
    claims.push([id, tab]);
  }));

  // A duplicated tab copies the link. The oldest tab keeps it.
  claims.sort((a, b) => a[1].id - b[1].id);
  const next = new Map();
  const bound = new Set();
  for (const [id, tab] of claims) {
    if (next.has(id)) {
      browser.sessions.removeTabValue(tab.id, BIND_KEY).catch(() => {});
      continue;
    }
    next.set(id, tab);
    bound.add(tab.id);
  }

  itemTabs = next;
  looseTabs = tabs
    .filter((tab) => tab.windowId === windowId && !bound.has(tab.id))
    .sort((a, b) => a.index - b.index);

  if (rememberIcons()) await saveState();
  render();
}

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync().catch(console.error), 60);
}

async function focusTab(tab) {
  await browser.tabs.update(tab.id, { active: true });
  if (tab.windowId !== windowId) await browser.windows.update(tab.windowId, { focused: true });
}

async function openItem(item) {
  const tab = itemTabs.get(item.id);
  if (tab) return focusTab(tab);
  if (!isOpenable(item.url)) return flash("Only http(s) addresses can be opened.");
  const created = await browser.tabs.create({ url: item.url, active: true });
  await browser.sessions.setTabValue(created.id, BIND_KEY, item.id);
  scheduleSync();
}

async function resetItem(item) {
  const tab = itemTabs.get(item.id);
  if (!tab) return openItem(item);
  await browser.tabs.update(tab.id, { url: item.url, active: true });
}

async function closeItemTab(item) {
  const tab = itemTabs.get(item.id);
  if (tab) await browser.tabs.remove(tab.id);
}

async function addTab(tab, folderId, beforeId) {
  if (!isOpenable(tab.url)) return flash("Only http(s) pages can be added.");
  const folder = state.folders.find((entry) => entry.id === folderId);
  if (!folder) return;
  const item = { id: uid(), title: tab.title || tab.url, url: tab.url };
  if (tab.favIconUrl && tab.favIconUrl.length <= MAX_ICON_LEN) item.icon = tab.favIconUrl;
  const at = beforeId ? folder.items.findIndex((entry) => entry.id === beforeId) : -1;
  if (at === -1) folder.items.push(item);
  else folder.items.splice(at, 0, item);
  folder.collapsed = false;
  // Save first, so another window never sees a link to an entry it does not know.
  await saveState();
  await browser.sessions.setTabValue(tab.id, BIND_KEY, item.id);
  await sync();
}

async function addCurrentTab(folderId) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  for (const linked of itemTabs.values()) {
    if (linked.id === tab.id) return flash("This tab already belongs to an entry.");
  }
  await addTab(tab, folderId);
}

async function moveItem(itemId, folderId, beforeId) {
  if (itemId === beforeId) return;
  const found = findItem(itemId);
  const target = state.folders.find((entry) => entry.id === folderId);
  if (!found || !target) return;
  found.folder.items.splice(found.index, 1);
  const at = beforeId ? target.items.findIndex((entry) => entry.id === beforeId) : -1;
  if (at === -1) target.items.push(found.item);
  else target.items.splice(at, 0, found.item);
  target.collapsed = false;
  await commit();
}

// Removes the entry. Its tab, if any, stays open and becomes a normal tab.
async function deleteItem(itemId) {
  const found = findItem(itemId);
  if (!found) return;
  const tab = itemTabs.get(itemId);
  found.folder.items.splice(found.index, 1);
  await saveState();
  if (tab) await browser.sessions.removeTabValue(tab.id, BIND_KEY).catch(() => {});
  await sync();
}

async function deleteFolder(folderId) {
  const index = state.folders.findIndex((entry) => entry.id === folderId);
  if (index === -1) return;
  const tabs = state.folders[index].items.map((item) => itemTabs.get(item.id)).filter(Boolean);
  state.folders.splice(index, 1);
  await saveState();
  await Promise.all(tabs.map((tab) => browser.sessions.removeTabValue(tab.id, BIND_KEY).catch(() => {})));
  await sync();
}

// ---------- rendering ----------

function isTyping() {
  const active = document.activeElement;
  return Boolean(active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA"));
}

function stopEditing() {
  editing = null;
  if (document.activeElement) document.activeElement.blur();
}

function iconFor(src, title) {
  const letter = el("span", { class: "icon letter", text: (title || "?").trim().charAt(0) || "?" });
  if (!src) return letter;
  const img = el("img", { class: "icon", src, alt: "" });
  img.addEventListener("error", () => img.replaceWith(letter));
  return img;
}

function iconButton(glyph, label, handler, extraClass) {
  return el("button", {
    type: "button",
    class: "icon-btn" + (extraClass ? " " + extraClass : ""),
    title: label,
    "aria-label": label,
    text: glyph,
    onclick: (event) => {
      event.stopPropagation();
      Promise.resolve(handler()).catch(console.error);
    },
  });
}

function activate(node, handler) {
  node.addEventListener("click", () => Promise.resolve(handler()).catch(console.error));
  node.addEventListener("keydown", (event) => {
    if (event.target !== node) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      Promise.resolve(handler()).catch(console.error);
    }
  });
}

function acceptDrops(node, onDrop, acceptTabs = true) {
  const accepts = (event) => {
    const types = Array.from(event.dataTransfer.types);
    return types.includes(DRAG_ITEM) || (acceptTabs && types.includes(DRAG_TAB));
  };
  node.addEventListener("dragover", (event) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    node.classList.add("drop");
  });
  node.addEventListener("dragleave", () => node.classList.remove("drop"));
  node.addEventListener("drop", (event) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    node.classList.remove("drop");
    const itemId = event.dataTransfer.getData(DRAG_ITEM);
    const tabId = Number(event.dataTransfer.getData(DRAG_TAB));
    Promise.resolve(onDrop({ itemId, tabId })).catch(console.error);
  });
}

function makeDraggable(node, type, value) {
  node.draggable = true;
  node.addEventListener("dragstart", (event) => {
    dragging = true;
    event.dataTransfer.setData(type, String(value));
    event.dataTransfer.effectAllowed = "move";
  });
  node.addEventListener("dragend", () => {
    dragging = false;
    if (pending) render();
  });
}

async function dropInto(folderId, beforeId, { itemId, tabId }) {
  if (itemId) return moveItem(itemId, folderId, beforeId);
  const tab = looseTabs.find((entry) => entry.id === tabId);
  if (tab) return addTab(tab, folderId, beforeId);
}

function editForm(fields, onSave, onDelete, deleteLabel, extraClass) {
  const inputs = fields.map((field) =>
    el("input", { type: "text", value: field.value, placeholder: field.label, "aria-label": field.label }));
  const form = el("form", { class: "edit" + (extraClass ? " " + extraClass : "") },
    ...inputs,
    el("div", { class: "row-buttons" },
      el("button", { type: "submit", text: "Save" }),
      el("button", { type: "button", text: "Cancel", onclick: () => { stopEditing(); render(); } }),
      el("button", {
        type: "button",
        class: "danger",
        text: deleteLabel,
        onclick: () => { stopEditing(); Promise.resolve(onDelete()).catch(console.error); },
      })));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = inputs.map((input) => input.value.trim());
    stopEditing();
    Promise.resolve(onSave(values)).catch(console.error);
  });
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { stopEditing(); render(); }
  });
  setTimeout(() => { inputs[0].focus(); inputs[0].select(); }, 0);
  return form;
}

function renderItem(folder, item) {
  if (editing && editing.kind === "item" && editing.id === item.id) {
    return editForm(
      [{ label: "Name", value: item.title }, { label: "Home address", value: item.url }],
      async ([title, url]) => {
        // Look the entry up again: state may have been reloaded while typing.
        const found = findItem(item.id);
        if (!found) return sync();
        if (title) found.item.title = title;
        if (url && isOpenable(url)) {
          if (url !== found.item.url) delete found.item.icon;
          found.item.url = url;
        } else if (url) {
          flash("Address not changed: it must start with http:// or https://");
        }
        await commit();
      },
      () => deleteItem(item.id),
      "Remove entry");
  }

  const tab = itemTabs.get(item.id);
  const isActive = Boolean(tab && tab.active && tab.windowId === windowId);
  const row = el("div", {
    class: "row" + (tab ? "" : " closed") + (isActive ? " active" : ""),
    tabindex: "0",
    role: "button",
    title: tab ? tab.url : item.url,
  },
    iconFor((tab && tab.favIconUrl) || item.icon, item.title),
    el("span", { class: "label", text: item.title }),
    tab ? el("span", { class: "dot", title: "Open" }) : null,
    el("span", { class: "actions" },
      tab ? iconButton("↺", "Back to home address", () => resetItem(item)) : null,
      tab ? iconButton("×", "Close tab, keep entry", () => closeItemTab(item)) : null,
      iconButton("✎", "Edit entry", () => { editing = { kind: "item", id: item.id }; render(); })));

  activate(row, () => openItem(item));
  makeDraggable(row, DRAG_ITEM, item.id);
  acceptDrops(row, (data) => dropInto(folder.id, item.id, data));
  return row;
}

function renderFolder(folder) {
  const box = el("div", { class: "folder" });

  if (editing && editing.kind === "folder" && editing.id === folder.id) {
    box.append(editForm(
      [{ label: "Folder name", value: folder.name }],
      async ([name]) => {
        const fresh = state.folders.find((entry) => entry.id === folder.id);
        if (fresh && name) fresh.name = name;
        await commit();
      },
      () => deleteFolder(folder.id),
      "Delete folder",
      "folder-edit"));
  } else {
    const head = el("div", {
      class: "folder-head",
      tabindex: "0",
      role: "button",
      "aria-expanded": String(!folder.collapsed),
    },
      el("span", { class: "caret", text: folder.collapsed ? "▸" : "▾" }),
      el("span", { class: "label", text: folder.name }),
      el("span", { class: "actions" },
        iconButton("+", "Add current tab to this folder", () => addCurrentTab(folder.id)),
        iconButton("✎", "Rename or delete folder", () => { editing = { kind: "folder", id: folder.id }; render(); })));
    activate(head, async () => {
      const fresh = state.folders.find((entry) => entry.id === folder.id);
      if (fresh) fresh.collapsed = !fresh.collapsed;
      await commit();
    });
    acceptDrops(head, (data) => dropInto(folder.id, null, data));
    box.append(head);
  }

  if (!folder.collapsed) {
    if (folder.items.length === 0) {
      box.append(el("div", { class: "empty", text: "Empty. Drag a tab here, or use + on the folder." }));
    }
    for (const item of folder.items) box.append(renderItem(folder, item));
  }
  return box;
}

function renderLooseTab(tab) {
  const title = tab.title || tab.url || "New tab";
  const row = el("div", {
    class: "row" + (tab.active ? " active" : ""),
    tabindex: "0",
    role: "button",
    title: tab.url,
  },
    iconFor(tab.favIconUrl, title),
    el("span", { class: "label", text: title }),
    el("span", { class: "actions" },
      iconButton("×", "Close tab", () => browser.tabs.remove(tab.id))));
  activate(row, () => focusTab(tab));
  makeDraggable(row, DRAG_TAB, tab.id);
  return row;
}

function render() {
  if (dragging || isTyping()) {
    pending = true;
    return;
  }
  pending = false;

  const folders = $("folders");
  folders.replaceChildren();
  if (state.folders.length === 0) {
    folders.append(el("div", { class: "empty", text: "No folders yet. Create one, then drag tabs into it." }));
  }
  for (const folder of state.folders) folders.append(renderFolder(folder));

  const loose = $("loose");
  loose.replaceChildren();
  if (looseTabs.length === 0) {
    loose.append(el("div", { class: "empty", text: "No other tabs in this window." }));
  }
  for (const tab of looseTabs) loose.append(renderLooseTab(tab));
}

// ---------- export / import ----------

function exportSetup() {
  const folders = state.folders.map((folder) => ({
    name: folder.name,
    collapsed: Boolean(folder.collapsed),
    items: folder.items.map((item) => ({ title: item.title, url: item.url })),
  }));
  return JSON.stringify({ folders }, null, 2);
}

async function importSetup(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    return flash("That is not valid JSON.");
  }
  if (!parsed || !Array.isArray(parsed.folders)) return flash("Expected an object with a folders list.");
  const folders = parsed.folders
    .filter((folder) => folder && typeof folder.name === "string")
    .map((folder) => ({
      id: uid(),
      name: folder.name.slice(0, 200),
      collapsed: Boolean(folder.collapsed),
      items: (Array.isArray(folder.items) ? folder.items : [])
        .filter((item) => item && typeof item.url === "string" && isOpenable(item.url))
        .map((item) => ({
          id: uid(),
          title: String(item.title || item.url).slice(0, 300),
          url: item.url,
        })),
    }));
  state = { folders };
  await commit();
  flash("Imported " + folders.length + " folder(s). Open tabs were left as normal tabs.");
}

// ---------- wiring ----------

function wire() {
  $("add-folder").addEventListener("click", async () => {
    const folder = { id: uid(), name: "New folder", collapsed: false, items: [] };
    state.folders.push(folder);
    await saveState();
    editing = { kind: "folder", id: folder.id };
    await sync();
  });
  $("new-tab").addEventListener("click", () => browser.tabs.create({}));
  $("toggle-transfer").addEventListener("click", () => {
    const pane = $("transfer");
    pane.hidden = !pane.hidden;
    $("toggle-transfer").setAttribute("aria-expanded", String(!pane.hidden));
  });
  $("export").addEventListener("click", async () => {
    const text = exportSetup();
    $("transfer-text").value = text;
    try {
      await navigator.clipboard.writeText(text);
      flash("Setup copied to the clipboard.");
    } catch (_) {
      flash("Copy it from the text box.");
    }
  });
  $("import").addEventListener("click", () => {
    const text = $("transfer-text").value.trim();
    if (!text) return flash("Paste a setup into the text box first.");
    $("transfer-text").blur();
    importSetup(text).catch(console.error);
  });

  // Dropping an entry on the open-tabs section removes the entry and keeps the tab.
  acceptDrops($("loose-section"), ({ itemId }) => (itemId ? deleteItem(itemId) : undefined), false);

  browser.tabs.onCreated.addListener(scheduleSync);
  browser.tabs.onActivated.addListener(scheduleSync);
  browser.tabs.onMoved.addListener(scheduleSync);
  browser.tabs.onAttached.addListener(scheduleSync);
  browser.tabs.onDetached.addListener(scheduleSync);
  browser.tabs.onUpdated.addListener(scheduleSync, {
    properties: ["title", "url", "favIconUrl", "status", "pinned"],
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    // tabs.query can still return a tab while it is closing.
    closing.add(tabId);
    setTimeout(() => closing.delete(tabId), 2000);
    scheduleSync();
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[STORE_KEY]) scheduleSync();
  });
}

async function init() {
  windowId = (await browser.windows.getCurrent()).id;
  wire();
  await sync();
}

init().catch(console.error);
