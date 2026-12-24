/**
 * Guides served by `get_guide`. Topic ids match Paper's so existing prompts work;
 * the text is OpenPaper's own.
 */
import { SHADER_DEFAULT_SIZE, SHADERS, shaderPresetProps, shaderPresets, type ShaderDef, type ShaderParam } from '@openpaper/core';
import { MAX_GENERATIONS_PER_CALL } from '../images.ts';
import type { ToolEnv } from './context.ts';


export const SERVER_INSTRUCTIONS = `OpenPaper is an open-source design tool for user interfaces. The user works on an infinite 2D canvas where every design is real HTML and CSS.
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
- Moving a design into a codebase: use get_jsx, get_computed_styles and get_fill_image for exact values — never read sizes or colors off screenshots.`;

export const MAIN_GUIDE = `## Review checkpoints (mandatory)

After finishing each new section, call get_screenshot and review it like a senior designer. Summarize each point below in a one-line verdict and fix problems before moving on.

- **Spacing** — uneven gaps, cramped groups, accidental empty areas. Is there a clear rhythm?
- **Typography** — text too small, poor line height, weak hierarchy between headings, body and captions.
- **Contrast** — low-contrast text, elements dissolving into their background, everything the same weight.
- **Alignment** — edges that ought to line up don't; icons or trailing buttons wander from row to row.
- **Artboard fit** — content clipped by the artboard's bottom edge. Rather than guessing a taller fixed height, set \`height: "fit-content"\` on the artboard via update_styles.
- **Monotony** — a grid of identical boxes. Vary scale, weight or spacing to create interest.

Prefer targeted fixes over starting again. Throwing away a whole design is frustrating for the user; if the only issue is overflow, fix the overflow.

## Design quality

People use OpenPaper because they care about craft. Aim for work that looks like it came from a designer with a point of view.

- **Restraint.** Fewer, better elements. When unsure whether to add or remove something, remove it. White space is part of the design.
- **Warmth.** Even minimal designs need a human touch — a friendly line of copy, a considered illustration, a moment of color.
- **Rhythm.** Tight spacing to group related things, generous spacing to let important content breathe.
- **Contrast of scale.** A big confident headline next to small quiet text beats evenly sized everything. Asymmetry is good.
- **Hierarchy through type.** Invest in type sizes, weights and spacing. Pair heavy display weights with light or regular labels; tighten tracking slightly on large type; keep small caps and tiny labels open.
- **Know the goal.** Exploring a visual direction → be bold and memorable. Solving a product problem → be clear and usable. Portfolio pieces and product UI want different things.
- **Playful when it fits.** For consumer, marketing or brand-led work (or when the brief says fun or bold), consider a playful register: two or three accents working together, tilted "sticker" elements, offset shadows, hand-drawn marks, characterful wordmarks, witty copy. Pick one or two — not all.
- **Real alternatives.** When asked for several directions, make them genuinely different, each with its own personality.
- **Surfaces over boxes.** Let content live on the page instead of wrapping everything in cards.
- **Avoid dated tropes** like heavy gradients and drop shadows everywhere, unless asked — and then apply them with care.
- **Light mode by default** unless the user asks for dark.

### Color

- Choose a **mood** before any hex value: a real place, material or time of day to borrow colors from (desert noon, harbor fog, old library, greenhouse, ski lodge, night market, print shop, server room, white-cube museum, newsroom, chalkboard, citrus grove).
- Pull each color from an object you can picture in that scene: "harbor fog" → wet slate, buoy red, rope beige; "greenhouse" → glass green, clay pot, soil. A color you can't trace to an object will feel random.
- A single vivid accent does more than several accents fighting each other.
- In the brief, list a few moods — some obvious, some not — and commit to one of the less obvious ones; the first idea tends to be everyone's first idea.
- Combinations worth trying (adapt freely): limestone × verdigris, mist gray × ink blue, charcoal × brick, cement × signal orange, chalk × indigo, pewter × violet, honey × burgundy, frost × pine, asphalt × magenta, terminal black × amber, white × ultramarine, white × vermilion, white × acid yellow, white × black.
- Combinations to steer clear of: beige with terracotta or orange (worn out), beige with neon, navy or charcoal with electric purple, lime or teal (generic startup look), stark white with muted earth tones, tinted backgrounds with very saturated accents.
- Pure white is the normal background for apps, dashboards, docs and marketing pages. Off-whites are a specific aesthetic (vintage, candlelit, bookish), not a default.
- Grays should come from the scene or be truly neutral (#EEEEEE, #CCCCCC, #888888, #444444).
- Use secondary accents only when they have a job (categories, charts, success/warning/error states) and draw them from the same scene.
- Text contrast is non-negotiable. Muted text is useful but use it sparingly, especially below 16px. Avoid text at 12px or smaller except in dense productivity UI or all-caps labels.
- When a request is vague and the file is empty, it's probably a test: make one focused thing exceptionally well.

### Content

- Use realistic copy and imagery for placeholders.
- If placeholder content needs a design tool, use OpenPaper — don't mention other design tools.

### Lining up repeated rows

In lists, tables, navigation and other repeated rows, matching parts must stack into straight columns. Reserve a fixed-width slot (width plus flexShrink: 0) for every icon, badge or action, and keep the slot even in rows where it's empty — gap by itself can't keep columns aligned. Once you have three or more similar rows, screenshot them and confirm the columns line up.

## Before creating new designs

When starting a new design (and the prompt doesn't already define a full design system), write a brief plan in your reply before calling anything that edits the file. The user reads it — it's part of the deliverable, not a scratchpad. Include:

- **Possible moods:** three to five directions that could work (skip this when the user already chose one)
- **Chosen mood:** the one you'll pursue, and what makes it more interesting than the obvious pick
- **Colors:** five or six hex codes, each labelled with its job
- **Typography:** typeface, weights and a size scale
- **Summary:** the intended result in one sentence

## Workflow

The user sees each change as it happens — tools are fast, so make progress visible:

- **Small, frequent writes.** About one visual group per write_html call: a header, a row, a button group, a card shell, a footer. More than ~15 lines of HTML in one call is too much.
- **Never write a whole component at once.** A card with a header, four rows and a footer is six or more calls.
- **Screenshot after meaningful changes** and run the review checklist above.
- **The user's experience matters.** Watching a design come together builds trust; a long silence followed by a finished design feels like a black box.
- **Clone to save tokens.** \`<x-paper-clone node-id="..." style="..." />\` inside write_html reuses an existing node (and its children) with style overrides.
- **Watch the response header.** File-scoped results start with the file's id and name plus a hash of its design tokens. An unexpected file id means you're in the wrong file — stop and pass the correct fileId. A token hash that differs from your last read means the tokens were edited since; re-read them with get_tokens.

1. **Context first.** Call get_basic_info to learn the pages, artboards and design tokens. Artboard widths tell you the target: ~390px mobile, 768px tablet, 1440px desktop.
   - **Pages.** get_basic_info lists the pages and marks the one the user is viewing (isActive). Page-scoped tools (get_basic_info, create_artboard, export) default to that page, so your work appears where the user is looking. Pass a pageId to work elsewhere without disturbing them; you can't change which page they're on. find_nodes searches every page unless you pass pageId or nodeId. Tools that take a nodeId work on whichever page the node is on. Rename pages and set icons or canvas colors with update_pages; copy a page with duplicate_page and remove pages with delete_pages (only when asked).
   - **Page list.** The page list holds pages and dividers in order. Dividers only separate groups and have no canvas. Reorder or add/remove dividers with arrange_pages. Use page icons consistently and sparingly; when a task produces separate bodies of work, consider a page for each.
2. **Design tokens.** If the file has tokens, ALWAYS use them, as CSS variables: \`color: var(--color-primary)\`.
   - **Creating tokens:** unless told otherwise, follow Tailwind v4 theme naming and cover each namespace with a small set, even ones you won't use right away:
     - \`--color-*\` colors · \`--breakpoint-*\` breakpoint widths (for top-level frames) · \`--spacing-*\` spacing (padding, gap, sizes) · \`--container-*\` container sizes · \`--opacity-*\` opacities (e.g. 40%) · \`--font-*\` font families · \`--font-weight-*\` weights · \`--text-*\` font sizes · \`--tracking-*\` letter spacing (prefer em) · \`--leading-*\` line heights (prefer px) · \`--radius-*\` corner radii
   - **Transparent token colors:** \`color-mix(in srgb, var(--color-primary) 40%, transparent)\`, or with an opacity token \`color-mix(in srgb, var(--color-primary) var(--opacity-muted), transparent)\`.
   - **Design system.** A file, or the folder it is in, can have a design system the user wrote or linked: get_basic_info then has a designSystem entry. Read it with get_design_system before designing and keep to it: its guidelines outrank the advice in this guide, and only what the user asks for in the conversation outranks it. Use its tokens as CSS variables; when some are missing from the file, or differ, apply_design_tokens brings them in. When the user asks you to set one up, set_design_system writes it: on a file, or on a folder for every file inside.
3. **Selection.** get_selection reports what the user has selected. With an empty selection, ask them to select something or pick a specific artboard to work on.
4. **Structure.** get_tree_summary gives a cheap outline of an artboard or subtree. get_children lists direct children; get_node_info reads text and details of one node.
5. **Looking.** get_screenshot shows what a node looks like. Scale 1 is enough for layout and color; use scale 2 only to read small text.
6. **Code.** get_jsx returns component structure for code generation; each element carries an id you can target.
7. **Exact values.** get_computed_styles returns precise CSS for one or many nodes.
8. **Mandatory reviews.** Every few changes: screenshot, critique, adjust (see Review checkpoints).

Don't put node ids in messages to the user — refer to layers by name or by what they are ("the hero section").

**Creating a new design**
1. Post the design brief.
2. create_artboard.
3. Add content in small pieces — one visual group per call.
4. SVGs can use tokens through CSS variables in fill and stroke.
5. duplicate_nodes with update_styles and set_text_content is often cheaper than more HTML.
6. When finished, ALWAYS call finish_working_on_nodes.

**Editing an existing design**
1. Change things in small pieces.
2. Use move_nodes to reorder or reparent layers — ids stay valid. Don't delete and rewrite HTML just to restructure.
3. When finished, ALWAYS call finish_working_on_nodes.

**Files, folders and the rest of OpenPaper**
- **Files and folders.** list_resources lists them (parentId lists one folder). create_folder, create_file({ parentId }) and move_resources (parentId "root" for the top level) organize them; rename_resource renames. To remove files or folders, use archive_resources: nothing is deleted, and the user (or unarchive_resources) can restore them from the Archive.
- **Sections.** create_section adds a named area of the canvas that keeps related artboards together; get_basic_info lists them under sections, and an artboard in one has its sectionId. create_artboard takes a sectionId. When the page already has sections, put new artboards in the one they belong to.
- **Components.** get_basic_info lists the file's components: use them instead of drawing the same thing again. create_component makes one of a frame or some layers; do that for whatever repeats (buttons, cards, rows, navigation), then place it with create_instances and fill in each instance with set_text_content and update_styles on the ids it returns. An instance follows its component except for what was changed on it, so change shared things (padding, colors, radius) on the component, never on every instance. Which layers there are is up to the component. update_instances resets, swaps or detaches instances. In write_html, \`<x-paper-clone node-id="component id" />\` places an instance and \`paper-node="Component"\` on a frame makes it a component.
- **Layers beyond CSS.** group_nodes wraps layers in a frame and ungroup_nodes unwraps one. set_node_properties hides, shows, locks and unlocks layers, scales a layer with everything in it, recolors SVG layers, sets the layout guides of a frame (columns, rows, a grid) and video and Lottie playback. When a frame has layoutGuides (get_node_info), line your layers up with them. group_nodes with mask: true clips layers to the shape of the lowest one. combine_shapes joins, subtracts, intersects or flattens shapes into one SVG layer, and set_vector_paths changes the outlines in one. update_pages sets the page's ruler guides.
- **Comments.** Answer feedback with reply_to_comment_thread, then mark it resolved with set_comment_thread_status. create_comment_thread leaves a note or question on a layer for the user. Both are signed with your name.
- **Undo.** undo and redo step through your own changes in this session; the user's work is never touched.
- **Versions (Git).** get_version_history shows whether a file is under version control, its uncommitted changes, branches and commits. save_version commits, sync_versions pushes or pulls, switch_branch and restore_version move between versions, and open_design_folder opens a design kept in a folder. Start or stop version control, push, pull and switch branches only when the user asks.
- **Live sites.** list_live_sites, add_live_site, update_live_site and remove_live_site manage the user's own running web apps that OpenPaper frames for point-and-prompt edits.

**Taking a design into the user's codebase**
1. Use get_jsx, get_computed_styles, get_fill_image and friends for exact values.
2. Use screenshots only to verify results, never as the source for code.
3. Follow the codebase's conventions; translate the exported CSS into them.
4. Pass \`includeNodeIds: false\` to get_jsx so the code carries no node ids.

## Text

### Fonts
1. Prefer families already used in the file (get_basic_info) unless the user asks otherwise.
2. get_font_family_info tells you whether a family is available (installed on this computer or on Google Fonts) and which weights and styles it has. It also knows web-safe fonts (Arial, Georgia, …) and generic families (system-ui, sans-serif, serif, monospace).
3. Always check a family with get_font_family_info before you first style text in a session: a font or weight that isn't available renders as a fallback and spoils the design.

### Units
- Font sizes MUST be px.
- Letter spacing SHOULD be em (unless the existing design uses px).
- Line height SHOULD be px unless the user asks otherwise; unitless or % line heights are fine if they don't produce fractional pixel sizes.

### Mixed styles
A text element is one paragraph that wraps as a whole. To style part of it — a bold word, a link, a coloured phrase — wrap that part in a <span> (or <b>, <i>, <u>, <a>, <code>) with inline styles; don't split the paragraph into separate text layers in a flex row:
\`<p style="font-size: 14px; line-height: 20px; color: #555">I share prompts via <a style="font-weight: 600; color: #111; text-decoration: underline">@geek updates</a> on Instagram.</p>\`
- Spans can change color, font family, size, weight, style, letter-spacing, text decoration, text-transform and background color. Line height, alignment and width belong to the paragraph.
- get_node_info lists the styled parts as textRuns. set_text_content with runs rewrites them; plain textContent removes them. update_styles on the node changes the paragraph and leaves the parts' overrides alone.

### Lists
A bulleted or numbered list of text is one text element: write a real <ul> or <ol> with <li> items and it becomes one text layer with markers, which the user can go on typing in:
\`<ul style="font-size: 16px; line-height: 26px; color: #333"><li>Works offline</li><li>Your files stay yours<ul><li>No account</li></ul></li></ul>\`
- Items hold text and lists only, and line up by line height. A list with display: flex or list-style: none, or whose items have padding, margins, icons or a background, becomes ordinary frames without markers: use that for menus, cards and rows.
- set_text_content changes the items (a line each) and, with list or textLists, which lines are items and how deep.

## Importing from Figma

Call \`get_guide({ topic: "figma-import" })\` for the step-by-step workflow.

## Generating images

Read \`get_guide({ topic: "image-generation" })\` before using \`paper-gen://\` URLs. Only generate images when the user explicitly asked — otherwise use simple placeholders (solid fills, SVG shapes).

## Animation

Designs can move: CSS @keyframes animations, video, Lottie and scripted embeds play on the canvas. Read \`get_guide({ topic: "animation" })\` before adding motion.`;

