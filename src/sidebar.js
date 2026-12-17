// Pinned Folders: Essentials and workspaces with folders of sites that double as tabs.
// State lives in storage.local. The link between an entry and its tab is stored
// on the tab itself (sessions.setTabValue), so it survives restarts.
// No content scripts, no host permissions, no network requests of its own.

import {
  ESSENTIALS, allSites, convertV1, emptyState, find, insert, isFolder, matches, move, remove, search, sitesIn, toWorkspaces, update, workspaceOf,
} from "./tree.js";
import { exportState, importState, isOpenable, resolveContainer } from "./transfer.js";

const STORE_KEY = "pinnedFolders.v3";
const V2_STORE_KEY = "pinnedFolders.v2";
const V1_STORE_KEY = "pinnedFolders.v1";
const BIND_KEY = "pf-item"; // on a tab: the entry it belongs to
const SPACE_KEY = "pf-space"; // on a tab or window: its workspace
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
let tabSpaces = new Map(); // tab id -> workspace id, Essentials have none
let workspaceId = null; // the workspace that this window shows
let activeTabId = null;
let syncTurn = 0;
let windowId = null;
let editingId = null;
let query = "";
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
  const stored = await browser.storage.local.get([STORE_KEY, V2_STORE_KEY, V1_STORE_KEY]);
  if (before !== revision) return;
  const current = stored[STORE_KEY];
  const v2 = stored[V2_STORE_KEY];
  const v1 = stored[V1_STORE_KEY];
  if (current && Array.isArray(current.workspaces)) state = current;
  else if (v2 && Array.isArray(v2.folders)) await saveState(toWorkspaces(v2));
  else if (v1 && Array.isArray(v1.folders)) await saveState(convertV1(v1));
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

// ---------- workspaces ----------

const currentWorkspace = () =>
  state.workspaces.find((workspace) => workspace.id === workspaceId) || state.workspaces[0];

async function showWorkspace(id) {
  workspaceId = id;
  await browser.sessions.setWindowValue(windowId, SPACE_KEY, id);
}

// The most recently used tab of a workspace in this window.
function latestTab(id, tabs) {
  return tabs
    .filter((tab) => tab.windowId === windowId && tabSpaces.get(tab.id) === id)
    .reduce((best, tab) => (!best || tab.lastAccessed > best.lastAccessed ? tab : best), null);
}

async function switchWorkspace(id) {
  setQuery("");
  await showWorkspace(id);
  const tab = latestTab(id, [...looseTabs, ...siteTabs.values()]);
  if (tab) await browser.tabs.update(tab.id, { active: true });
  await sync();
}

async function addWorkspace() {
  const workspace = { id: uid(), name: "New workspace", container: null, children: [] };
  editingId = workspace.id;
  setQuery("");
  await saveState({ ...state, workspaces: [...state.workspaces, workspace] });
  await switchWorkspace(workspace.id);
}

// A new loose tab joins the workspace that this window shows.
async function assignLooseTabs() {
  const known = new Set(state.workspaces.map((workspace) => workspace.id));
  const { id } = currentWorkspace();
  await Promise.all(looseTabs.filter((tab) => !known.has(tabSpaces.get(tab.id))).map((tab) => {
    tabSpaces.set(tab.id, id);
    return browser.sessions.setTabValue(tab.id, SPACE_KEY, id).catch(() => {});
  }));
}

