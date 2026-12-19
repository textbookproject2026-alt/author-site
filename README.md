# author-site

**author.confused4now.org**: where an author does everything after their book is set
up, in any browser on any computer. It replaced the desktop Authoring Assistant
(28 Sep 2026).

A static site: plain ES modules, no framework and no build step. The one thing it
could have used a framework for is drawing a dozen small screens from JSON, and a
40-line element builder (`site/lib/dom.js`) does that without a dependency to keep
up to date or a build to trust.

```
site/                    what Cloudflare Pages serves (the output directory)
  index.html             the shell; <meta name="tb-api"> is the function's /api/ URL
  theme-init.js          applies the stored light/dark choice before first paint
  styles.css             the platform's palette and type, as --portal-* tokens
  app.js                 routes (#/…) and the header; the screens load on first use (lib/screens.js)
  dist/                  what index.html loads: app.js and its imports bundled by esbuild
                         (npm run bundle; CI fails if it is out of date)
  lib/leave.js           "Leave anyway?" for a screen with unsaved work, before the router
  lib/api.js             the author endpoints; the identity token on every call
  lib/auth.js            GitHub sign-in (popup), kept in sessionStorage only
  lib/books.js           the author's books, and the book header and tabs
  lib/screens-*.js       Chapters, the editor, Bring in a document, Drafts, People, History
  lib/drafts.js          drafts vs live as one line per chapter, and Discard for each
  lib/preview.js         a chapter as readers see it (copied from the in-site editor)
  lib/diff.js            differences (copied from the in-site editor)
  lib/public.js          reads that need no sign-in: registry, jobs, drafts preview
  lib/upload.js          a Word file in 2.5 MB parts, as the portal's form sends one
  lib/python.js          Pyodide and the converter's Python, loaded only for the questions
  lib/deepseek.js        the author's own DeepSeek key (this browser only), and the request
  lib/screens-settings.js  Settings: that key; the book's Settings tab (its type)
  lib/booktype.js        the book's type: index.md's resource_type, else the registry's
  lib/screens-people.js  People: the book's authors, invite and remove
  lib/screens-tidy.js    the citation, concept-link and glossary questions
  lib/screens-edit.js    the editor (edit-on-github editor.ts's layout, as a screen)
  py/                    GENERATED at build: the converter's Python (converter.json)
converter.json           which authoring-assistant commit, and which of its files
scripts/fetch-converter.mjs  the Pages build step: converter.json's files into site/py/
  _headers               Cloudflare Pages control file: the CSP
test/site.test.mjs       headless Chromium against test/stub.mjs
test/questions.test.mjs  the questions in real Pyodide, byte for byte against desktop Python
test/screenshots.mjs     every screen, light and dark, desktop and phone
```

## What it does, and where

