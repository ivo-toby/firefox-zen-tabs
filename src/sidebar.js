// Pinned Folders: Essentials and folders of sites that double as tabs.
// State lives in storage.local. The link between an entry and its tab is stored
// on the tab itself (sessions.setTabValue), so it survives restarts.
// No content scripts, no host permissions, no network requests of its own.

import {
  ESSENTIALS, ROOT, allSites, convertV1, emptyState, find, insert, isFolder, move, remove, sitesIn, update,
} from "./tree.js";
import { exportState, importState, isOpenable, resolveContainer } from "./transfer.js";

const STORE_KEY = "pinnedFolders.v2";
const OLD_STORE_KEY = "pinnedFolders.v1";
const BIND_KEY = "pf-item";
const NO_CONTAINER = "firefox-default";
const MAX_ICON_LEN = 8192;
const DRAG_SITE = "text/x-pf-site";
const DRAG_FOLDER = "text/x-pf-folder";
const DRAG_TAB = "text/x-pf-tab";

let state = emptyState();
let revision = 0; // counts local changes, so a slow read cannot undo one
let contexts = []; // the containers of this Firefox profile
let siteTabs = new Map(); // site id -> tab
let looseTabs = []; // tabs in this window that belong to no entry
let windowId = null;
let editingId = null;
let dragging = false;
let pending = false;
let syncTimer = null;
let flashTimer = null;
const closing = new Set();
const opening = new Set();

const $ = (id) => document.getElementById(id);
const uid = () => crypto.randomUUID();
const run = (handler) => Promise.resolve(handler()).catch(console.error);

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

async function loadState() {
  const before = revision;
  const stored = await browser.storage.local.get([STORE_KEY, OLD_STORE_KEY]);
  if (before !== revision) return;
  const current = stored[STORE_KEY];
  const old = stored[OLD_STORE_KEY];
  if (current && Array.isArray(current.folders)) state = current;
  else if (old && Array.isArray(old.folders)) await saveState(convertV1(old));
  else state = emptyState();
}

async function saveState(next) {
  state = next;
  revision += 1;
  await browser.storage.local.set({ [STORE_KEY]: state });
}

async function commit(next) {
  if (next !== state) await saveState(next);
  await sync();
}

// ---------- containers ----------

async function loadContexts() {
  // The query fails when containers are turned off in this profile.
  contexts = await browser.contextualIdentities.query({}).catch(() => []);
}

const contextOfTab = (tab) =>
  contexts.find((context) => context.cookieStoreId === tab.cookieStoreId) || null;

const toContainer = (context) => (context ? { id: context.cookieStoreId, name: context.name } : null);

// ---------- tabs ----------

function sameOrigin(a, b) {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch (_) {
    return false;
  }
}

// Copies the icon, and an unknown container, from linked tabs to their entries.
function learnFromTabs(current) {
  let next = current;
  for (const site of allSites(current)) {
    const tab = siteTabs.get(site.id);
    if (!tab) continue;
    const icon = tab.favIconUrl;
    const isNewIcon = icon && icon !== site.icon && icon.length <= MAX_ICON_LEN &&
      tab.status === "complete" && sameOrigin(tab.url, site.url);
    if (isNewIcon) next = update(next, site.id, { icon });
    if (site.container === undefined) {
      next = update(next, site.id, { container: toContainer(contextOfTab(tab)) });
    }
  }
  return next;
}