// Keeps the workspace and the active tab together. If you go to a tab of another
// workspace, the sidebar follows. If you close a tab, Firefox can pick one from
// another workspace, so the sidebar goes back to a tab of this one.
async function followActiveTab(tabs) {
  const active = tabs.find((tab) => tab.active && tab.windowId === windowId);
  if (!active || active.id === activeTabId) return;
  const wasClosed = closing.has(activeTabId);
  activeTabId = active.id;
  const space = tabSpaces.get(active.id);
  const { id } = currentWorkspace();
  if (!space || space === id) return;
  if (!wasClosed) return showWorkspace(space);
  const tab = latestTab(id, tabs);
  if (tab) await browser.tabs.update(tab.id, { active: true });
}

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
  syncTurn += 1;
  const turn = syncTurn;
  await Promise.all([loadState(), loadContexts()]);
  const tabs = (await browser.tabs.query({})).filter((tab) => !closing.has(tab.id));
  const known = new Set(allSites(state).map((site) => site.id));
  const readValue = (tab, key) => browser.sessions.getTabValue(tab.id, key).catch(() => undefined);
  const links = await Promise.all(tabs.map(async (tab) =>
    ({ tab, id: await readValue(tab, BIND_KEY), space: await readValue(tab, SPACE_KEY) })));
  if (turn !== syncTurn) return; // a newer run has fresher data

  const claims = [];
  for (const { tab, id } of links) {
    if (!id) continue;
    if (known.has(id)) claims.push([id, tab]);
    else browser.sessions.removeTabValue(tab.id, BIND_KEY).catch(() => {});
  }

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

  tabSpaces = new Map(links.filter(({ tab }) => !bound.has(tab.id)).map(({ tab, space }) => [tab.id, space]));
  for (const [id, tab] of siteTabs) {
    const workspace = workspaceOf(state, id);
    if (workspace) tabSpaces.set(tab.id, workspace.id);
  }
  await assignLooseTabs();
  await followActiveTab(tabs);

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

// Firefox never unloads the active tab, so another tab has to become active first.
// That is a tab of the same workspace or an Essential, so the sidebar stays put.
async function leaveTab(tab, unloading) {
  const space = tabSpaces.get(tab.id);
  const others = (await browser.tabs.query({ windowId: tab.windowId, discarded: false }))
    .filter((other) => !unloading.has(other.id))
    .filter((other) => !space || !tabSpaces.get(other.id) || tabSpaces.get(other.id) === space)
    .sort((a, b) => b.lastAccessed - a.lastAccessed);
  if (others.length > 0) await browser.tabs.update(others[0].id, { active: true });
  else await browser.tabs.create({ windowId: tab.windowId });
}

const loadedTabs = (sites) =>
  sites.map((site) => siteTabs.get(site.id)).filter((tab) => tab && !tab.discarded);

async function unloadSites(sites) {
  const ids = new Set(loadedTabs(sites).map((tab) => tab.id));
  const current = (await browser.tabs.query({})).filter((tab) => ids.has(tab.id));
  for (const tab of current.filter((entry) => entry.active)) await leaveTab(tab, ids);
  await browser.tabs.discard([...ids]);
  const left = (await browser.tabs.query({ discarded: false })).filter((tab) => ids.has(tab.id));
  if (left.length > 0) flash(`${left.length} tab(s) stayed loaded. Firefox keeps pages with unsaved changes.`);
  await sync();
}

async function newWorkspaceTab() {
  const { container, name } = currentWorkspace();
  const context = resolveContainer(container, contexts);
  if (container && !context) {
    return flash(`The container "${container.name}" does not exist. Right-click "${name}" to choose another one.`);
  }
  await newTab(context);
}

async function newTab(context) {
  closeNewTabMenu();
  await browser.tabs.create(context ? { cookieStoreId: context.cookieStoreId } : {});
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
  setQuery(""); // a search would hide the new folder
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

async function dropOnWorkspace(id, { nodeId, tabId }) {
  if (nodeId) return commit(move(state, nodeId, { parentId: id }));
  await browser.sessions.setTabValue(tabId, SPACE_KEY, id);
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
  // A workspace holds folders only, so there a site or tab always goes inside.
  const isTopLevel = state.workspaces.some((workspace) => workspace.id === node.dataset.parent);
  if (!event.dataTransfer.types.includes(DRAG_FOLDER) && isTopLevel) return "inside";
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
      onDelete ? deleteButton : null));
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

// For a site or a workspace.
function containerSelect({ container }) {
  const context = resolveContainer(container, contexts);
  const isMissing = Boolean(container) && !context;
  const selected = context ? context.cookieStoreId : isMissing ? KEEP : "";
  const option = (value, text) => el("option", { value, text, selected: value === selected });
  return el("select", { "aria-label": "Container" },
    option("", "No container"),
    isMissing ? option(KEEP, `${container.name} (missing)`) : null,
    ...contexts.map((entry) => option(entry.cookieStoreId, entry.name)));
}

