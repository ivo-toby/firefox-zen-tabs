import test from "node:test";
import assert from "node:assert/strict";
import { ESSENTIALS, ROOT, convertV1, find, insert, move, remove, sitesIn } from "../src/tree.js";

const site = (id) => ({ id, title: id, url: `https://${id}.example/` });
const folder = (id, ...children) => ({ id, name: id, collapsed: false, children });
const freeze = (value) => {
  Object.values(value).forEach((entry) => entry && typeof entry === "object" && freeze(entry));
  return Object.freeze(value);
};
// Frozen input: any change in place throws.
const sample = () => freeze({
  essentials: [site("mail")],
  folders: [folder("work", site("a"), folder("sub", site("b")), site("c")), folder("home")],
});
const ids = (nodes) => nodes.map((node) => node.id);
const childIds = (state, id) => ids(find(state, id).node.children);

test("a site moves between levels, and above or below another entry", () => {
  assert.deepEqual(childIds(move(sample(), "b", { parentId: "work", beforeId: "a" }), "work"), ["b", "a", "sub", "c"]);
  assert.deepEqual(childIds(move(sample(), "a", { parentId: "work", afterId: "c" }), "work"), ["sub", "c", "a"]);
  assert.deepEqual(ids(move(sample(), "b", { parentId: ESSENTIALS, beforeId: "mail" }).essentials), ["b", "mail"]);
});

test("a folder moves with its content, to the top level and back", () => {
  const top = move(sample(), "sub", { parentId: ROOT, beforeId: "work" });
  assert.deepEqual(ids(top.folders), ["sub", "work", "home"]);
  assert.deepEqual(childIds(top, "sub"), ["b"]);
  assert.deepEqual(childIds(move(top, "work", { parentId: "home" }), "home"), ["work"]);
});

test("impossible moves leave the state as it is", () => {
  const state = sample();
  assert.equal(move(state, "work", { parentId: "sub" }), state);
  assert.equal(move(state, "work", { parentId: "work" }), state);
  assert.equal(move(state, "work", { parentId: ESSENTIALS }), state);
  assert.equal(move(state, "a", { parentId: ROOT }), state);
  assert.equal(move(state, "a", { parentId: "gone" }), state);
  assert.equal(move(state, "a", { parentId: "work", beforeId: "a" }), state);
});

test("a drop into a collapsed folder opens it", () => {
  const state = { essentials: [], folders: [{ ...folder("shut"), collapsed: true }] };
  assert.equal(find(insert(state, site("x"), { parentId: "shut" }), "shut").node.collapsed, false);
});

test("removing a folder removes everything in it", () => {
  assert.deepEqual(ids(sitesIn(remove(sample(), "sub").folders)), ["a", "c"]);
});

test("the v1 conversion keeps ids, order and collapsed folders", () => {
  const old = { folders: [{ id: "f", name: "Work", collapsed: true, items: [site("a"), site("b")] }] };
  assert.deepEqual(convertV1(old), {
    essentials: [],
    folders: [{ id: "f", name: "Work", collapsed: true, children: [site("a"), site("b")] }],
  });
});