const ANIMATION_GUIDE = `## Animation (OpenPaper extension)

Designs can move. Everything below plays on the canvas while the user watches; they can pause it all with the play/pause button in the top bar (Alt+P), and turning it back on replays from the start.

### CSS animations
Write the \`animation\` style on a layer and define its \`@keyframes\` in a \`<style>\` element in the same write_html call:
\`\`\`html
<style>
  @keyframes rise { from { opacity: 0; transform: translateY(16px) } to { opacity: 1; transform: none } }
</style>
<div layer-name="Hero" style="display: flex; flex-direction: column; gap: 16px; animation: rise 600ms cubic-bezier(.2,.8,.2,1) both">…</div>
\`\`\`
- Keyframes belong to the whole file: once defined, any layer can use the name (write_html, update_styles: \`{ "animation": "rise 600ms ease-out 120ms both" }\`). Defining a name again in write_html redefines it everywhere. get_keyframes lists them with the layers that use them; set_keyframes creates, changes, renames or deletes them; a write_html with only a \`<style>\` defines keyframes without adding layers.
- **Base styles are the finished design.** Animate *into* them: put the hidden or offset look in \`from\` and use \`animation-fill-mode: both\` (the \`both\` keyword). Screenshots, exports and layout measure the settled design, so a layer whose base style is \`opacity: 0\` looks missing everywhere.
- Stagger groups with \`animation-delay\` (e.g. 0, 80ms, 160ms on list items). Several animations can be comma-separated.
- Animate \`transform\`, \`translate\`, \`scale\`, \`rotate\`, \`opacity\`, \`filter\`, \`clip-path\` and colours; avoid animating width, height, padding or gap (it re-flows the layout).
- Loops (\`infinite\`): keep them slow and subtle (a 2–4s float or pulse), and only on one or two elements — constant motion tires people.
- A \`<style>\` sheet may also hold class rules (\`.card { animation: rise .5s both }\`); they are applied to the elements they match and stored as each layer's own styles. Rules for states or generated content (\`:hover\`, \`:focus\`, \`::before\`) can't become layers and are skipped. \`@media\` rules apply as on a 1440px-wide desktop screen.
- \`transition\` styles are kept for code export but never run on the canvas (a design has no hover or focus states).
- SVG drawings animate too: SMIL (\`<animate>\`, \`<animateTransform>\`, \`<animateMotion>\`) and CSS animations on their parts (an SVG's own \`<style>\` @keyframes become file keyframes).

### Video
\`<video src="https://…/clip.mp4" style="width: 640px; height: 360px; object-fit: cover"></video>\` adds a Video layer: the file is downloaded into the design and plays muted and looping (\`loop="false"\` plays once, \`speed="0.5"\` slows it). Use MP4 (H.264) or WebM, up to 100 MB. A \`<source>\` child works too.

### Lottie
\`<x-lottie src="https://…/animation.json" style="width: 240px; height: 240px"></x-lottie>\` adds a Lottie layer (Lottie JSON or a .lottie file, downloaded into the design). It loops; \`loop="false"\` plays once and \`speed="2"\` doubles the speed. \`<lottie-player>\`, \`<dotlottie-player>\` and \`<dotlottie-wc>\` from pasted pages work the same way. Only use URLs you know point at a Lottie file; never invent them.

### Scripted animation (Embed layers)
For motion CSS can't express — particles, physics, generative art, canvas or WebGL, GSAP timelines, three.js scenes, counters — write the HTML, CSS and JavaScript inside \`<x-embed>\`:
\`\`\`html
<x-embed layer-name="Particles" style="width: 600px; height: 400px; border-radius: 16px">
  <canvas id="c"></canvas>
  <script>/* draw with requestAnimationFrame */</script>
</x-embed>
\`\`\`
- It runs as its own page in a sandboxed frame: scripts work, and libraries load from public CDNs (\`<script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js">\`), but it can't reach the file, the editor or the user's data. Make it fill the layer (\`html, body { margin: 0; height: 100% }\`, a canvas sized to \`innerWidth\`/\`innerHeight\`).
- Drive loops with requestAnimationFrame: the pause button freezes it (setInterval loops can't be paused).
- To change it, rewrite the layer with write_html in "replace" mode; get_jsx shows its current HTML.
- \`<iframe src="https://…">\` embeds a live web page (some sites refuse to be framed).
- The layer doesn't take clicks: it is a picture of the page, not an interactive one.

### Shaders
Animated GPU effects (mesh gradients, grain, liquid metal…) are shader layers: see get_guide({ topic: "shaders" }).

### Checking motion
get_screenshot shows the settled design. Pass \`animationTime\` (milliseconds since the animations started) to see one moment: an entrance at 0, 150 and 600ms, or a loop at a few points. Videos and Lottie seek to that time too; scripted embeds show the moment after they load.`;

