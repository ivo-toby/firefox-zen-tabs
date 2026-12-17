# Security review notes

Written for someone reviewing this extension before it is allowed on a managed machine. The whole extension is seven files in `src/`. The code is in `sidebar.js`, `tree.js` and `transfer.js`, together under 1,200 lines, with no dependencies and no build step. What you read is what runs.

## What it does

It adds a sidebar panel to Firefox. The panel shows a row of favorite sites, and workspaces with folders of sites. Clicking a site focuses its tab or opens one. Closing the tab leaves the site in the folder. Below the folders it lists the other tabs of the workspace.

## Permissions

| Permission | Why it is needed |
|---|---|
| `tabs` | Read the title, address and icon of open tabs to list them, and open, focus, move, unload or close a tab on a user action. |
| `storage` | Save the folders and their sites in `storage.local`, on this device. |
| `sessions` | Store two values on a tab (the id of its folder entry and the id of its workspace) and one on a window (the id of the workspace it shows), so the links survive a browser restart. |
| `cookies` | Read which container a tab uses, and open a tab in a container. Firefox requires this permission for both. |
| `contextualIdentities` | Read the names and colors of the containers. The code does not create, change or remove containers. |

The `cookies` permission gives access to cookies only for sites that the extension has a host permission for. It has none, and the code never calls `browser.cookies`.

It requests no host permissions and declares no content scripts, so it cannot read or change the content of any web page. It has no background script.

## Data

- **Stored:** workspace and folder names, the container of each workspace, and per site a title, an address, the address of its icon, and the id and name of its container. All in `storage.local` in the Firefox profile. `storage.sync` is not used.
- **Sent anywhere:** nothing. The code contains no `fetch`, `XMLHttpRequest`, `WebSocket` or `sendBeacon` call.
- **Icons:** the panel shows a tab's icon using the address Firefox reports for that tab. For a site whose tab is closed, Firefox may load that icon image again when the panel is drawn. That is the only request the panel can cause, and it goes to the icon address of a site the user added.
- **Export and import:** export writes the folder setup as JSON to the clipboard when the user clicks the button. Import reads JSON the user pasted into a text box. Imported entries are limited to `http` and `https` addresses.

## Code safety

- The panel builds its interface with `textContent` and `setAttribute`. It never assigns HTML strings (`innerHTML` and similar are not used), so a page title cannot inject markup.
- No `eval`, no `new Function`, no remote code. The default extension content security policy applies unchanged.
- Only `http` and `https` addresses can be added or opened.

## How to verify

    grep -nE "fetch\(|XMLHttpRequest|WebSocket|sendBeacon|innerHTML|eval\(|new Function|browser\.cookies" src/*.js

This returns nothing. `npm run lint` runs Mozilla's own add-on linter over the source.

## Optional stylesheet

`userchrome/userChrome.css` is not part of the extension. A user can copy it into the Firefox profile by hand to hide the native tab strip. It contains only CSS and loads nothing.

## Distribution

The extension is signed by Mozilla as an unlisted add-on. It is not published in the public add-on store and does not update itself: a new version is installed only when the user installs a newly signed file.
