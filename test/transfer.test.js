import test from "node:test";
import assert from "node:assert/strict";
import { exportState, importState } from "../src/transfer.js";

const work = { cookieStoreId: "firefox-container-1", name: "Work" };
const workElsewhere = { cookieStoreId: "firefox-container-9", name: "Work" };
const counter = () => { let next = 0; return () => `n${next++}`; };

const state = {
  essentials: [{ id: "1", title: "Mail", url: "https://mail.example/", container: null }],
  workspaces: [{ id: "w", name: "Clients", container: { id: "firefox-container-1", name: "Work" }, children: [{
    id: "2", name: "Top", collapsed: true, children: [
      { id: "3", name: "Sub", collapsed: false, children: [
        { id: "4", title: "CRM", url: "https://crm.example/", container: { id: "firefox-container-1", name: "Old name" } },
      ] },
    ],
  }] }],
};
const topFolders = (setup) => setup.workspaces[0].children;

test("a setup moves to another profile and finds the container by its current name", () => {
  const json = JSON.parse(JSON.stringify(exportState(state, [work])));
  const { state: copy, missing } = importState(json, [workElsewhere], counter());
  assert.deepEqual(missing, []);
  assert.equal(copy.essentials[0].container, null);
  assert.equal(copy.workspaces[0].name, "Clients");
  assert.deepEqual(copy.workspaces[0].container, { id: "firefox-container-9", name: "Work" });
  assert.equal(topFolders(copy)[0].collapsed, true);
  assert.deepEqual(topFolders(copy)[0].children[0].children[0].container, { id: "firefox-container-9", name: "Work" });
});

test("a container that does not exist is reported and stays on the entry", () => {
  const { state: copy, missing } = importState(exportState(state, [work]), [], counter());
  assert.deepEqual(missing, ["Work"]);
  assert.deepEqual(topFolders(copy)[0].children[0].children[0].container, { id: null, name: "Work" });
});

test("a 0.2.0 export still imports, and unsafe addresses are dropped", () => {
  const old = { folders: [{ name: "A", collapsed: false, items: [
    { title: "ok", url: "https://ok.example/" }, { title: "bad", url: "javascript:alert(1)" }, null,
  ] }] };
  const { state: copy } = importState(old, [], counter());
  assert.deepEqual(topFolders(copy)[0].children.map((site) => site.title), ["ok"]);
  assert.equal("container" in topFolders(copy)[0].children[0], false);
});

test("a 0.3.0 export, without workspaces, imports into one workspace", () => {
  const { state: copy } = importState({ essentials: [], folders: [{ name: "A", children: [] }] }, [], counter());
  assert.equal(copy.workspaces.length, 1);
  assert.equal(topFolders(copy)[0].name, "A");
});

test("input that is not a setup gives null", () => {
  assert.equal(importState([], [], counter()), null);
  assert.equal(importState(null, [], counter()), null);
});