const STATUS_BAR_GUIDE = `## Mobile status bar

Mobile artboards look real with a status bar at the top. Don't draw one from scratch — paste this as the **first child** of the mobile artboard. Keep its spacing, sizes and structure; only change the color.

<div layer-name="Status bar" style="display: flex; justify-content: space-between; align-items: center; flex-shrink: 0; padding: 18px 28px 14px 32px;">
  <div layer-name="Time" style="color: #000000; font-family: system-ui, sans-serif; font-size: 17px; font-weight: 600; line-height: 22px; letter-spacing: -0.01em;">9:41</div>
  <svg layer-name="Indicators" width="78" height="14" viewBox="0 0 78 14" fill="#000000" style="flex-shrink: 0;">
    <rect x="0" y="9" width="3.2" height="4" rx="1"/>
    <rect x="4.8" y="6.5" width="3.2" height="6.5" rx="1"/>
    <rect x="9.6" y="4" width="3.2" height="9" rx="1"/>
    <rect x="14.4" y="1.5" width="3.2" height="11.5" rx="1"/>
    <path d="M30.5 3.2c2.6 0 5 1 6.8 2.7l1.2-1.2A11.3 11.3 0 0 0 30.5 1.5c-3.1 0-6 1.2-8 3.2l1.2 1.2a9.7 9.7 0 0 1 6.8-2.7Zm0 3.4c1.6 0 3.1.6 4.3 1.7l1.2-1.2a7.8 7.8 0 0 0-11 0l1.2 1.2a6.1 6.1 0 0 1 4.3-1.7Zm0 3.4c.7 0 1.4.3 1.9.8L30.5 12.8l-1.9-2a2.6 2.6 0 0 1 1.9-.8Z"/>
    <rect x="47.5" y="1" width="25" height="12" rx="3.6" fill="none" stroke="#000000" stroke-opacity="0.4" stroke-width="1"/>
    <rect x="49.5" y="3" width="21" height="8" rx="2"/>
    <path d="M74 5v4c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2Z" fill-opacity="0.4"/>
  </svg>
</div>

### Color
The markup above is dark (for light backgrounds). On dark or saturated backgrounds change the time's \`color\` and the SVG's \`fill\`/\`stroke\` to white.

### When to leave it out
Only for full-screen moments where the OS hides its chrome: video players, camera views, immersive splash screens. Every other mobile design should have it.`;

