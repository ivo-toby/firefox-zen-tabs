// Export and import of the setup as plain JSON. Containers travel by name,
// because their ids differ per Firefox profile.

import { isFolder } from "./tree.js";

export const isOpenable = (url) => /^https?:\/\//i.test(url || "");

export function resolveContainer(container, contexts) {
  if (!container) return null;
  return contexts.find((context) => context.cookieStoreId === container.id) ||
    contexts.find((context) => context.name === container.name) || null;
}

export function exportState(state, contexts) {
  const site = ({ title, url, container }) => {
    if (container === undefined) return { title, url };
    const context = resolveContainer(container, contexts);
    return { title, url, container: container && (context || container).name };
  };
  const folder = ({ name, collapsed, children }) =>
    ({ name, collapsed: Boolean(collapsed), children: children.map(node) });
  const node = (entry) => (isFolder(entry) ? folder(entry) : site(entry));
  return { essentials: state.essentials.map(site), folders: state.folders.map(folder) };
}

const listOf = (value) => (Array.isArray(value) ? value : []);

// Returns null when the input is not a setup. Reads the format of 0.2.0 too,
// where a folder has "items" instead of "children".
export function importState(parsed, contexts, newId) {
  if (!parsed || !Array.isArray(parsed.folders)) return null;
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

  const state = {
    essentials: listOf(parsed.essentials).filter(isSite).map(site),
    folders: parsed.folders.filter(isNamed).map(folder),
  };
  return { state, missing: [...missing] };
}
