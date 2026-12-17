# Workspaces, search, unload and container tabs: design

Status: Ivo approved the scope on 2026-12-17. Version 0.4.0. No new permissions.

## Intent

With the native tabs hidden, the sidebar is the only place to manage tabs. These additions fill the gaps that this leaves.

## Workspaces

- A workspace has a name, an optional container, its own folders and its own open tabs. Essentials appear in every workspace.
- The sidebar shows one workspace per window. A click on another workspace also goes to the last used tab there.
- A new tab joins the workspace that the window shows. If you go to a tab of another workspace, the sidebar follows.
- If you close a tab, the sidebar stays in its workspace, even if Firefox picks a tab of another one.
- Folders and open tabs move to another workspace if you drop them on its name.
- A right-click on a workspace opens the edit form. The last workspace has no delete button.
- The key `pinnedFolders.v3` holds the new state. The first start puts the existing folders in the workspace "Main" and leaves the old data in place.

## New tab in a container

- "New tab" opens a tab in the container of the workspace, or without a container if it has none. The arrow next to it shows the containers with their colors.
- Without containers, the arrow is hidden.

## Search

- A field at the top filters Essentials, and the folders and open tabs of all workspaces, while you type. Every word must occur in the name or the address.
- A folder with a matching name shows all its content. Folders show their matches even if they are collapsed.
- Enter opens the first match. Escape clears the field.

## Unload

- A site or a folder can unload its tabs. The tab stays in Firefox but uses no memory until you open it again.
- Firefox cannot unload the active tab, so the sidebar first switches to another loaded tab of the same workspace, or to a new tab if there is none.
- Firefox refuses to unload a page that asks for confirmation before it closes. The sidebar reports how many tabs stayed loaded.
- An unloaded tab has an open circle instead of a dot.

## Approaches

Search can show a separate result list or filter the existing view. The filter is the choice, because results keep their place, their actions and their drag and drop.

The native tab strip can hide the tabs of other workspaces with the `tabHide` permission, or show all tabs. It shows all tabs, because that needs no extra permission and no tab can get lost. The strip is only visible if the sidebar is closed.

## Limits

- Ctrl+T opens a tab without a container, also in a workspace that has one. Only the buttons in the sidebar can choose a container.
- Ctrl+Tab goes through the tabs of all workspaces.

## Not in this version

Sync between machines is out of scope.
