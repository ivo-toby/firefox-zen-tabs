# Zen-style Sidebar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Essentials, nested folders, full drag and drop, container support and an optional `userChrome.css` to Pinned Folders.

**Architecture:** Pure functions in `src/tree.js` own the state shape and every move. `src/transfer.js` owns export and import. `src/sidebar.js` keeps the Firefox calls and the rendering, and loads the other two as ES modules.

**Tech Stack:** Plain JavaScript, WebExtension manifest v2, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-17-zen-sidebar-design.md`

## Global Constraints

- Firefox 140 or newer. No new dependencies and no build step.
- New permissions: `cookies` and `contextualIdentities` only. No host permissions.
- State functions return a new state and never change their input.
- Entry ids stay the same in the v1 conversion, so links to open tabs survive.

## Review Focus

- Folder dropped into its own subfolder: nothing changes.
- Container deleted after the entry was made: message, no tab opens.
- Entry set to "No container" while its tab is open in a container: the choice stays.
- Background tab event during an edit: the form keeps its text.
- Double-click on a closed entry: one tab opens.

### Task 1: State tree

**Files:** Create `src/tree.js`, `test/tree.test.js`. Modify `package.json` (`"type": "module"`, `"test": "node --test"`).

**Interfaces (produces):**
- Site: `{ id, title, url, icon?, container? }`. `container` is `{ id, name }`, `null` for no container, or absent when unknown.
- Folder: `{ id, name, collapsed, children }`. State: `{ essentials, folders }`.
- `ESSENTIALS`, `ROOT`: parent ids for the two top lists.
- `isFolder(node)`, `emptyState()`, `sitesIn(nodes)`, `allSites(state)`
- `find(state, id) -> { node, parentId } | null`
- `insert(state, node, { parentId, beforeId?, afterId? })`, `remove(state, id)`, `update(state, id, patch)`, `move(state, id, target)`
- `accepts(parentId, node) -> boolean`, `convertV1(old) -> state`

- [ ] Write tests: move between levels, reorder before and after, folder into own subfolder returns the same state, folder into Essentials is refused, site into root is refused, input stays unchanged, v1 conversion keeps ids.
- [ ] Run `npm test`, expect a failure on the missing module. Implement. Run again, expect a pass.

### Task 2: Export and import

**Files:** Create `src/transfer.js`, `test/transfer.test.js`.

**Interfaces (produces):**
- `resolveContainer(container, contexts) -> context | null`, by id first, then by name
- `exportState(state, contexts) -> object`
- `importState(parsed, contexts, newId) -> { state, missing: string[] } | null`

- [ ] Write tests: round trip with nesting and containers, old export format, non-http addresses dropped, unknown container listed in `missing`.
- [ ] Run, implement, run again.

### Task 3: Sidebar

**Files:** Modify `src/sidebar.js`, `src/sidebar.html`, `src/sidebar.css`, `src/manifest.json` (version 0.3.0, permissions).

- [ ] Load v2 state, convert v1 when v2 is absent, keep v1.
- [ ] Open entries in their container, refuse a missing one, take over the container of a linked tab when unknown.
- [ ] Render Essentials, nested folders, container lines and the container list in the edit form.
- [ ] Add drop positions: above, below, inside. Reorder open tabs with `tabs.move`.
- [ ] Ask for confirmation in the form before a filled folder is deleted.
- [ ] Run the sidebar in a real Firefox and cover each Review Focus line. Run `npm run lint`.

### Task 4: userChrome.css and docs

**Files:** Create `userchrome/userChrome.css`. Modify `README.md`, `docs/REVIEW.md`.

- [ ] Check in a real Firefox: native tabs hidden with Pinned Folders open, visible when it is closed or when another sidebar is open, window buttons present.
- [ ] Document the steps, the undo and the two new permissions.
