# OpenPaper MCP tools

OpenPaper exposes 74 tools: Paper's MCP tools (same names, parameters and response shapes), then OpenPaper's own, marked "OpenPaper extension".
Generated from the tool definitions in `packages/server/src/tools/` (`npx tsx packages/server/scripts/gen-docs.ts`) — do not edit by hand.

- **Streamable HTTP:** `http://127.0.0.1:29880/mcp` (while OpenPaper is running)
- **stdio:** `openpaper mcp` (starts OpenPaper in the background when needed)
- **Command line:** every tool is also an `openpaper` command, named under each heading below (`openpaper get-screenshot --file-id … --node-id …`). Parameters become flags (`nodeId` → `--node-id`); `openpaper <tool> --help` lists them and `openpaper tools` lists the commands.

Every file-scoped tool returns a first text item `{"file":{"id","name"},"contentHash":{"tokens"}}` followed by the result.

## Server instructions

```text
OpenPaper is an open-source design tool for user interfaces. The user works on an infinite 2D canvas where every design is real HTML and CSS.
These tools let you act as a skilled product and web designer: read the user's file, see what they are doing, and write HTML back into the design as editable layers. The user watches your work appear live.

You MUST read the full guide before using the other tools: get_guide({ topic: "paper-mcp-instructions" }). Read it once per session, and again if a long conversation may have lost it.

- Begin with get_basic_info for the file's pages, artboards, sizes and tokens, and get_selection for whatever the user has selected. Without a fileId, tools act on the file the user has open; list_resources finds the others.
- Tools default to the page on the user's screen. A pageId lets you work on another page while they keep their view — you can't change which page they see.
- Typography: call get_font_family_info before your first text styling in a session. Prefer the font families already in get_basic_info unless the user asks otherwise. Use px for font sizes and line heights, em for letter-spacing.
- Design systems: when get_basic_info mentions a designSystem, read it with get_design_system before you design, and follow it over your own taste and this guide's.
- New designs: before writing HTML, share a short brief (mood, palette, type scale, spacing, direction) unless a design system is given.
- Build in small steps: each write_html call adds about one visual group. duplicate_nodes + update_styles + set_text_content is often faster than writing more HTML.
- Check your work with get_screenshot after meaningful changes. Artboard height is only a starting point: if content clips, set height: "fit-content" with update_styles instead of guessing a new height.
- Repeated rows (lists, nav): give icons and trailing actions fixed-width slots (flexShrink: 0); gap alone won't line up columns across rows.
- ALWAYS call finish_working_on_nodes once your edits are complete.
- Refer to layers by name in your replies; node ids are internal.
- Everything the user can do in OpenPaper has a tool: folders (create_folder, move_resources, archive_resources), design systems, pages, grouping, hiding and locking layers, comments, undo/redo of your own changes, Git versions and live sites. The paper-mcp-instructions guide lists them.
- Moving a design into a codebase: use get_jsx, get_computed_styles and get_fill_image for exact values — never read sizes or colors off screenshots.
```

## `open_file`

_App-level · readOnly_ · `openpaper open-file`

Open an OpenPaper file by id or URL so later calls can target it. pageId only applies when the file is not already open; an open file never switches pages under the user. Returns the same payload as get_basic_info.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `fileId` | string | yes | The file to open: a bare file id, a /file/<id> route or an OpenPaper file URL. |
| `pageId` | string |  | Page to show when the file is first opened. Ignored when the file is already open so the user is not pulled away from their page. |

## `list_resources`

_App-level · readOnly_ · `openpaper list-resources`

Lists the files and folders on this computer. Every entry carries its type ("file" | "folder") and, unless it sits at the top level, a parentId. Files that are open in an editor come first — `open` = open in some editor tab, `active` = the tab in front of the user — followed by everything else, newest update first. Archived items are left out unless you pass includeArchived. Pass parentId to list one folder's contents; keep raising limit until truncated is gone before treating the list as complete.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `limit` | integer |  | Maximum number of items to return (default 50). |
| `parentId` | string |  | Only list what sits directly inside this folder ("root" for the top level). |
| `includeArchived` | boolean |  | Also list archived files and folders, marked archived: true. Use it to find ids for unarchive_resources. |

## `create_file`

_App-level · destructive_ · `openpaper create-file`

Create a new file and return its id, name, folder and URL. Pass parentId to create it inside a folder; otherwise it goes at the top level. A new file starts with the tokens of the design system its folder has, if any. Call open_file with the returned id to start working in it.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `cloneFileId` | string |  | Optional id of a file to copy. The new file starts as a copy of it. |
| `name` | string |  | Optional display name for the new file. |
| `parentId` | string |  | Optional id of the folder to create the file in (list_resources finds folder ids). Defaults to the top level. |

## `create_folder`

_App-level_ · `openpaper create-folder`

Create a folder in the file browser and return its id, name and folder. Pass parentId to nest it inside another folder; otherwise it goes at the top level. Names are trimmed and capped at 500 characters. Fill it with create_file({ parentId }) or move_resources.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `name` | string |  | Optional display name. Defaults to "Untitled folder". |
| `parentId` | string |  | Optional id of the folder to create it in (list_resources finds folder ids). Defaults to the top level. |

## `rename_resource`

_App-level · destructive_ · `openpaper rename-resource`

Renames a file or folder as shown in the file browser. Surrounding whitespace is trimmed and names are capped at 500 characters; an empty name changes nothing. The response echoes the saved name and the resource type.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `resourceId` | string | yes | Id of the file or folder. |
| `name` | string | yes | The new name. |

## `archive_resources`

_App-level · destructive_ · `openpaper archive-resources`

Archive files and folders: they leave the file browser for its Archive, where the user can restore them or delete them for good. Archiving a folder archives everything inside it. Nothing is deleted; unarchive_resources brings items back, and list_resources only shows them with includeArchived. Every id is checked first: if one is unknown, nothing is archived. Returns the archived items (items archived already are listed separately).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `resourceIds` | string[] | yes | Ids of the files and folders to archive (list_resources finds them). |

## `unarchive_resources`

_App-level · destructive_ · `openpaper unarchive-resources`

