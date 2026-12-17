# Pinned Folders

A Firefox sidebar with Essentials, workspaces and folders of pinned sites, in the style of the Zen browser. Click a site to open it or jump to its tab. Close the tab and the site stays in its folder. Below the folders you see the other tabs of the workspace.

Version 0.4.0 converts the folders of older versions at the first start and puts them in the workspace "Main".

## Use

- **Essentials:** the icons at the top. Drag a site or a tab there. Right-click an icon to edit it, close its tab or remove it.
- **Workspaces:** the row of names below the Essentials. Each workspace has its own folders and open tabs. Use + for a new one, and right-click a name to edit it or to give it a container. Drop a folder or an open tab on a name to move it there.
- **New folder:** button above the folders, or ⊞ on a folder for a folder inside it.
- **Add a site:** drag a tab from "Open tabs" onto a folder, or use + on the folder for the current tab.
- **Site actions on hover:** back to home address, close tab but keep the site, edit.
- **Reorder:** drag sites and folders to any place. Drop on the middle of a folder to put something inside, or on its edge to put it above or below. A site needs a folder or the Essentials, so at the top level it always goes inside.
- **Remove:** drag a site onto "Open tabs" to remove it and keep its tab.
- **Open tabs:** drag them to change the tab order in Firefox.
- **Search:** type in the field at the top to search all workspaces. Enter opens the first match and Escape clears the field.
- **Unload:** ☾ on a site or a folder frees the memory of its tabs. The tabs stay open and load again when you click them. Firefox keeps a page loaded if it has unsaved changes.
- **New tab:** opens in the container of the workspace. Use the arrow next to it for another container. Ctrl+T always opens a tab without a container, because Firefox handles that key itself.
- **Containers:** an entry remembers the container of its tab and opens in it again. The colored line shows the container. You can choose another container in the edit form.
- **Export / import:** the gear in the bottom-right corner. Copies the setup as JSON, for moving it between machines. Containers travel by name, so create containers with the same names on the other machine.
- **Toggle the sidebar:** Alt+Shift+H.

## Hide the native tabs

This step is optional. With `userchrome/userChrome.css`, Firefox hides its own tabs while the Pinned Folders sidebar is open. This works for horizontal and vertical tabs. With vertical tabs, the bar with the sidebar icons disappears too. Everything comes back when you close the sidebar with Alt+Shift+H.

1. Open `about:config` and set `toolkit.legacyUserProfileCustomizations.stylesheets` to `true`.
2. Open `about:support`. Next to "Profile Folder" or "Profile Directory", click the button that opens the folder.
3. Create a folder with the name `chrome` in the profile folder.
4. Copy `userchrome/userChrome.css` into the `chrome` folder. The result is `chrome/userChrome.css`. If you already have a `userChrome.css`, add the rules to that file.
5. Restart Firefox.

To undo this, delete the file and restart Firefox.

Mozilla does not support `userChrome.css` officially. A Firefox update can change the names that the file depends on. If that happens, the native tabs come back or the window buttons disappear. Delete the file to get the normal window back.

## Develop

    npm install
    npm start        # runs Firefox with the extension loaded
    npm test         # tests for the folder tree and export / import
    npm run lint     # Mozilla's add-on linter

Without Node: open `about:debugging#/runtime/this-firefox`, click "Load Temporary Add-on" and pick `src/manifest.json`. A temporary add-on is removed when Firefox quits. Your folders stay in storage.

## Sign and install

Firefox release builds only keep signed extensions. Mozilla signs unlisted add-ons without publishing them.

1. Create API credentials at addons.mozilla.org: Developer Hub > Manage API Keys.
2. Put them in your shell, not in the repo:

        export WEB_EXT_API_KEY=<JWT issuer>
        export WEB_EXT_API_SECRET=<JWT secret>

3. Run `npm run sign`. The signed `.xpi` lands in `web-ext-artifacts/`.
4. In Firefox: `about:addons` > gear > "Install Add-on From File".

For a new version, raise `version` in `src/manifest.json` and sign again. Mozilla refuses to sign the same version twice.

## Permissions and review

`tabs`, `storage`, `sessions`, `cookies` and `contextualIdentities`. The last two are for containers. No content scripts, no host permissions, no network calls. See [docs/REVIEW.md](docs/REVIEW.md) for the full notes.

On a managed machine, get your employer's approval before installing.

## License

MIT