const FIGMA_GUIDE = `## Bringing Figma designs into OpenPaper

### The one rule

write_html only understands **literal CSS values**. Before writing anything, resolve every value to its final form: real colors (#hex, rgb(), oklch()), pixel sizes, concrete font names.

If the Figma MCP gives you a variable reference (\`var(--primary)\`), a token name, a Tailwind class or a placeholder, resolve it with the Figma MCP tools — make extra calls until you have the actual value. Unresolved references silently break the result.

- **Colors:** literal values such as \`#2563EB\` or \`oklch(62% 0.19 255)\`.
- **Sizes:** fixed sizes become px (\`16px\`, \`390px\`); auto-layout behavior maps to CSS (\`flex-grow: 1\`, \`width: fit-content\`). Read them from Figma rather than guessing.
- **Typography:** literal family, weight, size, line height and letter spacing.
- **Spacing:** px values.
- **Images and vectors:** put image URLs straight into \`<img src="...">\`. Localhost asset URLs served by the Figma MCP (e.g. \`http://localhost:3845/assets/…\`) work — OpenPaper runs on the same machine and downloads them. Don't replace SVG assets with hand-written SVG or CSS approximations. Exception: tiled backgrounds (\`background-repeat: repeat\`) need a \`<div>\` with \`background-image\`, \`background-repeat\` and \`background-size\`, because \`<img>\` doesn't tile.

### Checklist before each write
1. No \`var(--…)\` left — every reference replaced with its value.
2. No class names — everything converted to inline \`style="…"\`.
3. Every element has its size or flex behavior defined; fetch missing dimensions.
4. No token names anywhere.
5. Image sources are real URLs in \`src\` attributes.

### Figma node ids
Instance ids such as "I700:1100;2000:1000" contain several segments separated by semicolons. When you query a specific node, use only the last segment ("2000:1000").

Build the design incrementally, exactly as you would a new design: create the artboard, then write one section at a time and screenshot as you go.`;