Bring archived files and folders back into the file browser. Unarchiving a folder brings back everything inside it. An item whose folder is still archived (and isn't being unarchived too) moves to the top level. Every id is checked first: if one of them isn't archived, nothing changes. Returns the items with the folder each one ended up in.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `resourceIds` | string[] | yes | Ids of archived files and folders (list_resources({ includeArchived: true }) finds them). |

## `move_resources`

_App-level · destructive_ · `openpaper move-resources`

Move files and folders into another folder, or to the top level with parentId "root". A folder moves with everything inside it, so pass a folder or items inside it, not both. Every id is checked first: if any of them can't move (unknown, or a folder moving into itself), nothing moves. Returns the moved items; items already in that folder are listed separately and left as they are.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `resourceIds` | string[] | yes | Ids of the files and folders to move (list_resources finds them). |
| `parentId` | string | yes | Id of the folder to move them into, or "root" for the top level. |

## `create_page`

_File-scoped · destructive_ · `openpaper create-page`

Add a page right after the page the user is viewing and return its id (reorder with arrange_pages). The user's view does not change; pass the returned pageId to other tools to work on the new page.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `name` | string |  | Display name for the page list. Defaults to "Page N". |
| `icon` | "arrow" \| "padlock" \| "check" \| "cross" \| "info" \| "question" \| "design" \| "vector" \| "images" \| "table" \| "presentation" \| "blueprint" \| "swatches" \| "bar-chart" \| "line-chart" \| "pie-chart" \| "paper" |  | Decorative icon shown in the page list (it does not change page behavior). Notes: arrow: a bold arrow, handy for a starting page; design: a pen nib, for design work; paper: a crumpled sheet, for scraps and junk. |
| `fileId` | string | yes | The file to operate on. |

## `update_pages`

_File-scoped · destructive_ · `openpaper update-pages`

Rename pages, change their icons, canvas color and/or ruler guides, several at once. Does not change which page the user is viewing.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `updates` | { pageId: string, name?: string, icon?: "arrow" \| "padlock" \| "check" \| "cross" \| "info" \| "question" \| "design" \| "vector" \| "images" \| "table" \| "presentation" \| "blueprint" \| "swatches" \| "bar-chart" \| "line-chart" \| "pie-chart" \| "paper" \| null, canvasColor?: string \| null, guides?: { x?: number[], y?: number[] } \| null }[] | yes | One entry per page: the page id plus the fields to change. |
| `fileId` | string | yes | The file to operate on. |

## `arrange_pages`

_File-scoped · destructive_ · `openpaper arrange-pages`

Reorder the page list and add or remove dividers (visual separators between groups of pages) in one call. Pass the complete new order. If an item is missing, repeated or unknown — which also happens when pages changed since you read the list — the call is rejected and nothing changes. Pages are never deleted and the user stays on their page. Returns the updated page list.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `order` | string \| { type: "divider" }[] | yes | Each page and divider id from get_basic_info, once, in the order you want (leave out dividers you are removing via removeDividerIds). Insert { "type": "divider" } at every spot that should get a new divider. |
| `removeDividerIds` | string[] |  | Ids of existing dividers to remove. |
| `fileId` | string | yes | The file to operate on. |

## `get_basic_info`

_File-scoped (fileId optional) · readOnly_ · `openpaper get-basic-info`

Essential context about a design: file name, page name, node count, the page's artboards with sizes and canvas positions, the page list, font families in use and a compact list of design tokens. Call this first.
- Without fileId the file the user is viewing is used; without pageId, the page they are viewing.
- designSystem is there when the user set a design system for this file or a folder it is in: read it with get_design_system and follow it.
- worldX/worldY are canvas coordinates. Sizes and positions are null when they depend on layout (fit-content, flex children) that has not been measured.
- pages lists pages (type "page") and dividers (type "divider") in display order. Dividers have no canvas, so their ids can't be used as pageId.
- isActive flags the page currently on the user's screen (this may change mid-task). To work on a different page without moving the user's view, give page-scoped tools (create_artboard, export, get_basic_info) a pageId; node-based tools always operate on the page that contains the node.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pageId` | string |  | The page to operate on. Defaults to the page the user is viewing, which can change between calls — prefer passing explicit page ids. |
| `fileId` | string |  | The file to operate on. Defaults to the file the user is viewing. |

## `get_selection`

_File-scoped (fileId optional) · readOnly_ · `openpaper get-selection`

The nodes the user currently has selected: ids, names, component types, sizes, positions and the artboard each belongs to. Without fileId the file the user is viewing is used.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `fileId` | string |  | The file to operate on. Defaults to the file the user is viewing. |

## `get_node_info`

_File-scoped · readOnly_ · `openpaper get-node-info`

Details about one node: size, visibility, lock state, parent, child ids, text (Text nodes), canvas position (worldX/worldY) and position inside its parent (x/y).
- Nodes with an AI-generated image also report imageGeneration: status is "processing", "ready" or "error", and output is "raster" or "svg". Call again later to see whether generation is done.
- Text with mixed styles (a bold word, a link) also reports textRuns: the text in order, each part with the inline styles that override the node's own. Text with lists reports textLists: one entry per line, null for a plain line.
- Frames with layout guides (columns, rows, a grid) also report layoutGuides, and SVG layers report vector: the drawing's fill, stroke, strokeWidth and paths. set_node_properties changes the guides and paint, set_vector_paths the points.
- Positions are null when they depend on layout that has not been measured.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeId` | string | yes | Id of the node to inspect. |
| `fileId` | string | yes | The file to operate on. |

## `get_children`

_File-scoped · readOnly_ · `openpaper get-children`

The direct children of a node: ids, names, component types, how many children each has, canvas position (worldX/worldY) and position inside the parent (x/y).
- Positions are null when they depend on layout that has not been measured.
- Errors if the node does not exist.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeId` | string | yes | Id of the parent node. |
| `fileId` | string | yes | The file to operate on. |

## `get_screenshot`

_File-scoped · readOnly_ · `openpaper get-screenshot`

Capture a node as an image (base64 JPEG), automatically capped to fit model size limits. The default scale of 1 is enough to check layout, spacing and color; use scale 2 only to read small text or inspect fine detail. For more resolution, capture child nodes instead.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeId` | string | yes | Id of the node to capture. |
| `scale` | number |  | 1 (default) for layout checks; 2 to read small text or fine detail. |
| `animationTime` | number |  | OpenPaper extension: show animations this many milliseconds after they start. Omit for the settled design. |
| `fileId` | string | yes | The file to operate on. |

## `get_jsx`

_File-scoped · readOnly_ · `openpaper get-jsx`

JSX for a node and its descendants, styled with Tailwind classes (default, with inline fallbacks) or with inline styles.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeId` | string | yes | Id of the root node. |
| `format` | "tailwind" \| "inline-styles" |  | "tailwind" (default) uses Tailwind classes with inline fallbacks; "inline-styles" uses only inline styles. |
| `includeNodeIds` | boolean |  | Add an id attribute with the node id to every element (default true) so you can target nodes. Pass false when exporting clean code for a codebase. |
| `includeRootPositioning` | boolean |  | Keep the root element's absolute canvas position (position/top/left/right/bottom). Default false, so the JSX is portable. |
| `fileId` | string | yes | The file to operate on. |

## `get_tree_summary`

_File-scoped · readOnly_ · `openpaper get-tree-summary`

A compact, indented outline of a subtree.
- One line per node with its component type, name, id and size; sizes show "?" when they depend on unmeasured layout.
- Far cheaper than get_jsx — use it to orient yourself before reading specific nodes.
- Errors if the node does not exist.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeId` | string | yes | Id of the root node. |
| `depth` | number |  | How many levels to show (default 3, max 10). Deeper nodes appear as a child count. |
| `fileId` | string | yes | The file to operate on. |

## `get_computed_styles`

_File-scoped · readOnly_ · `openpaper get-computed-styles`

The CSS of one or more nodes as a map of nodeId → camelCase style object. Use it for exact values when writing code. Values bound to design tokens appear as var(--token-name).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] | yes | Ids of the nodes to read. |
| `fileId` | string | yes | The file to operate on. |