async function sync() {
  await Promise.all([loadState(), loadContexts()]);
  const tabs = (await browser.tabs.query({})).filter((tab) => !closing.has(tab.id));
  const known = new Set(allSites(state).map((site) => site.id));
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

  siteTabs = next;
  looseTabs = tabs
    .filter((tab) => tab.windowId === windowId && !bound.has(tab.id))
    .sort((a, b) => a.index - b.index);

  const learned = learnFromTabs(state);
  if (learned !== state) await saveState(learned);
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

async function openSite(site) {
  const tab = siteTabs.get(site.id);
  if (tab) return focusTab(tab);
  if (!isOpenable(site.url)) return flash("Only http(s) addresses can be opened.");
  const context = resolveContainer(site.container, contexts);
  if (site.container && !context) {
    return flash(`The container "${site.container.name}" does not exist. Edit the entry to choose another one.`);
  }
  if (opening.has(site.id)) return;
  opening.add(site.id);
  try {
    const created = await browser.tabs.create({
      url: site.url,
      active: true,
      cookieStoreId: context ? context.cookieStoreId : NO_CONTAINER,
    });
    await browser.sessions.setTabValue(created.id, BIND_KEY, site.id);
    await sync();
  } finally {
    opening.delete(site.id);
  }
}

async function resetSite(site) {
  const tab = siteTabs.get(site.id);
  if (!tab) return openSite(site);
  await browser.tabs.update(tab.id, { url: site.url, active: true });
}

async function closeSiteTab(site) {
  const tab = siteTabs.get(site.id);
  if (tab) await browser.tabs.remove(tab.id);
}

async function addTab(tab, target) {
  if (!isOpenable(tab.url)) return flash("Only http(s) pages can be added.");
  const icon = tab.favIconUrl;
  const site = {
    id: uid(),
    title: tab.title || tab.url,
    url: tab.url,
    container: toContainer(contextOfTab(tab)),
    ...(icon && icon.length <= MAX_ICON_LEN ? { icon } : {}),
  };
  const next = insert(state, site, target);
  if (next === state) return;
  // Save first, so another window never sees a link to an entry it does not know.
  await saveState(next);
  await browser.sessions.setTabValue(tab.id, BIND_KEY, site.id);
  await sync();
}

async function addCurrentTab(parentId) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  for (const linked of siteTabs.values()) {
    if (linked.id === tab.id) return flash("This tab already belongs to an entry.");
  }
  await addTab(tab, { parentId });
}

async function addFolder(parentId) {
  const folder = { id: uid(), name: "New folder", collapsed: false, children: [] };
  editingId = folder.id;
  await commit(insert(state, folder, { parentId }));
}

// Removes a site, or a folder with everything in it. Open tabs stay open and
// become normal tabs.
async function removeNode(id) {
  const found = find(state, id);
  if (!found) return;
  const tabs = sitesIn([found.node]).map((site) => siteTabs.get(site.id)).filter(Boolean);
  await saveState(remove(state, id));
  await Promise.all(tabs.map((tab) => browser.sessions.removeTabValue(tab.id, BIND_KEY).catch(() => {})));
  await sync();
}

async function moveLooseTab(tabId, target, position) {
  const tab = looseTabs.find((entry) => entry.id === tabId);
  if (!tab || tab.id === target.id) return;
  // tabs.move takes the final index, counted without the moved tab.
  const shift = tab.index < target.index ? -1 : 0;
  const index = target.index + shift + (position === "after" ? 1 : 0);
  await browser.tabs.move(tab.id, { index });
}

// ---------- rendering ----------

function isEditing() {
  const active = document.activeElement;
  return Boolean(active && active.closest("form.edit"));
}

function stopEditing() {
  editingId = null;
  if (document.activeElement) document.activeElement.blur();
}

function startEditing(id) {
  editingId = id;
  render();
}

function markContainer(node, context) {
  if (!context) return node;
  node.classList.add("contained");
  node.style.setProperty("--container", context.colorCode);
  return node;
}

function tooltip(address, context, container) {
  const name = context ? context.name : container && `${container.name} (missing)`;
  return name ? `${address}\nContainer: ${name}` : address;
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
      run(handler);
    },
  });
}

function activate(node, handler) {
  node.addEventListener("click", () => run(handler));
  node.addEventListener("keydown", (event) => {
    if (event.target !== node) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      run(handler);
    }
  });
}

// Where in a node the pointer is. Each function returns "before", "after" or "inside".
const inRow = (event, node) => {
  const box = node.getBoundingClientRect();
  return event.clientY < box.top + box.height / 2 ? "before" : "after";
};
const inTile = (event, node) => {
  const box = node.getBoundingClientRect();
  return event.clientX < box.left + box.width / 2 ? "before" : "after";
};
const inFolderHead = (event, node) => {
  // The top level holds folders only, so a site or tab always goes inside.
  if (!event.dataTransfer.types.includes(DRAG_FOLDER) && node.dataset.parent === ROOT) return "inside";
  const box = node.getBoundingClientRect();
  const part = (event.clientY - box.top) / box.height;
  if (part < 0.3) return "before";
  return part > 0.7 ? "after" : "inside";
};
const inside = () => "inside";

