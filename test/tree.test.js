import test from "node:test";
import assert from "node:assert/strict";
import { ESSENTIALS, convertV1, find, insert, move, remove, search, sitesIn, update, workspaceOf } from "../src/tree.js";

const site = (id) => ({ id, title: id, url: `https://${id}.example/` });
const folder = (id, ...children) => ({ id, name: id, collapsed: false, children });
const freeze = (value) => {
  Object.values(value).forEach((entry) => entry && typeof entry === "object" && freeze(entry));
  return Object.freeze(value);
};
// Frozen input: any change in place throws.
const sample = () => freeze({
  essentials: [site("mail")],
  workspaces: [
    { id: "main", name: "main", container: null, children: [
      folder("work", site("a"), folder("sub", site("b")), site("c")), folder("home"),
    ] },
    { id: "other", name: "other", container: null, children: [] },
  ],
});
const ids = (nodes) => nodes.map((node) => node.id);
const childIds = (state, id) => ids(find(state, id).node.children);

test("a site moves between levels, and above or below another entry", () => {
  assert.deepEqual(childIds(move(sample(), "b", { parentId: "work", beforeId: "a" }), "work"), ["b", "a", "sub", "c"]);
  assert.deepEqual(childIds(move(sample(), "a", { parentId: "work", afterId: "c" }), "work"), ["sub", "c", "a"]);
  assert.deepEqual(ids(move(sample(), "b", { parentId: ESSENTIALS, beforeId: "mail" }).essentials), ["b", "mail"]);
});

test("a folder moves to another workspace", () => {
  const next = move(sample(), "work", { parentId: "other" });
  assert.deepEqual(childIds(next, "main"), ["home"]);
  assert.equal(workspaceOf(next, "b").id, "other");
  assert.equal(workspaceOf(next, "mail"), null);
});

test("a folder moves with its content, to the top level and back", () => {
  const top = move(sample(), "sub", { parentId: "main", beforeId: "work" });
  assert.deepEqual(childIds(top, "main"), ["sub", "work", "home"]);
  assert.deepEqual(childIds(top, "sub"), ["b"]);
  assert.deepEqual(childIds(move(top, "work", { parentId: "home" }), "home"), ["work"]);
});

test("impossible moves leave the state as it is", () => {
  const state = sample();
  assert.equal(move(state, "work", { parentId: "sub" }), state);
  assert.equal(move(state, "work", { parentId: "work" }), state);
  assert.equal(move(state, "work", { parentId: ESSENTIALS }), state);
  assert.equal(move(state, "a", { parentId: "main" }), state);
  assert.equal(move(state, "a", { parentId: "gone" }), state);
  assert.equal(move(state, "a", { parentId: "work", beforeId: "a" }), state);
});

test("a drop into a collapsed folder opens it", () => {
  const state = {
    essentials: [],
    workspaces: [{ id: "w", name: "w", children: [{ ...folder("shut"), collapsed: true }] }],
  };
  assert.equal(find(insert(state, site("x"), { parentId: "shut" }), "shut").node.collapsed, false);
});

test("removing a folder removes everything in it", () => {
  assert.deepEqual(ids(sitesIn(remove(sample(), "sub").workspaces)), ["a", "c"]);
});

test("a search keeps matching sites in their opened folders", () => {
  const state = update(sample(), "work", { collapsed: true });
  const found = search(state, "B example");
  assert.deepEqual(found.essentials, []);
  assert.deepEqual(childIds(found, "main"), ["work"]);
  assert.equal(find(found, "work").node.collapsed, false);
  assert.deepEqual(childIds(found, "work"), ["sub"]);
  assert.deepEqual(childIds(found, "sub"), ["b"]);
});

test("a search on a folder name shows all its content", () => {
  assert.deepEqual(childIds(search(sample(), "WORK"), "work"), ["a", "sub", "c"]);
});

test("the v1 conversion keeps ids, order and collapsed folders", () => {
  const old = { folders: [{ id: "f", name: "Work", collapsed: true, items: [site("a"), site("b")] }] };
  assert.deepEqual(convertV1(old), {
    essentials: [],
    workspaces: [{ id: "default", name: "Main", container: null, children: [
      { id: "f", name: "Work", collapsed: true, children: [site("a"), site("b")] },
    ] }],
  });
});