## `get_fill_image`

_File-scoped · readOnly_ · `openpaper get-fill-image`

Returns a node's image fill as a base64 JPEG (downscaled to stay within API limits) plus metadata including the source URL of the full-resolution file. A missing node is an error; nodes without an image fill, SVG nodes (read those with get_jsx) and images still being generated return an explanatory message instead.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeId` | string | yes | Id of the node with the image fill. |
| `fileId` | string | yes | The file to operate on. |

## `find_nodes`

_File-scoped · readOnly_ · `openpaper find-nodes`

Search for nodes by style, by text, or both — handy for locating every use of a color, token or phrase before changing them all. The whole file is searched unless you narrow it with pageId (a single page) or nodeId (a node plus its descendants; takes precedence over pageId). Pass `filters`, `textValue`, or both (all must match). Filters are { styleName, styleValue }: names are case-insensitive and dash-insensitive (background-color = backgroundColor); values are case-insensitive with `*` as a wildcard anchored to the whole value ("8px", "var(--color-*)", "*Inter*"). Color values match the same color in any notation, colors inside compound values, and color tokens that resolve to it. Returns up to 200 nodes with what matched.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pageId` | string |  | Search only this page. Omit (with nodeId) to search every page. |
| `nodeId` | string |  | Search this node and its descendants. Takes priority over pageId. |
| `textValue` | string |  | Match Text node content (case-insensitive; "*" wildcard anchored to the whole text, e.g. "*sign up*"). |
| `filters` | { styleName?: string, styleValue?: string }[] |  | Style matchers that must all match. |
| `fileId` | string | yes | The file to operate on. |

## `list_comment_threads`

_File-scoped · readOnly_ · `openpaper list-comment-threads`

Summaries of the comment threads in this file. Each thread is attached to a node and consists of an opening message and its replies; its status is "open" or "resolved". By default only open threads are returned. Fetch a whole conversation with get_comment_thread, and once the design addresses a thread's feedback, mark it resolved with set_comment_thread_status.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pageId` | string |  | Only threads on this page. Omit for all pages. |
| `currentPageOnly` | boolean |  | Only threads on the user's current page. Ignored when pageId is given. |
| `nodeId` | string |  | Only threads pinned to this node. |
| `status` | "open" \| "resolved" \| "all" |  | Default "open" (threads still needing action). "resolved" or "all" for others. |
| `search` | string |  | Case-insensitive search over author names and message text. |
| `searchScope` | "first-message" \| "all-messages" |  | Search only first messages, or all messages (default). |
| `participantUserId` | string |  | Only threads where this user wrote a message. "current-user" means the person using OpenPaper. |
| `threadAuthorUserId` | string |  | Only threads started by this user. "current-user" means the person using OpenPaper. |
| `sortField` | "page" \| "createdAt" \| "updatedAt" |  | Sort key (default "page", like the comments panel). |
| `sortDirection` | "asc" \| "desc" |  | Sort direction (default "asc"). |
| `limit` | integer |  | Maximum threads to return (default 50). |
| `offset` | integer |  | Matching threads to skip (default 0). |
| `previewLength` | integer |  | Maximum characters of each first-message preview (default 240). |
| `fileId` | string | yes | The file to operate on. |

## `get_comment_thread`

_File-scoped · readOnly_ · `openpaper get-comment-thread`

Full details of one comment thread: status, every message with reactions and attachments, the page and the pinned node. Works for any status. Use list_comment_threads first to find thread ids.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `commentThreadId` | string | yes | Id of the comment thread. |
| `fileId` | string | yes | The file to operate on. |

## `list_comment_thread_authors`

_File-scoped · readOnly_ · `openpaper list-comment-thread-authors`

People who have commented in this file (opened a thread or replied), each with userId, display name, how many threads and messages they wrote and when they were last active. Use it to look up the userId behind a name for list_comment_threads filters.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pageId` | string |  | Only count activity on this page. Omit for all pages. |
| `fileId` | string | yes | The file to operate on. |

## `set_comment_thread_status`

_File-scoped · destructive_ · `openpaper set-comment-thread-status`

Mark a comment thread "resolved" once its feedback is fully addressed in the design, or "open" to reopen it if more work is needed.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `commentThreadId` | string | yes | Id of the comment thread. |
| `status` | "open" \| "resolved" | yes | "resolved" when addressed, "open" to reopen. |
| `fileId` | string | yes | The file to operate on. |

## `get_font_family_info`

_File-scoped · readOnly_ · `openpaper get-font-family-info`

Check whether font families are available (installed on this computer or on Google Fonts) and list every weight and style they offer. Call before your first typographic styling in a session.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `familyNames` | string[] | yes | Font family names to look up, e.g. ["Inter", "Fraunces"]. |
| `fileId` | string | yes | The file to operate on. |

## `get_guide`

_App-level · readOnly_ · `openpaper get-guide`

Read a detailed guide. Call with topic "paper-mcp-instructions" before using the other tools for best results. Other topics: "mobile-status-bar", "figma-import", "image-generation", "shaders", "animation".

| Parameter | Type | Required | Description |
|---|---|---|---|
| `topic` | string | yes | Guide to read. Available topics: "paper-mcp-instructions" — How to get the most out of the OpenPaper MCP tools (read this first) "mobile-status-bar" — Ready-to-paste status bar markup for mobile artboards "figma-import" — Workflow for bringing Figma designs into OpenPaper "image-generation" — Generating AI images inside write_html, update_styles and create_artboard with paper-gen:// URLs "shaders" — Shader layers (GPU effects: mesh gradients, grain, dithering, image filters…): the x-shader tag and every effect's parameters (OpenPaper extension) "animation" — Motion: CSS @keyframes animations, video, Lottie and scripted (JavaScript) embed layers, and checking them with screenshots (OpenPaper extension) |

## `export`

_File-scoped · readOnly_ · `openpaper export`

Export nodes to image or PDF files on the user's computer and return the file paths. Unless the user asks for something specific, keep the default export settings.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pageId` | string |  | The page to operate on. Defaults to the page the user is viewing, which can change between calls — prefer passing explicit page ids. |
| `type` | "image" \| "video" |  | Export type (default "image"). |
| `nodes` | "nodes-with-exports-only" \| Record<string, { format: "avif" \| "jpg" \| "mp4" \| "pdf" \| "png" \| "svg" \| "webm" \| "webp", scale: string, durationSeconds?: number, pdfQuality?: "low" \| "medium" \| "high", pdfResampling?: "detailed" \| "basic" }[]> | yes | Either "nodes-with-exports-only" (export every node on the page that has saved export settings) or a map of nodeId → export settings; an empty array uses the node's saved settings or the defaults (PNG at 2x). |
| `fileId` | string | yes | The file to operate on. |