function clearDropMarks() {
  for (const node of document.querySelectorAll("[data-drop]")) delete node.dataset.drop;
}

function acceptDrops(node, types, positionOf, onDrop, marked = node) {
  const accepts = (event) => types.some((type) => event.dataTransfer.types.includes(type));
  node.addEventListener("dragover", (event) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    clearDropMarks();
    marked.dataset.drop = positionOf(event, node);
  });
  node.addEventListener("dragleave", () => { delete marked.dataset.drop; });
  node.addEventListener("drop", (event) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    clearDropMarks();
    const data = {
      nodeId: event.dataTransfer.getData(DRAG_SITE) || event.dataTransfer.getData(DRAG_FOLDER),
      tabId: Number(event.dataTransfer.getData(DRAG_TAB)),
    };
    const position = positionOf(event, node);
    run(() => onDrop(data, position));
  });
}

function makeDraggable(node, type, value) {
  node.draggable = true;
  node.addEventListener("dragstart", (event) => {
    event.stopPropagation();
    dragging = true;
    event.dataTransfer.setData(type, String(value));
    event.dataTransfer.effectAllowed = "move";
  });
  node.addEventListener("dragend", () => {
    dragging = false;
    clearDropMarks();
    if (pending) render();
  });
}

function targetFor(node, parentId, position) {
  if (position === "before") return { parentId, beforeId: node.id };
  if (position === "after") return { parentId, afterId: node.id };
  return { parentId: node.id };
}

async function dropInto(target, { nodeId, tabId }) {
  if (nodeId) return commit(move(state, nodeId, target));
  const tab = looseTabs.find((entry) => entry.id === tabId);
  if (tab) return addTab(tab, target);
}

function textInput(label, value) {
  return el("input", { type: "text", value, placeholder: label, "aria-label": label });
}

// extraButtons and the delete button run outside the form, so they close it first.
function editForm({ fields, onSave, onDelete, deleteLabel, confirmLabel, extraButtons = [] }) {
  const leaveAnd = (handler) => () => { stopEditing(); render(); run(handler); };
  const deleteButton = el("button", { type: "button", class: "danger", text: deleteLabel });
  let confirmed = !confirmLabel;
  deleteButton.addEventListener("click", () => {
    if (confirmed) return leaveAnd(onDelete)();
    confirmed = true;
    deleteButton.textContent = confirmLabel;
  });
  const form = el("form", { class: "edit" },
    ...fields,
    el("div", { class: "row-buttons" },
      el("button", { type: "submit", text: "Save" }),
      el("button", { type: "button", text: "Cancel", onclick: leaveAnd(() => {}) }),
      ...extraButtons.map(([text, handler]) => el("button", { type: "button", text, onclick: leaveAnd(handler) })),
      deleteButton));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    stopEditing();
    run(onSave);
  });
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") leaveAnd(() => {})();
  });
  setTimeout(() => { fields[0].focus(); fields[0].select(); }, 0);
  return form;
}

const KEEP = "keep"; // the container of this entry does not exist here

function containerSelect(site) {
  const context = resolveContainer(site.container, contexts);
  const isMissing = Boolean(site.container) && !context;
  const selected = context ? context.cookieStoreId : isMissing ? KEEP : "";
  const option = (value, text) => el("option", { value, text, selected: value === selected });
  return el("select", { "aria-label": "Container" },
    option("", "No container"),
    isMissing ? option(KEEP, `${site.container.name} (missing)`) : null,
    ...contexts.map((entry) => option(entry.cookieStoreId, entry.name)));
}

