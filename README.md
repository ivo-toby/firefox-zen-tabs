# Hybrid Sidebar

A Firefox sidebar with folders of sites that double as tabs. Click a site to open it or jump to its tab. Close the tab and the site stays in its folder. Below the folders you see the other tabs in the window.

## Use

- **New folder:** button at the top.
- **Add a site:** drag a tab from "Open tabs" onto a folder, or use + on the folder for the current tab.
- **Site actions on hover:** back to home address, close tab but keep the site, edit.
- **Reorder:** drag sites within or between folders. Drag a site onto "Open tabs" to remove it and keep its tab.
- **Export / import:** the gear in the bottom-right corner. Copies the setup as JSON, for moving it between machines.
- **Toggle the sidebar:** Alt+Shift+H.

## Develop

    npm install
    npm start        # runs Firefox with the extension loaded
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

`tabs`, `storage` and `sessions`. No content scripts, no host permissions, no network calls. See [docs/REVIEW.md](docs/REVIEW.md) for the full notes.

On a managed machine, get your employer's approval before installing.

## License

MIT
