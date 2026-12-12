# The editor

![The editor: toolbar, canvas and side panel](images/editor-design.png)

## Toolbar

![The toolbar](images/toolbar.png)

- **Project name** on the left.
- **Add · Checks (n) · Second opinion (n) · Versions (n) · AI model** open and close the
  [tool windows](#tool-windows). The counts stay current while the windows are closed; Second
  opinion counts the open advice.
- **Get a second opinion** asks the AI for advice on this app: see
  [Second opinion](07-second-opinion.md).
- The **moon button** switches between light and dark mode.
- The **Auto layout** button (three linked boxes) arranges the whole diagram again.
- **↶ ↷** undo and redo (⌘Z / Ctrl+Z, ⇧⌘Z / Ctrl+Shift+Z).
- **Export** (PNG, SVG or JSON) and **Import JSON** (the arrow into a tray): see
  [Versions, import and export](06-versions-import-export.md).
- **?** opens this manual.
- The **panel button** at the far right hides and shows the side panel.

## Canvas

Drag the background to pan, and scroll or pinch to zoom. The controls in the bottom-left corner
zoom, fit the diagram to the window, and lock it against changes. The mini-map in the
bottom-right corner shows where you are.

Components show the official AWS icon. A component with check results has a round, coloured marker
on its top-right corner: see [Checks](05-checks.md). A component with open second-opinion advice
has a purple speech-bubble marker with the count on its top-left corner: see
[Second opinion](07-second-opinion.md).

## Side panel

The right-hand column holds the diagram's properties:

- **Generate from a description**: see [Generate](02-generate.md).
- **Details** of the selected component or connector: see [Edit by hand](04-edit-by-hand.md).

Drag its left edge to resize it; the width you choose is remembered. To see only the diagram, hide
the panel with the button at the right end of the toolbar. It is shown again the next time you open
the app.

![The canvas with the side panel hidden](images/editor-canvas-only.png)

## Tool windows

**Add**, **Checks**, **Second opinion**, **Versions** and **AI model** are windows over the left
edge of the canvas.
They are closed until you need them. Open one from the toolbar, use it, and close it with its
**×** or the same toolbar button. Several can be open at once; they stack in a fixed order. The
windows you leave open are remembered.

To make a window wider or narrower, drag its right edge (from 280 px up to 720 px or 60% of the
browser window, whichever is smaller). With the keyboard, Tab to the edge and use the Left and Right
arrow keys. Each window remembers its own width; double-click the edge to go back to the default.

![The Checks window open over the canvas](images/checks-window.png)

## Dark mode

![The editor in dark mode](images/editor-dark.png)
