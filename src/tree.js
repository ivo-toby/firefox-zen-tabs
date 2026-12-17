// The state tree: Essentials (a list of sites) and folders that hold sites and
// other folders. Every function returns a new state and leaves its input alone.

export const ESSENTIALS = "essentials";
export const ROOT = "root";

export const emptyState = () => ({ essentials: [], folders: [] });
export const isFolder = (node) => Array.isArray(node.children);
export const sitesIn = (nodes) =>
  nodes.flatMap((node) => (isFolder(node) ? sitesIn(node.children) : [node]));
export const allSites = (state) => [...state.essentials, ...sitesIn(state.folders)];

// The top level holds folders only, Essentials hold sites only.
export function accepts(parentId, node) {
  if (parentId === ESSENTIALS) return !isFolder(node);
  if (parentId === ROOT) return isFolder(node);
  return true;
}

function findIn(nodes, id, parentId) {
  for (const node of nodes) {
    if (node.id === id) return { node, parentId };
    const deeper = isFolder(node) && findIn(node.children, id, node.id);
    if (deeper) return deeper;
  }
  return null;
}

export const find = (state, id) =>
  findIn(state.essentials, id, ESSENTIALS) || findIn(state.folders, id, ROOT);

// Runs change(list, parentId) on every list in the tree, deepest lists first.
function mapLists(state, change) {
  const walk = (nodes, parentId) => change(
    nodes.map((node) => (isFolder(node) ? { ...node, children: walk(node.children, node.id) } : node)),
    parentId);
  return { essentials: walk(state.essentials, ESSENTIALS), folders: walk(state.folders, ROOT) };
}

export const remove = (state, id) =>
  mapLists(state, (nodes) => nodes.filter((node) => node.id !== id));

export const update = (state, id, patch) =>
  mapLists(state, (nodes) => nodes.map((node) => (node.id === id ? { ...node, ...patch } : node)));

function place(nodes, node, { beforeId, afterId }) {
  const index = nodes.findIndex((entry) => entry.id === (beforeId || afterId));
  if (index === -1) return [...nodes, node];
  return nodes.toSpliced(beforeId ? index : index + 1, 0, node);
}

export function insert(state, node, target) {
  const { parentId } = target;
  const exists = parentId === ESSENTIALS || parentId === ROOT || find(state, parentId);
  if (!exists || !accepts(parentId, node)) return state;
  const next = mapLists(state, (nodes, id) => (id === parentId ? place(nodes, node, target) : nodes));
  return update(next, parentId, { collapsed: false });
}

export function move(state, id, target) {
  const found = find(state, id);
  if (!found || id === target.beforeId || id === target.afterId) return state;
  const { node } = found;
  const intoItself = isFolder(node) &&
    (target.parentId === id || findIn(node.children, target.parentId, id));
  if (intoItself || !accepts(target.parentId, node)) return state;
  const without = remove(state, id);
  const next = insert(without, node, target);
  return next === without ? state : next; // an unknown target must not lose the node
}

export const convertV1 = (old) => ({
  essentials: [],
  folders: old.folders.map(({ items, ...folder }) => ({ ...folder, children: items })),
});