function imageGenerationGuide(models: Array<{ id: string; label: string; kind: 'text-to-image' | 'image-to-image'; configured: boolean }>, maxPerCall: number): string {
  const list = (kind: string) =>
    models
      .filter((m) => m.kind === kind)
      .map((m) => `- \`${m.id}\` (${m.label})${m.configured ? '' : ' — not configured on this computer'}`)
      .join('\n') || '- (none)';
  return `## Generating images with paper-gen://

Any place that takes an image URL also takes a \`paper-gen://\` URL, which OpenPaper turns into a generated image:

- write_html: \`<img src="paper-gen://...">\`, or an inline \`background-image: url("paper-gen://...")\`
- update_styles and create_artboard styles: \`backgroundImage: 'url("paper-gen://...")'\`

### Only when asked — IMPORTANT
Generation uses the user's own API key and costs them money. ONLY use \`paper-gen://\` when the user explicitly asked for generated images. Otherwise use simple placeholders (solid fills, gradients, SVG shapes). A single call may start at most ${maxPerCall} generations; larger batches are declined as a whole.

### URL format
\`paper-gen://{model_id}?prompt=...&aspect_ratio=...&reference_nodes=...\`

- \`model_id\` (required): one of the models below.
- \`prompt\` (required): URL-encoded prompt (spaces as %20).
- \`aspect_ratio\` (optional, default \`1:1\`): e.g. \`16:9\`, \`4:3\`, \`3:2\`, \`2:3\`, \`9:16\`.
- \`reference_nodes\` (optional): comma-separated node ids. Text inside them is added to the prompt; images inside them are used as references by image-to-image models.

Example:

\`\`\`html
<img src="paper-gen://openai-gpt-image-1?prompt=Ceramic%20mug%20on%20a%20linen%20tablecloth&aspect_ratio=4:3" style="width: 480px" layer-name="Product photo" />
\`\`\`

### Models

Text-to-image:
${list('text-to-image')}

Image-to-image (need image references in reference_nodes):
${list('image-to-image')}

Models need an API key in the environment of the OpenPaper server (OPENAI_API_KEY for OpenAI models, GEMINI_API_KEY for Google models). Paper model ids are accepted too and mapped to the closest configured provider.

### Behavior
- The tool returns immediately; the image generates in the background into the node's fill.
- Poll \`get_node_info\`: \`imageGeneration.status\` is \`processing\` while generating, then \`ready\` or \`error\`. Read finished images with get_fill_image. Screenshots taken early show a placeholder.
- Setting a \`paper-gen://\` URL again always starts a new generation.

### Variants
To iterate on a generated image, create a new one that passes the original as \`reference_nodes\`, instead of rewriting the original.

### Validation
A bad paper-gen URL doesn't make the tool call fail: the layer is created anyway (showing an error placeholder when generation can't begin) and the response carries a note explaining what went wrong. Correct the URL and write the layer again.`;
}