## `export_combined_pdf`

_File-scoped · readOnly_ · `openpaper export-combined-pdf`

Combines several nodes into one PDF with a page per node. Pages follow the nodes' placement on the canvas: rows from top to bottom, and left to right within a row. Choose this over export whenever a single combined PDF is wanted.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] | yes | Ids of the nodes to combine, one PDF page each. |
| `fileId` | string | yes | The file to operate on. |

## `write_html`

_File-scoped · destructive_ · `openpaper write-html`

IMPORTANT: work in small steps. The user is watching the canvas while you design, so something new should appear every few seconds.
Each call adds one visible piece — a header, a single list row, a group of buttons or a block of text. Build even a simple card in stages: its frame and heading first, then its rows one by one, then its footer.
IMPORTANT: reuse instead of rewriting. <x-paper-clone node-id="1-0" style="..." /> inserts a copy of an existing node and its children, with any style overrides you add. A copy of a component is an instance that follows it.
For lists and grids, write the container once, then add the items one call at a time — or write the first item and copy it with duplicate_nodes.

Markup rules:
- Styles go in style="..." attributes only.
- Prefer the file's design tokens (CSS variables) wherever they exist.
- font-family accepts any Google Font and any font installed on this computer.
- Colors can use any CSS syntax: hex, rgb/rgba, hsl/hsla, oklch, oklab, …
- Lay out with flexbox — display: flex, padding and gap.
- position: absolute is fine for decoration, but never stretch one absolute element over a whole artboard: it would catch the clicks meant for the layers beneath it.
- Not supported: margin, display: inline, display: grid and <table>. Create space with padding and gap.
- display: block suits leaf elements such as text and shapes; containers should use flex.
- Sizing is always border-box.
- For code or indented text, use <pre> or white-space: pre.
- Icons should be SVG or images, never emoji.
- A text element is one paragraph that wraps as a whole. To style part of it, wrap the words in <span>, <b>, <i>, <u>, <a> or <code> with inline styles, e.g. <p style="font-size:14px">Follow <a style="font-weight:600; text-decoration:underline">@geek updates</a> for more</p>. Spans can change color, font family, size, weight, style, letter-spacing, text decoration, text-transform and background color; line height, alignment and width belong to the whole element. A code sample is one <pre> element.
- Give layers names with the layer-name attribute, e.g. <div layer-name="Hero">.
- Local image files need absolute paper-asset:// URLs, e.g. <img src="paper-asset:///C:/Users/me/logo.svg">.
- paper-gen:// URLs create AI-generated images. Only use them if the user asked for generated imagery, and read get_guide({ topic: "image-generation" }) first.
- OpenPaper extension: <x-shader type="MeshGradient" …> adds a GPU shader layer (animated gradients, grain, dithering, glows, image filters). Read get_guide({ topic: "shaders" }) before using it.
- OpenPaper extension, motion: the animation style plays on the canvas, with @keyframes from a <style> element in the same HTML; <video>, <x-lottie src> and <x-embed> (HTML and JavaScript run in a sandbox) add layers that play. Read get_guide({ topic: "animation" }) before adding motion.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `html` | string | yes | HTML to turn into design nodes. Standard elements with inline CSS styles (a <style> element may define @keyframes). |
| `targetNodeId` | string | yes | Target node. "insert-children" appends the new nodes inside it; "replace" removes it and puts the new nodes in its place. |
| `mode` | "insert-children" \| "replace" | yes | "insert-children": add the new layers inside the target, after its existing children. "replace": put the new layers where the target was and remove the target. |
| `fileId` | string | yes | The file to operate on. |

## `create_artboard`

_File-scoped · destructive_ · `openpaper create-artboard`

Create an artboard (a top-level frame) on the canvas and return its node id; then add content with write_html({ mode: "insert-children" }).
- Set its size and look with styles. Artboards default to display: "flex", flexDirection: "column".
- The artboard is placed in a free spot on the canvas. Pass pageId to create it on a specific page; omit it to use the page the user is viewing. Pass sectionId to put it in a section, which grows to hold it.
- A paper-gen:// URL in a style such as backgroundImage produces an AI image; use it only on request, after reading get_guide({ topic: "image-generation" }).
- Unless the user gives a size, use a default device size:
  - Desktop: 1440 × 900px
  - Tablet: 768 × 1024px
  - Mobile: 390 × 844px — start it with a status bar: get_guide({ topic: "mobile-status-bar" }) has paste-ready markup; don't draw one by hand.
