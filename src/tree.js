// The state tree: Essentials (a list of sites) and workspaces. A workspace holds
// folders, and a folder holds sites and other folders. Every function returns a new state and leaves its input alone.

export const ESSENTIALS = "essentials";
export const ROOT = "root";

const FIRST_WORKSPACE = "default"; // a fixed id, so two windows convert old data the same way

export const toWorkspaces = ({ essentials, folders }) => ({
  essentials,
  workspaces: [{ id: FIRST_WORKSPACE, name: "Main", container: null, children: folders }],
});
export const emptyState = () => toWorkspaces({ essentials: [], folders: [] });
export const isFolder = (node) => Array.isArray(node.children);
export const sitesIn = (nodes) =>
  nodes.flatMap((node) => (isFolder(node) ? sitesIn(node.children) : [node]));
export const allSites = (state) => [...state.essentials, ...sitesIn(state.workspaces)];

const isWorkspace = (state, id) => state.workspaces.some((workspace) => workspace.id === id);

// Essentials hold sites only, a workspace holds folders only.
function accepts(state, parentId, node) {
  if (parentId === ESSENTIALS) return !isFolder(node);
  if (isWorkspace(state, parentId)) return isFolder(node) && !isWorkspace(state, node.id);
  const parent = find(state, parentId);
  return Boolean(parent) && isFolder(parent.node) && !isWorkspace(state, node.id);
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
  findIn(state.essentials, id, ESSENTIALS) || findIn(state.workspaces, id, ROOT);

// The workspace that holds a site or folder, or null for an Essential.
export const workspaceOf = (state, id) =>
  state.workspaces.find((workspace) => findIn(workspace.children, id, workspace.id)) || null;

// Runs change(list, parentId) on every list in the tree, deepest lists first.
function mapLists(state, change) {
  const walk = (nodes, parentId) => change(
    nodes.map((node) => (isFolder(node) ? { ...node, children: walk(node.children, node.id) } : node)),
    parentId);
  return { essentials: walk(state.essentials, ESSENTIALS), workspaces: walk(state.workspaces, ROOT) };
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
  if (!accepts(state, parentId, node)) return state;
  const next = mapLists(state, (nodes, id) => (id === parentId ? place(nodes, node, target) : nodes));
  const isPlainFolder = parentId !== ESSENTIALS && !isWorkspace(state, parentId);
  return isPlainFolder ? update(next, parentId, { collapsed: false }) : next;
}

export function move(state, id, target) {
  const found = find(state, id);
  if (!found || id === target.beforeId || id === target.afterId) return state;
  const { node } = found;
  const intoItself = isFolder(node) &&
    (target.parentId === id || findIn(node.children, target.parentId, id));
  if (intoItself || !accepts(state, target.parentId, node)) return state;
  const without = remove(state, id);
  const next = insert(without, node, target);
  return next === without ? state : next; // an unknown target must not lose the node
}

export function matches(query, ...texts) {
  const text = texts.join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

// The part of the tree that matches a search, with every folder open. A folder
// with a matching name keeps all its content.
export function search(state, query) {
  const open = (node) =>
    (isFolder(node) ? { ...node, collapsed: false, children: node.children.map(open) } : node);
  const filter = (nodes) => nodes.flatMap((node) => {
    if (!isFolder(node)) return matches(query, node.title, node.url) ? [node] : [];
    if (matches(query, node.name)) return [open(node)];
    const children = filter(node.children);
    return children.length > 0 ? [{ ...node, collapsed: false, children }] : [];
  });
  return {
    essentials: filter(state.essentials),
    workspaces: state.workspaces.map((workspace) => ({ ...workspace, children: filter(workspace.children) })),
  };
}

// Version 1 had one level of folders and no Essentials. Version 2 had no workspaces.
export const convertV1 = (old) => toWorkspaces({
  essentials: [],
  folders: old.folders.map(({ items, ...folder }) => ({ ...folder, children: items })),
});