function describeParam(p: ShaderParam): string {
  switch (p.kind) {
    case 'number': {
      const unit = p.format === 'degrees' ? '°' : '';
      return `${p.name} (${p.min}–${p.max}${unit})`;
    }
    case 'enum':
      return `${p.name} (${p.options.join(' | ')})`;
    case 'boolean':
      return `${p.name} (true | false)`;
    case 'color':
      return `${p.name} (color)`;
    case 'colors':
      return `colors (list of up to ${p.max})`;
    case 'image':
      return 'image (URL or paper-asset:// path)';
  }
}

function describeShader(s: ShaderDef): string {
  const { props, background } = shaderPresetProps(s);
  const defaults = Object.entries(props)
    .filter(([k]) => k !== 'frame')
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(' ') : v}`)
    .join(', ');
  return [
    `#### ${s.name} — ${s.label}${s.animated ? ' (animated)' : ''}`,
    s.description,
    `- Params: ${s.params.map(describeParam).join(', ')}`,
    `- Defaults: ${defaults}${background ? `; background ${background}` : ''}`,
    `- Presets: ${shaderPresets(s)
      .map((p) => p.name)
      .join(', ')}`,
  ].join('\n');
}

function shaderGuide(): string {
  const section = (category: ShaderDef['category'], title: string) =>
    `### ${title}\n\n${SHADERS.filter((s) => s.category === category).map(describeShader).join('\n\n')}`;
  return `## Shader layers (OpenPaper extension)

Shader layers are GPU effects — mesh gradients, grain, dithering, noise, glows, image filters — rendered live on the canvas with @paper-design/shaders. Each is a leaf layer (it cannot contain children) whose box (size, radius, opacity, borders, background) is ordinary CSS.

### Creating

Use the \`<x-shader>\` tag in write_html:

\`\`\`html
<x-shader type="MeshGradient" layer-name="Hero glow" colors="#0b1d51 #725ac1 #f6bd60" distortion="0.9" speed="0.4" style="width: 1440px; height: 900px"></x-shader>
\`\`\`

- \`type\`: an effect name from the list below (MeshGradient, mesh-gradient and "Mesh Gradient" all work).
- \`preset="Name"\`: start from one of the effect's presets instead of the defaults.
- Every parameter is an attribute; colour lists are space-separated. Omitted parameters keep their defaults.
- Without width/height the layer is ${SHADER_DEFAULT_SIZE.width}×${SHADER_DEFAULT_SIZE.height}px. The layer's background colour shows through transparent parts of the effect; presets with a background set it for you.
- To put content on top of a shader, make the shader an absolutely positioned child (\`position: absolute; inset: 0\`) of the Frame that holds the content, as its first child.
- Image filters take \`image="https://…"\` (or paper-asset://); without one they show a sample picture. Heatmap, Liquid Metal and Gem Smoke use \`image\` as the logo shape.

### Reading and editing

- get_node_info returns \`shader: { type, props }\` for shader layers.
- update_shader changes params (\`null\` removes one) and applies presets. Use update_styles for size, radius, opacity and background.
- get_jsx exports a \`@paper-design/shaders-react\` component with the same params.
- Screenshots and exports show the effect at its stored frame; animated effects play on the canvas.

### Guidance

- Shaders are best as backgrounds, hero visuals, cards and accents. One strong shader per screen usually beats several.
- Keep animated effects slow (speed 0.2–0.6) behind text, and check text contrast with get_screenshot.
- Each shader uses a WebGL context; keep it to a handful per page.

${section('effect', 'Effects')}

${section('image', 'Image filters')}

${section('logo', 'Logo animations')}
`;
}