function chosenContainer(select) {
  if (select.value === KEEP) return {};
  return { container: toContainer(contexts.find((entry) => entry.cookieStoreId === select.value)) };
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
    await commit(update(state, site.id, {
      title: title.value.trim() || site.title,
      ...(isNewAddress ? { url: address, icon: undefined } : {}),
      ...chosenContainer(container),
    }));
  };
  return editForm({
    fields: [title, url, container],
    onSave: save,
    onDelete: () => removeNode(site.id),
    deleteLabel: "Remove entry",
    extraButtons: siteTabs.has(site.id)
      ? [
        ["Back to home address", () => resetSite(site)],
        ["Unload tab", () => unloadSites([site])],
        ["Close tab", () => closeSiteTab(site)],
      ]
      : [],
  });
}

function confirmDelete({ children }) {
  const count = sitesIn(children).length;
  return children.length > 0 && `Delete with all content (${count} ${count === 1 ? "site" : "sites"})?`;
}

function workspaceForm(workspace) {
  const name = textInput("Workspace name", workspace.name);
  const container = containerSelect(workspace);
  return editForm({
    fields: [name, container],
    onSave: () => commit(update(state, workspace.id, {
      name: name.value.trim() || workspace.name,
      ...chosenContainer(container),
    })),
    onDelete: state.workspaces.length > 1 && (() => removeNode(workspace.id)),
    deleteLabel: "Delete workspace",
    confirmLabel: confirmDelete(workspace),
  });
}