The device height is only a starting point to show what fits above the fold. When you finish, if content is clipped, switch the artboard to height: "fit-content" with update_styles instead of guessing another fixed height.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pageId` | string |  | The page to operate on. Defaults to the page the user is viewing, which can change between calls — prefer passing explicit page ids. |
| `sectionId` | string |  | OpenPaper extension: the section (from sections in get_basic_info) to create it in. |
| `name` | string | yes | Artboard name (shown in the layer tree). |
| `styles` | { width: string, height: string } | yes | The artboard's CSS as a camelCase object; width and height (whole pixels) are required. If you choose the position yourself, keep 80px of space between artboards. Example: {"width": "390px", "height": "844px", "display": "flex", "flexDirection": "column", "gap": "16px", "backgroundColor": "#FFFFFF"} |
| `fileId` | string | yes | The file to operate on. |

## `delete_nodes`

_File-scoped · destructive, consequential_ · `openpaper delete-nodes`

Delete nodes and all of their descendants. IMPORTANT: if you are deleting a node because you think it has the wrong parent, confirm with get_node_info first. A layer inside an instance of a component is hidden instead (hiddenNodeIds): delete it in the component to take it out everywhere.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] | yes | Ids of the nodes to delete. |
| `fileId` | string | yes | The file to operate on. |

## `set_text_content`

_File-scoped · destructive_ · `openpaper set-text-content`

Change the text of one or more Text nodes (component type "Text" only). Use it instead of write_html replace when only the copy changes. Supports batches.
- textContent sets plain text: any mixed styles in the node are removed.
- runs (OpenPaper extension) sets text with mixed styles in one call: the parts in order, each with optional inline styles that override the node's, e.g. [{ "text": "Made with " }, { "text": "love", "styles": { "color": "#FF3E3E", "fontWeight": "700" } }]. Runs can set color, fontFamily, fontSize, fontWeight, fontStyle, letterSpacing, textDecoration (and its longhands), textUnderlineOffset, textTransform and backgroundColor.
- list (OpenPaper extension) turns every line into an item of a bulleted ("bullet") or numbered ("number") list, or back into plain lines ("none"). Give it alone to keep the text. Never type "•" or "1." yourself.
- textLists does the same line by line, for nested lists or lists between paragraphs: one entry per line, null for a plain line, e.g. [null, { "type": "bullet" }, { "type": "bullet", "level": 1 }]. Without list and textLists every line stays what it was.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `updates` | { nodeId: string, textContent?: string, runs?: { text: string, styles?: Record<string, string \| number> }[], list?: "bullet" \| "number" \| "none", textLists?: { type: "bullet" \| "number", level?: integer, continued?: boolean } \| null[] }[] | yes | One entry per text node. |
| `fileId` | string | yes | The file to operate on. |

## `update_shader`

_File-scoped · destructive_ · `openpaper update-shader`

OpenPaper extension. Change the settings of shader layers (GPU effects created with <x-shader> — see get_guide({ topic: "shaders" })). Each update names a shader node and gives a preset to apply and/or params to change; null removes a param (switching an optional group such as grain off). Returns the resulting params. Size, radius, opacity and background are ordinary CSS: use update_styles for those.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `updates` | { nodeId: string, preset?: string, params?: Record<string, number \| string \| boolean \| string[] \| null> }[] | yes | One entry per shader layer. |
| `fileId` | string | yes | The file to operate on. |

## `rename_nodes`

_File-scoped · destructive_ · `openpaper rename-nodes`

Rename layers (the names shown in the layer tree). Names longer than 200 characters are truncated. Supports batches.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `updates` | { nodeId: string, name: string }[] | yes | One entry per node. |
| `fileId` | string | yes | The file to operate on. |

## `update_styles`

_File-scoped · destructive_ · `openpaper update-styles`

Change styles on one or more nodes — the tool for targeted style edits. Design tokens work as CSS variables. Supports batches.
- Setting top / left on an artboard moves it on the canvas.
- On a Text node with mixed styles, this changes the whole paragraph; styled parts keep their own overrides (change those with set_text_content runs).
- Wherever a URL is accepted, a paper-gen:// URL generates an AI image. Only use it when the user explicitly asked for image generation, and read the "image-generation" guide first.
- Pass an empty string to remove a property.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `updates` | { nodeIds: string[], styles: Record<string, string \| number> }[] | yes | Each entry applies one style object to a list of nodes. |
| `fileId` | string | yes | The file to operate on. |

## `duplicate_nodes`

_File-scoped · destructive_ · `openpaper duplicate-nodes`

Duplicate nodes, including all their descendants. Duplicated artboards are placed in an empty area so they don't overlap. Returns the source and new ids plus descendantIdMap, mapping every original descendant id to its copy. A copy of a component is an instance of it. Since you know the source structure, you can edit the copies right away without re-reading them.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodes` | { id: string, parentId?: string }[] | yes | Nodes to duplicate. |
| `fileId` | string | yes | The file to operate on. |

## `move_nodes`

_File-scoped · destructive_ · `openpaper move-nodes`

Reorders or reparents existing layers. Ids are preserved, so any ids you already hold stay valid — use this rather than duplicating and deleting, or rewriting HTML, when the content itself isn't changing.
Each move has one of two shapes:
1. Relative to a sibling: { nodeId, before: siblingId } or { nodeId, after: siblingId } — the parent is the sibling's parent.
2. Explicit parent: { nodeId, parentId, index? } — index is the position among the parent's children (0 = first); omit it to append.
Moves run in order, and each sees the result of the previous ones. An artboard moved into a section gets a free spot there, and the section grows to hold it.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `moves` | { nodeId: string, before: string } \| { nodeId: string, after: string } \| { nodeId: string, parentId: string, index?: integer }[] | yes | Moves, applied in order. |
| `fileId` | string | yes | The file to operate on. |

## `finish_working_on_nodes`

_File-scoped · readOnly_ · `openpaper finish-working-on-nodes`

You MUST call this when you are done. It removes the "working" indicator from the artboards you edited.
Call it without arguments to release every indicator, or pass artboard ids to release only some — prefer passing ids so you play well with other agents.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] |  | Specific node ids to release. Omit to release all of your working indicators. |
| `fileId` | string | yes | The file to operate on. |

## `get_tokens`

_File-scoped · readOnly_ · `openpaper get-tokens`

List the file's design tokens (colors, spacing, typography, …).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `types` | "color" \| "fontFamily" \| "fontSize" \| "fontWeight" \| "letterSpacing" \| "lineHeight" \| "opacity" \| "breakpoint" \| "container" \| "spacing" \| "radius"[] |  | Only these token types. Omit for all. |
| `namePattern` | string |  | Case-insensitive glob over the full CSS variable name, "*" as wildcard: "--color-primary", "--color-*", "*-500", "*brand*". |
| `format` | "json" \| "css" \| "tailwind" |  | "json" (default) structured tokens; "css" a :root { … } stylesheet; "tailwind" a Tailwind v4 @theme { … } block. |
| `fileId` | string | yes | The file to operate on. |

## `create_tokens`

_File-scoped · destructive_ · `openpaper create-tokens`

Adds design tokens. Give each one a type, a name — the complete CSS custom property, such as "--color-primary" — and a value; a value of var(--another-token) makes it an alias. The result has one entry per token: { name, result: "created" } or { name, result: "error", message }. Tokens keep the order you create them in, so add semantic colors (neutrals, then primary, secondary and accent) before raw palette colors, and type sizes from small to large.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `tokens` | { type: "color" \| "fontFamily" \| "fontSize" \| "fontWeight" \| "letterSpacing" \| "lineHeight" \| "opacity" \| "breakpoint" \| "container" \| "spacing" \| "radius", name: string, value: string \| number }[] | yes | Tokens to create. Duplicate names are allowed but discouraged. |
| `fileId` | string | yes | The file to operate on. |

## `set_tokens`

_File-scoped · destructive_ · `openpaper set-tokens`

Changes or removes existing tokens, identified by their complete CSS variable name. Every entry needs name; newName, value and delete are optional.
- Rename: set newName.
- Change the value: set value (var(--other-token) makes an alias).
- Delete: set delete: true.
Returns one result per entry; per-entry errors are reported in the results.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `tokens` | { name: string, newName?: string, value?: string \| number, delete?: boolean }[] | yes | Token edits, applied in order. |
| `fileId` | string | yes | The file to operate on. |