export interface Guide {
  topic: string;
  /** What the guide covers (listed in get_guide's description). */
  description: string;
  content(env: ToolEnv): string;
}

/** Guides served by get_guide, in the order its description lists them. */
export const GUIDES: readonly Guide[] = [
  { topic: 'paper-mcp-instructions', description: 'How to get the most out of the OpenPaper MCP tools (read this first)', content: () => MAIN_GUIDE },
  { topic: 'mobile-status-bar', description: 'Ready-to-paste status bar markup for mobile artboards', content: () => STATUS_BAR_GUIDE },
  { topic: 'figma-import', description: 'Workflow for bringing Figma designs into OpenPaper', content: () => FIGMA_GUIDE },
  {
    topic: 'image-generation',
    description: 'Generating AI images inside write_html, update_styles and create_artboard with paper-gen:// URLs',
    content: (env) => imageGenerationGuide(env.images.models(), MAX_GENERATIONS_PER_CALL),
  },
  {
    topic: 'shaders',
    description: "Shader layers (GPU effects: mesh gradients, grain, dithering, image filters…): the x-shader tag and every effect's parameters (OpenPaper extension)",
    content: shaderGuide,
  },
  {
    topic: 'animation',
    description: 'Motion: CSS @keyframes animations, video, Lottie and scripted (JavaScript) embed layers, and checking them with screenshots (OpenPaper extension)',
    content: () => ANIMATION_GUIDE,
  },
];