function siteForm(site) {
  const title = textInput("Name", site.title);
  const url = textInput("Home address", site.url);
  const container = containerSelect(site);
  const save = async () => {
    const address = url.value.trim();
    if (address && !isOpenable(address)) {
      flash("Address not changed: it must start with http:// or https://");
    }
    const isNewAddress = isOpenable(address) && address !== site.url;
    const chosen = contexts.find((entry) => entry.cookieStoreId === container.value);
    await commit(update(state, site.id, {
      title: title.value.trim() || site.title,
      ...(isNewAddress ? { url: address, icon: undefined } : {}),
      ...(container.value === KEEP ? {} : { container: toContainer(chosen) }),
    }));
  };
  return editForm({
    fields: [title, url, container],
    onSave: save,
    onDelete: () => removeNode(site.id),
    deleteLabel: "Remove entry",
    extraButtons: siteTabs.has(site.id)
      ? [["Back to home address", () => resetSite(site)], ["Close tab", () => closeSiteTab(site)]]
      : [],
  });
}

function folderForm(folder) {
  const name = textInput("Folder name", folder.name);
  const count = sitesIn(folder.children).length;
  const isFilled = folder.children.length > 0;
  return editForm({
    fields: [name],
    onSave: () => commit(update(state, folder.id, { name: name.value.trim() || folder.name })),
    onDelete: () => removeNode(folder.id),
    deleteLabel: "Delete folder",
    confirmLabel: isFilled && `Delete with all content (${count} ${count === 1 ? "site" : "sites"})?`,
  });
}

const isActive = (tab) => Boolean(tab && tab.active && tab.windowId === windowId);

function siteAttributes(site, tab, className) {
  return {
    class: className + (tab ? "" : " closed") + (isActive(tab) ? " active" : ""),
    tabindex: "0",
    role: "button",
    "data-id": site.id,
  };
}

function renderEssential(site) {
  if (editingId === site.id) return siteForm(site);
  const tab = siteTabs.get(site.id);
  const context = resolveContainer(site.container, contexts);
  const tile = el("div", {
    ...siteAttributes(site, tab, "tile"),
    title: `${site.title}\n${tooltip(tab ? tab.url : site.url, context, site.container)}`,
    "aria-label": site.title,
    oncontextmenu: (event) => { event.preventDefault(); startEditing(site.id); },
  }, iconFor((tab && tab.favIconUrl) || site.icon, site.title));
  activate(tile, () => openSite(site));
  makeDraggable(tile, DRAG_SITE, site.id);
  acceptDrops(tile, [DRAG_SITE, DRAG_TAB], inTile,
    (data, position) => dropInto(targetFor(site, ESSENTIALS, position), data));
  return markContainer(tile, context);
}

function renderSite(site, parentId) {
  if (editingId === site.id) return siteForm(site);
  const tab = siteTabs.get(site.id);
  const context = resolveContainer(site.container, contexts);
  const row = el("div", {
    ...siteAttributes(site, tab, "row"),
    title: tooltip(tab ? tab.url : site.url, context, site.container),
  },
    iconFor((tab && tab.favIconUrl) || site.icon, site.title),
    el("span", { class: "label", text: site.title }),
    tab ? el("span", { class: "dot", title: "Open" }) : null,
    el("span", { class: "actions" },
      tab ? iconButton("↺", "Back to home address", () => resetSite(site)) : null,
      tab ? iconButton("×", "Close tab, keep entry", () => closeSiteTab(site)) : null,
      iconButton("✎", "Edit entry", () => startEditing(site.id))));

  activate(row, () => openSite(site));
  makeDraggable(row, DRAG_SITE, site.id);
  acceptDrops(row, [DRAG_SITE, DRAG_FOLDER, DRAG_TAB], inRow,
    (data, position) => dropInto(targetFor(site, parentId, position), data));
  return markContainer(row, context);
}