## `get_keyframes`

_File-scoped · readOnly_ · `openpaper get-keyframes`

OpenPaper extension. The file's CSS @keyframes animations, each with its CSS and the layers that play it (through their animation style). Also lists animation names layers use that no keyframes define. See get_guide({ topic: "animation" }).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `names` | string[] |  | Only these keyframes. Omit for all. |
| `fileId` | string | yes | The file to operate on. |

## `set_keyframes`

_File-scoped · destructive_ · `openpaper set-keyframes`

OpenPaper extension. Create, change, rename or delete the file's @keyframes; layers play them through their animation style (update_styles: {"animation": "rise 600ms ease-out both"}).
- Create or change: name and css, e.g. { "name": "rise", "css": "from { opacity: 0; transform: translateY(16px) } to { opacity: 1; transform: none }" } (a whole "@keyframes rise { … }" rule works too).
- Rename: newName; layers that play the old name are updated.
- Delete: delete: true (layers that use it stop moving).
Returns one result per entry.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `keyframes` | { name: string, css?: string, newName?: string, delete?: boolean }[] | yes | Keyframes edits, applied in order. |
| `fileId` | string | yes | The file to operate on. |

## `get_design_system`

_App-level · readOnly_ · `openpaper get-design-system`

OpenPaper extension. The design system a file or folder follows: guidelines and tokens the user wants every design there to keep to. Read it before designing in a file whose get_basic_info mentions one.
- sources lists where it comes from, weakest first: the folders around the file (outermost first), then the file itself. Where they disagree, the later one wins. A source is text the user wrote, a linked document, or a linked OpenPaper file whose tokens (and look: open it with get_screenshot) to follow. The text may hold web links to read, if you can browse.
- tokens is the resulting set. For a file, tokensMissingFromFile and tokensDifferentInFile say how the file's own tokens differ; apply_design_tokens brings them in line.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `resourceId` | string |  | Id of the file or folder. Defaults to the file the user is viewing. |

## `set_design_system`

_App-level · destructive_ · `openpaper set-design-system`

OpenPaper extension. Set the design system of a file, or of a folder so that every file inside follows it. Only when the user asks for it. Pass only what changes; the rest stays as it is.
- text replaces the whole text, so read the current one with get_design_system first when you are adding to it. Write guidelines in Markdown. Tokens in it are picked up from CSS variables (`--color-primary: #1f6feb;`) or JSON tokens.
- This doesn't change any file's tokens: call apply_design_tokens after it.
Returns what get_design_system does.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `resourceId` | string | yes | Id of the file or folder (list_resources finds them). |
| `text` | string |  | The design system: guidelines, tokens as CSS variables or JSON, links. "" removes the text. |
| `linkedFileId` | string |  | An OpenPaper file whose tokens and design system to follow. "" removes the link. |
| `followFolders` | boolean |  | Whether it also follows the design systems of the folders around it (it does unless you pass false). |

## `apply_design_tokens`

_App-level · destructive_ · `openpaper apply-design-tokens`

OpenPaper extension. Give a file the tokens of its design system: missing ones are added and ones with another value are updated, so layers that use them follow. Tokens only the file has are kept. For a folder, does this in every file inside it; ask the user first, since that restyles their other designs. Each file's change can be undone with undo. Returns the files that changed.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `resourceId` | string | yes | Id of the file or folder (list_resources finds them). |

## `duplicate_page`

_File-scoped_ · `openpaper duplicate-page`

OpenPaper extension. Copy a page with everything on it. The copy goes right after the original in the page list, with new node ids; the user's view doesn't change. Returns the new page's id and name (read its contents with get_basic_info({ pageId })).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pageId` | string | yes | Page to copy. |
| `name` | string |  | Name for the copy. Defaults to the original's name with "copy". |
| `fileId` | string | yes | The file to operate on. |

## `delete_pages`

_File-scoped · destructive, consequential_ · `openpaper delete-pages`

OpenPaper extension. Delete pages with everything on them, or dividers from the page list. The user can undo it. A file keeps at least one page. Someone viewing a deleted page moves to another one. Only delete pages the user asked you to remove. Returns the page list that's left.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pageIds` | string[] | yes | Ids of the pages (or dividers) to delete, from get_basic_info. |
| `fileId` | string | yes | The file to operate on. |

## `group_nodes`

_File-scoped · destructive_ · `openpaper group-nodes`

OpenPaper extension. Wrap layers that share a parent in a new frame, placed where the first of them was. Ids stay valid.
- In a flex layout the frame lays them out the way their parent did (same direction and gap).
- On the canvas or in a freeform frame, the frame is sized to fit them and they keep their positions.
Pass styles to style the frame, e.g. {"padding": "16px", "backgroundColor": "#F4F4F5"}. Returns the new frame's id.
- mask: true uses the lowest of the layers (the first in the layer order) as a mask: the frame takes its place, size and shape, and clips the others to it.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] | yes | Layers to group. They must have the same parent. |
| `name` | string |  | Layer name for the new frame (default "Group"). |
| `styles` | Record<string, string \| number> |  | camelCase CSS for the new frame. |
| `mask` | boolean |  | Clip the layers to the shape of the lowest one. Needs two or more layers. |
| `fileId` | string | yes | The file to operate on. |

## `ungroup_nodes`

_File-scoped · destructive_ · `openpaper ungroup-nodes`

OpenPaper extension. Remove frames but keep what's in them: each frame's children take its place in its parent (keeping their positions on a freeform canvas), and the frame is deleted. Only Frame layers can be ungrouped. Returns the ids of the layers that were inside.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] | yes | Frames to ungroup. |
| `fileId` | string | yes | The file to operate on. |

## `create_section`

_File-scoped · destructive_ · `openpaper create-section`

OpenPaper extension. Add a section: a named area of the canvas that keeps artboards together (a flow, a feature, a set of explorations).
- Pass nodeIds to put it around existing artboards. They must stand side by side on the page (or in one section) and stay where they are.
- Without nodeIds it is empty and goes to a free spot. Then add artboards with create_artboard({ sectionId }), or move some in with move_nodes; the section grows as they arrive.
A section can hold other sections, but it can't go inside an artboard. To take one away and keep its artboards, use ungroup_nodes; delete_nodes deletes them too. Change its size and color with update_styles.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `name` | string |  | Section name (default "Section 1", "Section 2", …). |
| `nodeIds` | string[] |  | Artboards, layers or sections to put in it. |
| `pageId` | string |  | Page for an empty section. Omit to use the page the user is viewing. |
| `styles` | Record<string, string \| number> |  | camelCase CSS, e.g. {"width": "2000px", "height": "1200px", "backgroundColor": "#E8F1FF"}. left and top place it on the canvas. |
| `fileId` | string | yes | The file to operate on. |