| The author… | Screen | Server side |
|---|---|---|
| signs in with GitHub | sign-in | `github-auth` (the author site is a `github-auth` page in the registry's `platform.pages`) |
| sees their books | `#/` | `author-read?what=books`: the books whose registry `authors` include them |
| sees the chapters in reading order, each Published / Draft changes / New / To be removed; reorders (drag, ↑/↓), renames, removes | `#/<book>` (Chapters) | `author-read` tree, file, drafts; each change one `author-send` on drafts, saved as it is made |
| edits a page; it saves itself to the drafts ("Saving…", "Draft saved 14:32"); the book's markdownlint runs as they type | `#/<book>/edit/<path>[/line/<n>]` | `author-send`, at most every 20 s while typing |
| brings in a document (.docx, .doc, .odt, .rtf) as a new or replaced chapter | `#/<book>/import` | `author-import`; book-requests' private `import-chapter` converts (LibreOffice first for non-docx); `author-send` |
| sees what the drafts hold beyond live (one line per chapter, who, when, View changes, Discard), reader suggestions, the checks, and publishes | `#/<book>/drafts` (Drafts) | `author-read` drafts, publish, changes, suggestions; `author-act` change-accept/-decline, publish-prepare + publish |
| Links & glossary for one chapter: citations, concept links, glossary terms, the optional AI formatting pass (DeepSeek key) | the editor's **Links & glossary** → `#/<book>/tidy/<path>` | none until saved: the converter's Python in the browser; one `author-send` |
| the same book-wide, chapter by chapter: glossary terms, concept links | Chapters › Across the whole book → `#/<book>/tidy-all/<glossary\|concepts>` | one `author-send` per chapter saved |
| answers a written suggestion | `#/<book>/suggestion/<n>` | `author-act` suggestion-accept, -decline, -made |
| invites or removes the book's authors | `#/<book>/people` | `author-people`, `author-people-change`: a registry pull request with auto-merge; pending until the function runs it |
| reads the drafts' history, of the book or one page; one change's difference and the page as it was; restores an old version as a new change | `#/<book>/history[/<path>]`, `#/<book>/revision/<sha>[/<path>]` | `author-history` (as the App, not GitHub's unauthenticated API); Restore sends through `author-send` like any edit |
| sets what the book is ("This is a…": Book, Paper, Report, Article); Drafts shows `Type changed to “Paper”` and it goes live with Publish | `#/<book>/settings` (Settings) | `author-read` tree, file; one `author-send` writing `resource_type:` in index.md on drafts (the registry's `type` is only the fallback, never written) |
| **the platform maintainer only** (a member id in the Worker's `MAINTAINER_MEMBER_IDS`; `/api/me` says `is_maintainer`): makes a test book (title, what it is, optional .docx, .doc, .odt or .md files; .doc/.odt converted by provision with LibreOffice, as chapter import does); it is badged **Test** in Your books | `#/new-test-book` (Your books › New test book) | `/fn/maintainer/test-books`: the function files a `sandbox` request issue that provisions at once; on its 201 this site adds the maintainer to the new book |
| **the maintainer only**: removes a test book completely, confirmed by typing its address | the test book's `#/<book>/settings` › Remove test book | `/fn/maintainer/test-books/<slug>/remove`: the function refuses any book that isn't `sandbox`; on its 202 this site deletes the book's people, unused invitations (their links say "no longer valid") and log. Someone left on no book keeps an empty list until their sign-in ends; then `prune` deletes their email |
| keeps a DeepSeek key for the optional checks | `#/settings` | none: the key stays in the browser and goes only to DeepSeek |

The endpoints are suggest-edit-function's `/api/author-*` URLs (one routed function;
its README, "The author site"). They check, on every request, that the page is a registry platform page with
`author-api`, that the identity token was issued to this origin, and that the login
is in the book's `authors`. They act as the GitHub App, and every write names the
author. Nobody's GitHub token is kept, here or there.


**History's two known limits** (accepted):
- A page's History follows its current path only; changes from before a rename are
  in the book's History.
- Live or waiting comes from comparing live with drafts, which GitHub caps at 250
  commits: if drafts are further ahead than that, the oldest waiting commits show as
  Live until the next publish.


## The questions run the converter's own Python

The citation, concept-link and glossary questions, and a reader suggestion's exact
replacement, are the Authoring Assistant's Python (`session.py`'s `DraftsSession`,
`references`, `terms`, `glossary`, `mdmap`, `edits`, `console`), run in the browser by
Pyodide (pinned, from jsDelivr, loaded only when an author opens the questions). One
implementation: book-requests' Word import runs the same repository, and its Python
tests stay the source of truth. The session works on a snapshot of the drafts, read
from GitHub's public copy and checked against the drafts' own blob ids, so it needs
no files. One module is replaced by a stand-in in `lib/python.js`, because it
belongs to the Mac: `keychain`.

**DeepSeek**, optional as in the app: extra glossary suggestions and the AI
formatting check (`formatting.py` and its `formatting_rules.md`), with the author's
**own** key, entered under Settings and kept in that browser's `localStorage` only.
DeepSeek's API answers browsers cross-origin, so the page calls it directly; the key
never reaches the function or anything else of ours (the CSP allows
`api.deepseek.com`). `llm.py` runs as it is, with `load_key` and `urlopen` swapped in
the glue: a DeepSeek check runs twice, the first pass collecting the requests the
converter wants made, the page making them, the second pass reading the answers.

`converter.json` pins the commit; the Pages build (`node scripts/fetch-converter.mjs`)
copies those files into `site/py/`. That needs authoring-assistant to be public.

## Theme

Brandon's "Confused4Now fonts and colours", v1 warm, with the portal's token names
(`--portal-*`): the site follows the system until the author uses the toggle, which
is kept in `localStorage` under `theme` and applied before first paint.

## Test

```bash
npm ci
npx playwright-core install chromium     # once; or PW_CHROMIUM_CHANNEL=chrome for the installed Chrome
CONVERTER_DIR=../authoring-assistant node scripts/fetch-converter.mjs   # site/py, for the questions
CONVERTER_DIR=../authoring-assistant npm test
PW_CHROMIUM_CHANNEL=chrome node test/screenshots.mjs /tmp/shots
```

The tests serve `site/` with `_headers`' CSP applied, stub every outside call as a
Playwright route, and fail on any console error or CSP violation.

## Deploy

Cloudflare Pages project **c4n-author-site** (account brandonproject2026; the name must be
exactly that, because `author-site.pages.dev` belongs to someone else), connected to
this repository: production branch `main`, build command
**`node scripts/fetch-converter.mjs`**, output directory **`site`**. Pushing to `main` deploys; a pull request gets a preview at
`<branch>.c4n-author-site.pages.dev`, where sign-in works too (the function accepts the
project's previews). Custom domain: `author.confused4now.org`.

The build applies D1 migrations before anything deploys (`scripts/fetch-converter.mjs`):
`main` to `c4n-author-members`, every other branch to `c4n-author-members-preview`. A
failed migration fails the build, so Pages deploys nothing. It needs the Pages secret
**`CLOUDFLARE_API_TOKEN`** (Account → D1 → Edit), in both Production and Preview;
without it every build fails.

The modules must reach browsers with `_headers`' `Cache-Control: no-cache`, because the
site has no build step to put versions in their names. The confused4now.org zone's
**Browser Cache TTL** (4 hours) overrides that for `.js` and `.css` on the custom
domain, so after a deploy a browser kept running the old modules, hard reload or not
(2 Oct 2026: PR #2's questions button missing for hours). The zone has a Cache Rule for
`author.confused4now.org`, Browser TTL **Respect origin**; CI's `production-headers`
job fails on main if that stops holding.

Pageviews go to the platform's one Plausible site, `confused4now.org`
(`site/analytics.js`, the registry's `platform.analytics.plausible.script_src`). Only
`author.confused4now.org` loads it: previews and tests load no script. No custom events.