function folderForm(folder) {
  const name = textInput("Folder name", folder.name);
  return editForm({
    fields: [name],
    onSave: () => commit(update(state, folder.id, { name: name.value.trim() || folder.name })),
    onDelete: () => removeNode(folder.id),
    deleteLabel: "Delete folder",
    confirmLabel: confirmDelete(folder),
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
    tab ? el("span", { class: tab.discarded ? "dot unloaded" : "dot", title: tab.discarded ? "Unloaded" : "Open" }) : null,
    el("span", { class: "actions" },
      tab ? iconButton("↺", "Back to home address", () => resetSite(site)) : null,
      tab && !tab.discarded ? iconButton("☾", "Unload tab", () => unloadSites([site])) : null,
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
        loadedTabs(sitesIn([folder])).length > 0
          ? iconButton("☾", "Unload all tabs in this folder", () => unloadSites(sitesIn([folder])))
          : null,
        iconButton("✎", "Rename or delete folder", () => startEditing(folder.id))));
    activate(head, () => {
      if (query) return; // a search shows every folder open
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

function renderWorkspace(workspace) {
  const isCurrent = workspace.id === currentWorkspace().id;
  const context = resolveContainer(workspace.container, contexts);
  const pill = el("div", {
    class: "pill" + (isCurrent ? " active" : ""),
    tabindex: "0",
    role: "button",
    "aria-pressed": String(isCurrent),
    "data-space": workspace.id,
    title: `${tooltip(workspace.name, context, workspace.container)}\nRight-click to edit`,
    oncontextmenu: (event) => { event.preventDefault(); startEditing(workspace.id); },
  }, el("span", { class: "label", text: workspace.name }));
  activate(pill, () => switchWorkspace(workspace.id));
  acceptDrops(pill, [DRAG_FOLDER, DRAG_TAB], inside, (data) => dropOnWorkspace(workspace.id, data));
  return markContainer(pill, context);
}

function renderWorkspaces() {
  const edited = state.workspaces.find((workspace) => workspace.id === editingId);
  $("workspaces").replaceChildren(
    ...state.workspaces.map(renderWorkspace),
    iconButton("+", "New workspace", addWorkspace),
    ...(edited ? [workspaceForm(edited)] : []));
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

// What the sidebar shows: the current workspace, or the matches of a search in
// all workspaces, with the current one first.
function visible() {
  const { id, children } = currentWorkspace();
  if (!query) {
    return {
      essentials: state.essentials,
      folders: children,
      tabs: looseTabs.filter((tab) => tabSpaces.get(tab.id) === id),
    };
  }
  const { essentials, workspaces } = search(state, query);
  const ordered = workspaces.toSorted((a, b) => Number(b.id === id) - Number(a.id === id));
  return {
    essentials,
    folders: ordered.flatMap((workspace) => workspace.children),
    tabs: looseTabs.filter((tab) => matches(query, tab.title, tab.url)),
  };
}

function setQuery(text) {
  query = text.trim();
  if (!query) $("search").value = "";
}

function openFirstMatch() {
  const { essentials, folders, tabs } = visible();
  const [site] = [...essentials, ...sitesIn(folders)];
  if (!site && tabs.length === 0) return;
  setQuery("");
  render();
  return site ? openSite(site) : focusTab(tabs[0]);
}

function closeNewTabMenu() {
  $("new-tab-menu").hidden = true;
  $("new-tab-in").setAttribute("aria-expanded", "false");
}

function renderNewTabMenu() {
  const { container } = currentWorkspace();
  $("new-tab").title = container ? `Container: ${container.name}` : "";
  $("new-tab-in").hidden = contexts.length === 0;
  if (contexts.length === 0) closeNewTabMenu();
  $("new-tab-menu").replaceChildren(...[null, ...contexts].map((context) => {
    const row = el("div", { class: "row", tabindex: "0", role: "button" },
      el("span", { class: "label", text: context ? context.name : "No container" }));
    activate(row, () => newTab(context));
    return markContainer(row, context);
  }));
}

function render() {
  if (dragging || isEditing()) {
    pending = true;
    return;
  }
  pending = false;

  const { essentials, folders, tabs } = visible();
  $("essentials").replaceChildren(...essentials.map(renderEssential));
  if (state.essentials.length === 0 && !query) {
    $("essentials").append(el("div", { class: "empty", text: "Drag your most used sites here." }));
  }

  renderWorkspaces();
  $("folders").replaceChildren(...folders.map((folder) =>
    renderFolder(folder, workspaceOf(state, folder.id).id)));
  if (query && folders.length === 0) {
    $("folders").append(el("div", { class: "empty", text: "No matches in folders." }));
  } else if (folders.length === 0) {
    $("folders").append(el("div", { class: "empty", text: "No folders yet. Create one, then drag tabs into it." }));
  }

  renderNewTabMenu();
  const loose = $("loose");
  loose.replaceChildren();
  if (query && tabs.length === 0) {
    loose.append(el("div", { class: "empty", text: "No matches in open tabs." }));
  } else if (tabs.length === 0) {
    loose.append(el("div", { class: "empty", text: "No other tabs in this workspace." }));
  }
  for (const tab of tabs) loose.append(renderLooseTab(tab));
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
  if (!result) return flash("That is not a Pinned Folders setup.");
  await commit(result.state);
  const missing = result.missing.length > 0 ? ` Missing containers: ${result.missing.join(", ")}.` : "";
  flash(`Imported ${allSites(result.state).length} site(s). Open tabs were left as normal tabs.${missing}`);
}

// ---------- wiring ----------

function wire() {
  $("add-folder").addEventListener("click", () => run(() => addFolder(currentWorkspace().id)));
  $("search").addEventListener("input", (event) => { setQuery(event.target.value); render(); });
  $("search").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && query && !event.isComposing) run(openFirstMatch);
    if (event.key === "Escape") { event.preventDefault(); setQuery(""); render(); }
  });
  $("new-tab").addEventListener("click", () => run(newWorkspaceTab));
  $("new-tab-in").addEventListener("click", () => {
    const menu = $("new-tab-menu");
    menu.hidden = !menu.hidden;
    $("new-tab-in").setAttribute("aria-expanded", String(!menu.hidden));
  });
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
  acceptDrops($("folders"), [DRAG_FOLDER], inside, (data) => dropInto({ parentId: currentWorkspace().id }, data));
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
    properties: ["title", "url", "favIconUrl", "status", "pinned", "discarded"],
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
  workspaceId = await browser.sessions.getWindowValue(windowId, SPACE_KEY);
  wire();
  await sync();
}

init().catch(console.error);