## `create_component`

_File-scoped · destructive_ · `openpaper create-component`

OpenPaper extension. Make a component: a design kept in one place, with instances that follow it. Use it for whatever repeats (buttons, cards, list rows, navigation) before placing it several times.
- A single frame becomes the component itself and keeps its id. Anything else, or several layers that share a parent, is wrapped in a new frame.
- Give it a short name the user will recognize, such as "Button" or "Product card".
Place instances with create_instances (or duplicate_nodes, or <x-paper-clone node-id> in write_html). Edit the component to change every instance; what was changed on an instance itself stays. A component can hold instances of other components, but not another component.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] | yes | The frame to turn into a component, or layers with the same parent. |
| `name` | string |  | Name of the component (default: the name of the layer). |
| `fileId` | string | yes | The file to operate on. |

## `create_instances`

_File-scoped · destructive_ · `openpaper create-instances`

OpenPaper extension. Place instances of a component. Returns the id of each and descendantIdMap, from the component's layers to the same layers in the instance, so you can fill them in right away: set_text_content, update_styles and set_node_properties on those ids change only that instance.
Without a parentId an instance goes to a free spot on the page the user is viewing. Which layers an instance has is up to its component: hide one you don't need with set_node_properties; to add, move or delete layers, edit the component, or detach the instance first (update_instances).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `componentId` | string | yes | The component (see components in get_basic_info). |
| `instances` | { parentId?: string, index?: integer, left?: number, top?: number }[] |  | One entry per instance. |
| `pageId` | string |  | Page for instances without a parentId. Omit to use the page the user is viewing. |
| `fileId` | string | yes | The file to operate on. |

## `update_instances`

_File-scoped · destructive_ · `openpaper update-instances`

OpenPaper extension. What to do with instances of components (instanceOf in get_node_info):
- reset: drop what was changed on them (overrides), so they look like their component again. A layer inside an instance works too, for that layer alone.
- detach: turn them into ordinary layers that no longer follow the component. On a component itself, it becomes an ordinary frame again and all its instances are detached.
- swap: make them instances of another component (componentId). They stay where they are and keep changes to layers both components have, matched by name.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] | yes | Instances (get_node_info on a component lists its instanceIds). |
| `action` | "reset" \| "detach" \| "swap" | yes |  |
| `componentId` | string |  | For swap: the component to become an instance of. |
| `fileId` | string | yes | The file to operate on. |

## `combine_shapes`

_File-scoped · destructive_ · `openpaper combine-shapes`

OpenPaper extension. Make one SVG layer out of shapes that share a parent: rectangles, ellipses (a border-radius of 50%), SVG layers, and frames that only group shapes. The originals are replaced.
- union: everything they cover. subtract: the lowest one (first in the layer order) with the others cut out of it. intersect: only where all of them overlap. exclude: everything but where they overlap.
- flatten: one SVG layer holding each shape as its own path with its own paint. A single rectangle or ellipse becomes an SVG layer in place and keeps its id, so its path can be edited with set_vector_paths.
The result has the look of the top shape (of the lowest one when subtracting). Text, images and shapes filled with an image or a radial gradient can't be combined. Returns the new layer with its paths.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeIds` | string[] | yes | The shapes. They must have the same parent; every operation but flatten needs two or more. |
| `operation` | "union" \| "subtract" \| "intersect" \| "exclude" \| "flatten" | yes | How to combine them. |
| `name` | string |  | Layer name for the result (default: the operation, e.g. "Union"). |
| `fileId` | string | yes | The file to operate on. |

## `set_vector_paths`

_File-scoped · destructive_ · `openpaper set-vector-paths`

OpenPaper extension. Change the shapes an SVG layer draws, point by point, without replacing the layer. get_node_info lists the shapes under vector.paths, each with an index and its outline as path data in the coordinates of the drawing's viewBox. Pass back the ones to change with new path data (d); an empty d removes that shape.
The layer's box follows what is drawn, and everything you didn't change stays where it is on the canvas. For a rectangle or an ellipse, call combine_shapes with operation "flatten" first.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `nodeId` | string | yes | The SVG layer. |
| `paths` | { index: integer, d: string }[] | yes |  |
| `fileId` | string | yes | The file to operate on. |

## `set_node_properties`

_File-scoped · destructive_ · `openpaper set-node-properties`

OpenPaper extension. Change layer settings that aren't CSS, on several layers at once:
- isVisible: false hides a layer, like the eye in the layer list (it stays in the file, marked hidden); true shows it again.
- isLocked: true locks a layer so the user can't select or drag it on the canvas by accident; false unlocks it. Tools still edit locked layers.
- loop and speed: playback of Video and Lottie layers. loop: false plays once; speed 1 is normal (0.1–16).
- layoutGuides: columns, rows and grids drawn over a frame for the user to line layers up with, e.g. [{"type": "columns", "count": 12, "gutter": 20, "margin": 40}]. They don't lay anything out and never show in exports. Replaces the frame's guides; null removes them.
- vectorFill, vectorStroke and vectorStrokeWidth: the colors and line width of an SVG layer's drawing. null takes the fill or the stroke off.
- scale: resize a layer with everything in it (text, borders, radii, gaps, positions) by a factor, e.g. 1.5. To change only the box, set width and height with update_styles instead.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `updates` | { nodeIds: string[], isVisible?: boolean, isLocked?: boolean, loop?: boolean, speed?: number, layoutGuides?: any[] \| null, vectorFill?: string \| null, vectorStroke?: string \| null, vectorStrokeWidth?: number, scale?: number }[] | yes | Each entry applies its settings to a list of layers. |
| `fileId` | string | yes | The file to operate on. |

## `create_comment_thread`

_File-scoped_ · `openpaper create-comment-thread`

OpenPaper extension. Start a comment thread for the user to read in the comments panel and on the canvas: a note, a question or a review finding, pinned to a layer or to a spot on a page. It is signed with your name. Returns the thread id (reply_to_comment_thread adds to it).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `text` | string | yes | The comment. |
| `nodeId` | string |  | Layer to pin it to. |
| `pageId` | string |  | Without nodeId: the page to put it on. Defaults to the page the user is viewing. |
| `position` | { x: number, y: number } |  | With nodeId: where on the layer, from its top-left corner (default 0, 0). Without: the spot on the page's canvas, in canvas coordinates (default: the middle of the user's view). |
| `fileId` | string | yes | The file to operate on. |

## `reply_to_comment_thread`

_File-scoped_ · `openpaper reply-to-comment-thread`

