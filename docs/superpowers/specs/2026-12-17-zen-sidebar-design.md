# Zen-style sidebar: design

Status: approved on 2026-12-17.

## Intent

Pinned Folders copies the tab behavior of the Zen browser: a site is a bookmark and a tab at the same time. The sidebar replaces the native tab strip while it is open. Ivo uses it on a work laptop with a managed Firefox, with containers (separate logins per tab) to keep work accounts apart.

## Goals

- A grid of Essentials at the top of the sidebar.
- Folders inside folders, at any depth.
- Drag and drop for sites, folders and open tabs.
- Entries that remember their container and show its color.
- A `userChrome.css` in the repo that hides the native tab strip while the sidebar is open.

## Non-goals

- No install script, helper program or button that applies the CSS. The README explains the steps.
- No workspaces.
- No new dependencies and no build step.

## Approaches

**Storage.** One option adds Essentials and subfolders as exceptions to the flat list. The other option is a tree, with Essentials as a separate list. Ivo picked the tree, because all drag actions then share the same code.

**Tab strip.** One option always hides the strip. The other option hides it only while Pinned Folders is open. Ivo picked the second one. Its selector is more specific, so a Firefox update can break it sooner.

## Data

- State is `{ essentials: [site], folders: [folder] }`. A folder has `children`, a mixed list of sites and folders.
- The new state uses the key `pinnedFolders.v2`. The first start converts `pinnedFolders.v1` and leaves the old data in place as a backup.
- Import accepts old and new exports.

## Essentials

- Essentials are icons in a grid that wraps. The tooltip shows the name.
- A click opens the tab or jumps to it, the same as for a site in a folder.
- A right-click opens the edit form, because the icon has no room for buttons.

## Drag and drop

- Sites and folders move within and between all levels. Essentials accept sites and open tabs, but not folders.
- A drop on the middle of a folder puts the item inside. A drop on the top or bottom edge puts it above or below.
- A folder cannot move into itself or into one of its subfolders.
- A drag within "Open tabs" also changes the native tab order. Firefox keeps its own pinned tabs first.
- A site that you drop on "Open tabs" loses its entry and keeps its tab, as it does now.
- If you delete a folder with content, the sidebar asks for confirmation first. Open tabs stay open.

## Containers

- A new entry stores the container of its tab. A click on a closed entry opens it in that container.
- The same address can exist in two containers as two entries.
- Sites and open tabs show a line in the container color. The tooltip shows the container name. Closed entries show the line too.
- The edit form has a container list. An existing entry takes over the container of its linked tab, if that tab is open.
- A container change applies the next time the entry opens, because Firefox cannot move an open tab to another container.
- If the container no longer exists, the entry does not open and the sidebar shows a message. This prevents a login in the wrong account.
- Export stores the container name, because container ids differ per machine. Import matches on the name and reports names that it cannot find.

This needs two extra permissions: `cookies` and `contextualIdentities`. Firefox requires `cookies` to read or set the container of a tab. Without host permissions, the extension still cannot read any cookies. `docs/REVIEW.md` gets an explanation of both.

## userChrome.css

- The file goes in `userchrome/userChrome.css`. The selector matches the sidebar id of this extension, so other sidebars leave the native tabs visible.
- Window buttons stay usable, because on some systems they sit in the tab strip.
- The README covers the `about:config` preference, the profile folder, the restart and how to undo it.

## Testing

- Unit tests with the test runner in Node cover the tree moves, the v1 conversion and the import.
- A run in a real Firefox on Linux covers drag and drop, containers and the CSS. The laptop needs a manual check of the CSS.

## Release

The version becomes 0.3.0. Ivo signs it with `npm run sign` and installs the signed file, as the README describes.

## Left to the builder

Exact spacing, icon sizes, the look of the drop markers, and how the code is split into files.