function renderFolder(folder, parentId) {
  const box = el("div", { class: "folder", "data-id": folder.id });

  if (editingId === folder.id) {
    box.append(folderForm(folder));
  } else {
    const head = el("div", {
      class: "folder-head",
      tabindex: "0",
      role: "button",
      "aria-expanded": String(!folder.collapsed),
      "data-parent": parentId,
    },
      el("span", { class: "caret", text: folder.collapsed ? "▸" : "▾" }),
      el("span", { class: "label", text: folder.name }),
      el("span", { class: "actions" },
        iconButton("+", "Add current tab to this folder", () => addCurrentTab(folder.id)),
        iconButton("⊞", "New folder in this folder", () => addFolder(folder.id)),
        iconButton("✎", "Rename or delete folder", () => startEditing(folder.id))));
    activate(head, () => {
      const found = find(state, folder.id);
      if (found) return commit(update(state, folder.id, { collapsed: !found.node.collapsed }));
    });
    makeDraggable(head, DRAG_FOLDER, folder.id);
    acceptDrops(head, [DRAG_SITE, DRAG_FOLDER, DRAG_TAB], inFolderHead,
      (data, position) => dropInto(targetFor(folder, parentId, position), data), box);
    box.append(head);
  }

  if (!folder.collapsed) {
    const children = el("div", { class: "children" });
    if (folder.children.length === 0) {
      children.append(el("div", { class: "empty", text: "Empty. Drag a tab here, or use + on the folder." }));
    }
    for (const node of folder.children) {
      children.append(isFolder(node) ? renderFolder(node, folder.id) : renderSite(node, folder.id));
    }
    box.append(children);
  }
  return box;
}

function renderLooseTab(tab) {
  const title = tab.title || tab.url || "New tab";
  const context = contextOfTab(tab);
  const row = el("div", {
    class: "row" + (tab.active ? " active" : ""),
    tabindex: "0",
    role: "button",
    "data-tab": tab.id,
    title: tooltip(tab.url, context),
  },
    iconFor(tab.favIconUrl, title),
    el("span", { class: "label", text: title }),
    el("span", { class: "actions" },
      iconButton("×", "Close tab", () => browser.tabs.remove(tab.id))));
  activate(row, () => focusTab(tab));
  makeDraggable(row, DRAG_TAB, tab.id);
  acceptDrops(row, [DRAG_TAB], inRow, ({ tabId }, position) => moveLooseTab(tabId, tab, position));
  return markContainer(row, context);
}

function render() {
  if (dragging || isEditing()) {
    pending = true;
    return;
  }
  pending = false;

  const essentials = $("essentials");
  essentials.replaceChildren(...state.essentials.map(renderEssential));
  if (state.essentials.length === 0) {
    essentials.append(el("div", { class: "empty", text: "Drag your most used sites here." }));
  }

  const folders = $("folders");
  folders.replaceChildren(...state.folders.map((folder) => renderFolder(folder, ROOT)));
  if (state.folders.length === 0) {
    folders.append(el("div", { class: "empty", text: "No folders yet. Create one, then drag tabs into it." }));
  }

  const loose = $("loose");
  loose.replaceChildren();
  if (looseTabs.length === 0) {
    loose.append(el("div", { class: "empty", text: "No other tabs in this window." }));
  }
  for (const tab of looseTabs) loose.append(renderLooseTab(tab));
}

// ---------- export / import ----------

async function importSetup(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    return flash("That is not valid JSON.");
  }
  const result = importState(parsed, contexts, uid);
  if (!result) return flash("Expected an object with a folders list.");
  await commit(result.state);
  const missing = result.missing.length > 0 ? ` Missing containers: ${result.missing.join(", ")}.` : "";
  flash(`Imported ${allSites(result.state).length} site(s). Open tabs were left as normal tabs.${missing}`);
}

// ---------- wiring ----------

function wire() {
  $("add-folder").addEventListener("click", () => run(() => addFolder(ROOT)));
  $("new-tab").addEventListener("click", () => browser.tabs.create({}));
  $("toggle-transfer").addEventListener("click", () => {
    const pane = $("transfer");
    pane.hidden = !pane.hidden;
    $("toggle-transfer").setAttribute("aria-expanded", String(!pane.hidden));
  });
  $("export").addEventListener("click", async () => {
    const text = JSON.stringify(exportState(state, contexts), null, 2);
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

  acceptDrops($("essentials"), [DRAG_SITE, DRAG_TAB], inside,
    (data) => dropInto({ parentId: ESSENTIALS }, data));
  acceptDrops($("folders"), [DRAG_FOLDER], inside, (data) => dropInto({ parentId: ROOT }, data));
  // Dropping a site on the open-tabs section removes the entry and keeps the tab.
  acceptDrops($("loose-section"), [DRAG_SITE], inside, ({ nodeId }) => removeNode(nodeId));

  for (const event of ["onCreated", "onUpdated", "onRemoved"]) {
    browser.contextualIdentities[event].addListener(scheduleSync);
  }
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