OpenPaper extension. Reply in a comment thread, signed with your name: answer the user's question, or say how you addressed their feedback (then mark it resolved with set_comment_thread_status). Works on open and resolved threads.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `commentThreadId` | string | yes | Id of the comment thread. |
| `text` | string | yes | The reply. |
| `fileId` | string | yes | The file to operate on. |

## `undo`

_File-scoped · destructive_ · `openpaper undo`

OpenPaper extension. Undo your most recent change to this file, the way the user's Undo works for theirs. Only changes you made in this session are undone, newest first; the user's edits and other agents' are never touched. Call it again to step further back; redo brings a change back.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `fileId` | string | yes | The file to operate on. |

## `redo`

_File-scoped · destructive_ · `openpaper redo`

OpenPaper extension. Redo the change you last undid in this file with undo. Making a new change after an undo ends what can be redone.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `fileId` | string | yes | The file to operate on. |

## `get_version_history`

_File-scoped (fileId optional) · readOnly_ · `openpaper get-version-history`

OpenPaper extension. The design's version control: where its folder and repository are, the branch, uncommitted changes (in the design's terms, like Page “Home”), commits not pushed or not pulled yet, the branches, and the commits that changed the design, newest first (hash, message, author, date, pushed). Says tracked: false for a file that isn't under version control.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `limit` | integer |  | Most commits to list (default 20). |
| `skip` | integer |  | Newest commits to skip, to page back through history. |
| `fileId` | string |  | The file to operate on. Defaults to the file the user is viewing. |

## `start_version_control`

_File-scoped · destructive, consequential_ · `openpaper start-version-control`

OpenPaper extension. Put this design under version control: it is kept as a folder in a Git repository (rewritten a moment after each edit), and save_version commits it. Only do this when the user asks. Give exactly one of:
- folder: a folder on this computer. Inside a Git repository (a code project, say) the design joins that repository and its branches; anywhere else the folder becomes a new repository. The first version is committed; it is pushed only with push: true, when the repository has a remote.
- github: a GitHub repository, through an account signed in on this computer (GitHub CLI or Git's credential manager). Name an existing repository ("owner/name") or create one with newRepository (private unless private: false). The first version is committed and pushed.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `folder` | string |  | Absolute path of the folder to keep the design in. |
| `push` | boolean |  | With folder: also push the first version (default false). |
| `github` | { repository?: string, newRepository?: { name: string, private?: boolean }, account?: string, localFolder?: string, path?: string } |  | Keep the design in a GitHub repository. |
| `fileId` | string | yes | The file to operate on. |

## `save_version`

_File-scoped · destructive_ · `openpaper save-version`

OpenPaper extension. Commit the design as it is now, with a message saying what changed (like a Git commit message). Only the design's folder is committed, even in a code project. push: true also pushes the branch, which publishes it: do that only when the user asked. A warning says when the commit worked but the push didn't.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `message` | string | yes | What changed, e.g. "Add the pricing page". |
| `push` | boolean |  | Also push to the remote (default false). |
| `fileId` | string | yes | The file to operate on. |

## `sync_versions`

_File-scoped · destructive, consequential_ · `openpaper sync-versions`

OpenPaper extension. push sends this branch's commits to the remote (that publishes them: only when the user asks). pull brings in the remote's new commits on this branch and shows them on the canvas; it needs the design's changes committed first, and only fast-forwards (diverged branches are left for the user to merge).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `direction` | "push" \| "pull" | yes | "push" to send commits, "pull" to bring them in. |
| `fileId` | string | yes | The file to operate on. |

## `switch_branch`

_File-scoped · destructive, consequential_ · `openpaper switch-branch`

OpenPaper extension. Switch the design's repository to another branch and show that branch's version of the design. create: true makes a new branch from the current one and takes uncommitted changes along; switching to an existing branch needs them committed first. In a code project this switches the whole repository, code included, so only do it when the user asks. get_version_history lists the branches.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | Branch name. |
| `create` | boolean |  | Make a new branch with this name (default false). |
| `fileId` | string | yes | The file to operate on. |

## `restore_version`

_File-scoped · destructive, consequential_ · `openpaper restore-version`

OpenPaper extension. Put an earlier version of the design (a commit from get_version_history) back on the canvas, as one change the user can undo. It is not committed: save it with save_version to keep it. Or pass discardChanges: true to go back to the last commit, dropping every change not committed yet (comments included).

| Parameter | Type | Required | Description |
|---|---|---|---|
| `commit` | string |  | Hash of the commit to bring back (full or short). |
| `discardChanges` | boolean |  | Go back to the last commit instead. |
| `fileId` | string | yes | The file to operate on. |

## `stop_version_control`

_File-scoped · destructive_ · `openpaper stop-version-control`

OpenPaper extension. Stop keeping this design under version control. Its folder, the repository and its history stay as they are; OpenPaper just stops writing the design there. Only do this when the user asks.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `fileId` | string | yes | The file to operate on. |

## `open_design_folder`

_App-level_ · `openpaper open-design-folder`

OpenPaper extension. Open a design kept as a folder on this computer (the folder with an openpaper.json, e.g. in a cloned repository, or a code project with one design in it) as a file in OpenPaper, under version control from there. If it's open already, that file is returned. Then call open_file with the fileId.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | Absolute path of the design folder, or of the project it is in. |

## `list_live_sites`

_App-level · readOnly_ · `openpaper list-live-sites`

OpenPaper extension. List the live sites in OpenPaper: the user's own running web apps (dev servers) that they open in OpenPaper to point at elements and have its built-in agent change the code. Each has the URL it runs at, the project folder its code is in, and the editor URL that opens it. Most recently opened first.

## `add_live_site`

_App-level_ · `openpaper add-live-site`

OpenPaper extension. Add a live site: a web app the user runs locally (its dev server URL) and the project folder its code is in. It then appears on OpenPaper's home screen; the user opens it from there or with the returned editorUrl. The dev server doesn't need to be running yet. Adding the same URL and folder again returns the existing site.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `url` | string | yes | Where the site runs, e.g. "http://localhost:5173". |
| `folder` | string |  | Absolute path of the project folder. Omit it to find the folder the running dev server was started from. |
| `name` | string |  | Display name. Defaults to the project's package.json name or the folder's name. |

## `update_live_site`

_App-level · destructive_ · `openpaper update-live-site`

OpenPaper extension. Change a live site's URL, project folder or name. Pass only what changes.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `siteId` | string | yes | The site, from list_live_sites. |
| `url` | string |  | New URL. |
| `folder` | string |  | New project folder (absolute path). |
| `name` | string |  | New display name. |

## `remove_live_site`

_App-level · destructive_ · `openpaper remove-live-site`

OpenPaper extension. Take a live site out of OpenPaper, with the built-in agent's chat about it. The project folder, its files and the dev server are left as they are.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `siteId` | string | yes | The site, from list_live_sites. |

