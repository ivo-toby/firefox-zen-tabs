// Export and import of the setup as plain JSON. Containers travel by name,
// because their ids differ per Firefox profile.

import { isFolder, toWorkspaces } from "./tree.js";

export const isOpenable = (url) => /^https?:\/\//i.test(url || "");

export function resolveContainer(container, contexts) {
  if (!container) return null;
  return contexts.find((context) => context.cookieStoreId === container.id) ||
    contexts.find((context) => context.name === container.name) || null;
}

export function exportState(state, contexts) {
  const nameOf = (container) => container && (resolveContainer(container, contexts) || container).name;
  const site = ({ title, url, container }) =>
    (container === undefined ? { title, url } : { title, url, container: nameOf(container) });
  const folder = ({ name, collapsed, children }) =>
    ({ name, collapsed: Boolean(collapsed), children: children.map(node) });
  const node = (entry) => (isFolder(entry) ? folder(entry) : site(entry));
  const workspace = ({ name, container, children }) =>
    ({ name, container: nameOf(container), folders: children.map(folder) });
  return { essentials: state.essentials.map(site), workspaces: state.workspaces.map(workspace) };
}

const listOf = (value) => (Array.isArray(value) ? value : []);

// Returns null when the input is not a setup. Also reads exports
// of 0.2.0 (folders with "items") and 0.3.0 (folders without workspaces).
export function importState(parsed, contexts, newId) {
  if (!parsed || !(Array.isArray(parsed.workspaces) || Array.isArray(parsed.folders))) return null;
  const missing = new Set();

  const readContainer = (name) => {
    if (name === null) return { container: null };
    if (typeof name !== "string") return {};
    const context = resolveContainer({ id: null, name }, contexts);
    if (!context) missing.add(name);
    return { container: { id: context ? context.cookieStoreId : null, name } };
  };
  const isSite = (entry) => Boolean(entry) && typeof entry.url === "string" && isOpenable(entry.url);
  const isNamed = (entry) => Boolean(entry) && typeof entry.name === "string";
  const site = (entry) => ({
    id: newId(),
    title: String(entry.title || entry.url).slice(0, 300),
    url: entry.url,
    ...readContainer(entry.container),
  });
  const folder = (entry) => ({
    id: newId(),
    name: entry.name.slice(0, 200),
    collapsed: Boolean(entry.collapsed),
    children: listOf(entry.children || entry.items)
      .filter((child) => isSite(child) || isNamed(child))
      .map((child) => (isSite(child) ? site(child) : folder(child))),
  });

  const foldersOf = (value) => listOf(value).filter(isNamed).map(folder);
  const workspace = (entry) => ({
    id: newId(),
    name: entry.name.slice(0, 200),
    container: null,
    ...readContainer(entry.container),
    children: foldersOf(entry.folders),
  });

  const essentials = listOf(parsed.essentials).filter(isSite).map(site);
  const workspaces = listOf(parsed.workspaces).filter(isNamed).map(workspace);
  const state = workspaces.length > 0
    ? { essentials, workspaces }
    : toWorkspaces({ essentials, folders: foldersOf(parsed.folders) });
  return { state, missing: [...missing] };
}
