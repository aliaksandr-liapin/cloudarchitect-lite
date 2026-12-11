# Versions, import and export

## Where your work is saved

Projects are saved in your browser, on this computer, after every change. Nothing is uploaded.
Export JSON to back a project up or move it to another computer.

## Versions

When a generation, a restore or an import replaces the diagram, the diagram it replaces is kept.
**Versions (n)** in the toolbar lists them, newest first. **Restore** brings one back (and keeps
the current diagram as a version too). A version holds the whole project as it was, including its
checks and second-opinion advice, so restoring one brings the advice back. A label shows the day and time,
the design options used and, when there is advice, how much of it you had worked through, for
example "10 Dec 14:32 · 4 advice (2 done)". The newest 10 are kept.

Generate, Restore and Import JSON ask first when the diagram has something worth keeping: advice
from a second opinion, changes you made by hand to a generated diagram, or a diagram you drew
yourself. The example diagram you see on first start counts as untouched and is replaced without asking. The warning says why it appears and names what is kept, for example: "This diagram has a
second opinion. The current diagram, its 4 checks and 3 pieces of advice will be saved in
Versions." Choose **Replace** to go on or **Cancel** to stop, and nothing changes. An untouched generated diagram or
an empty canvas is replaced without asking.

![The warning before Generate replaces a diagram](images/replace-warning.png)

![The Versions window](images/versions-window.png)

## Export

**Export** in the toolbar offers:

- **PNG image** and **SVG image** of the diagram, for documents and slides;
- **JSON project**: the whole project (diagram, requirements, settings, second-opinion advice),
  which you can import later;
- **Include version history** (a checkbox in the menu, on by default and remembered): adds your
  Versions to the JSON file, so a backup or a move to another computer brings the history too;
- **Mermaid (.mmd)**: the diagram as a text flowchart, with a box for each container. Paste the
  file's text into a README or an issue between ` ```mermaid ` and ` ``` ` lines and GitHub
  draws it:

  ````markdown
  ```mermaid
  flowchart LR
    n_web["Web app<br/>Amazon CloudFront"] -->|HTTPS| n_api["API<br/>Amazon API Gateway"]
  ```
  ````

Versions are past designs with their advice and notes. Uncheck **Include version history** before
you share a file with someone else.

![The Export menu](images/export-menu.png)

## Import

**Import JSON** (the arrow-into-a-tray button in the toolbar) opens a project exported earlier, from this or another computer. Projects from
older versions are upgraded automatically. Import replaces the diagram on screen (with the same warning when the
diagram has something worth keeping); the diagram it replaces is kept in Versions first, so you can
restore it. When the file contains a version history, Import adds those versions to the ones you have
(a version you already have is not added twice). Only the newest 10 versions overall are kept, so older versions of your own may drop off.
