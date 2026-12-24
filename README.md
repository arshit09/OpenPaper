<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo/openpaper-horizontal-dark.svg">
    <img alt="OpenPaper" src="docs/brand/logo/openpaper-horizontal.svg" width="320">
  </picture>
</h1>

**An open-source, AI-first design canvas where every design is real HTML and CSS — with a Paper-compatible MCP server so Claude Code, Cursor, Codex and any MCP client can design alongside you, live.**

![An agent designing a landing page in OpenPaper](docs/images/agent-designing.png)

OpenPaper is a local-first design tool. You draw frames, shapes, text and freehand sketches on an infinite canvas; AI agents connect over MCP and write HTML straight onto the same canvas while you watch. Because designs *are* HTML/CSS, what you see is exactly what ships: agents can read designs back as JSX/Tailwind and move them into your codebase without translation.

It speaks the same MCP tool set as [Paper](https://paper.design) — the same names, parameters and response shapes — so prompts and workflows written for Paper work with OpenPaper unchanged. OpenPaper's own tools cover the rest of the app (shaders, animations, pages, layer groups, comments, undo, Git versions and live sites), so an agent can do anything you can. Everything runs on your machine; files are plain JSON in `~/.openpaper`.

> OpenPaper is an independent open-source project. It is not affiliated with or endorsed by Paper (Lost Coast Labs, Inc.).

## Features

**Canvas**
- Infinite canvas with pan/zoom; artboards are real DOM rendered with the exact CSS you'll ship
- Tools: Move, Scale, Hand, Frame (artboards & frames, with sizes for phones, desktops, print and social), Rectangle, Ellipse, Line, Arrow, Polygon, Star, Text, Pencil (freehand → SVG), Pen (curves), Image, Comment, and sections that keep artboards together
- **Components**: make one of any frame, drop copies in from the Components panel, and every copy follows it. What you change in a copy stays; swap it, reset it or detach it
- Combine shapes (union, subtract, intersect, exclude, flatten) and edit the points and curves of any vector
- Bulleted and numbered lists in text, as real `<ul>` and `<ol>`
- Selection that respects depth (click / ⌘-click deep select / double-click to drill in), marquee, resize, rotate and corner radius handles for one layer or several, drag to move, reorder flex children or drop into another frame
- Snapping to other layers, equal gaps and guides; rulers, layout guides (columns, rows, grids), pixel grid and an outline view
- Quick actions (`Ctrl+P`), right-click menus, find and replace, batch rename, select matching or similar layers, tidy up, repeat in a grid, masks, focus mode
- Present artboards full screen (`Ctrl+Enter`)
- Freeform frames (absolute children) or flex layout (column / row / wrap) with gap, padding and alignment
- Layers panel with drag & drop, rename, hide/lock; pages with dividers
- Inspector for size modes (fixed / hug / fill), layout, fills, borders, radius, shadows, typography (all Google Fonts + local fonts) and a raw CSS editor
- Design tokens (CSS variables) used live across the file
- Comments pinned to layers, threads, resolve/reopen
- **Shaders**: 30 live GPU effects — mesh and grain gradients, dithering, noise, metaballs, god rays, liquid metal, halftone and other image filters — as layers with presets and full controls (`S`)
- **Animation**: CSS `@keyframes` animations, video, Lottie and scripted (JavaScript) embeds play on the canvas; pasted pages keep their `<style>` rules and animations. One button in the top bar pauses everything (`Alt+P`)
- **Paste from Figma**: copy layers in Figma and paste them onto the canvas as editable frames, text, shapes and vectors (auto layout, components, gradients, effects and images included)
- **Version control**: keep a design as a folder in a Git repository from the right panel (a GitHub repository of yours, a new one, one on this computer, or your code project's, where it goes along with the code), commit and push, branch off, and open any earlier version on the canvas or in a new tab. Uses the GitHub login already on your computer
- Copy/paste as clean HTML (paste HTML from any AI chat straight onto the canvas), drag-and-drop images, videos and Lottie files
- Export PNG / JPG / WebP / SVG / PDF; live JSX & Tailwind code panel
- Undo/redo covers agent changes too: `Ctrl+Z` steps back through your edits and the agents' edits, newest first, and the Agents panel undoes one agent's last change

**AI / MCP**
- Built-in design agent: type *"Ask AI to design…"* at the bottom of the canvas and Claude designs on the canvas while you watch (on your Claude Code sign-in or an Anthropic API key; Codex and Antigravity work too, and can generate images)
- Point and ask: select a layer and the agent button appears beside it (`Ctrl+K`), so a request changes exactly that layer
- Live sites: open the site you're building from its dev server, click any element, and Claude Code edits your project's code while the page reloads in place
- Voice input: talk to the agent instead of typing. Speech is transcribed on your computer (NVIDIA Parakeet, a one-time 661 MB download), never in the cloud
- Paper-compatible MCP server: Streamable HTTP at `http://127.0.0.1:29880/mcp` **and** stdio via `openpaper mcp` (auto-starts the app)
- Every MCP tool is also a command (`openpaper get-screenshot …`), for scripts and agents that only have a shell
- Agents see the canvas: `get_screenshot` renders through headless Chrome/Edge — pixel-identical to the editor
- `get_jsx` uses Tailwind CSS v4's own canonicalizer for idiomatic utility classes
- Live presence: working indicators on the artboards an agent touches, write/edit highlights, an activity feed of every tool call
- Live build preview: you watch an agent's work being built. The agent's cursor draws each new layer by hand, in tree order: it traces the outline (or an SVG's own paths, which draw themselves under it) and the layer fills in from where the pen closed it, while text types in a character at a time. Style changes tween and deletions fade. Only the playback is animated: tool calls still apply instantly, and reduced motion is respected
- Built-in guides (`get_guide`) that teach agents to design incrementally, review their work and use tokens
- `paper-gen://` image generation with your own OpenAI or Gemini key
- Agents can create and tune shader layers too (`<x-shader>` in `write_html`, `update_shader`, the `shaders` guide)
- Agents animate designs: `@keyframes` in `write_html`, `get_keyframes` / `set_keyframes`, `<video>`, `<x-lottie>` and `<x-embed>` layers, and `get_screenshot` at any moment of an animation (the `animation` guide)
- One-click setup for Claude Code, Claude Desktop, Cursor, VS Code, Codex, Windsurf, Gemini CLI, Antigravity, OpenCode and GitHub Copilot CLI

## Quick start

### Windows: the desktop app

Download **[OpenPaper-Setup.exe](https://github.com/arshit09/OpenPaper/releases/latest/download/OpenPaper-Setup.exe)** (4 MB) and run it. It
downloads OpenPaper (50 MB), installs it for your account with no admin prompt, and adds it to the Start menu and your desktop. Node.js comes
with it, and the app runs in its own window.

- **Settings** (the gear on the home screen) connects Claude Code, Cursor and the others in one click, and disconnects them.
- Closing the window keeps OpenPaper running in the tray for your agents; **Quit OpenPaper** in the tray stops it.
- OpenPaper checks GitHub for a new version when it opens and every six hours. When one is out, **Update available** appears at the top right of the window: it downloads while you keep working, then **Restart to update** installs it and opens OpenPaper again. While it's in the tray, a Windows notification tells you instead. Running the installer again also updates in place.
- To uninstall, open Settings → Apps → OpenPaper (your designs stay unless you choose to delete them).
- The installer isn't code-signed yet: if Windows shows "Windows protected your PC", click **More info**, then **Run anyway**.

Windows 10 or 11, 64-bit. How the app and installer are built: [apps/desktop](apps/desktop/README.md).

### macOS, Linux and Windows: the CLI

One line installs the `openpaper` command, with its own Node.js and no admin rights:

```bash
# macOS and Linux
curl -fsSL https://github.com/arshit09/OpenPaper/releases/latest/download/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://github.com/arshit09/OpenPaper/releases/latest/download/install.ps1 | iex
```

```bat
:: Windows CMD
curl -fsSL https://github.com/arshit09/OpenPaper/releases/latest/download/install.cmd -o install.cmd && install.cmd && del install.cmd
```

Then `openpaper start` opens the editor in your browser. Run the line again to update; `openpaper uninstall` removes it (your designs
stay). macOS 11+, Linux with glibc 2.28+, or Windows 10/11, on x64 or arm64. What the scripts do: [apps/cli](apps/cli/README.md).

### From source

Requirements: **Node.js 20.19+** (22 recommended) and, for screenshots/exports, any Chromium browser (Chrome, Edge, Brave or Chromium — Edge ships with Windows).

```bash
git clone https://github.com/arshit09/OpenPaper.git && cd OpenPaper
npm install
npm run build
npm start            # starts the server in the background and opens the editor
```

The editor runs at **http://127.0.0.1:29880**. To put the `openpaper` command on your PATH:

```bash
npm link --workspace openpaper     # then: openpaper start | status | stop | doctor
```

## Connect your agent

Open **Settings** (the gear on the home screen) for one-click setup, or **Connect agent** in the agent menu beside a
selection's prompt or the dock. Connected agents get a **Disconnect** button there. Or use the CLI:

```bash
openpaper install claude-code       # or: cursor, vscode, codex, claude-desktop, windsurf,
                                    #     gemini-cli, antigravity, opencode, copilot-cli, --all
openpaper disconnect claude-code    # take OpenPaper back out of an agent's config
```

Claude Code, Codex and Antigravity can also answer inside OpenPaper: once connected, pick one in the agent menu beside
a selection's prompt or in the dock at the bottom of the canvas.

Manual setup — any MCP client, stdio:

```json
{
  "mcpServers": {
    "openpaper": { "command": "node", "args": ["/absolute/path/to/openpaper/packages/server/dist/cli.js", "mcp"] }
  }
}
```

Claude Code in one line:

```bash
claude mcp add openpaper --scope user -- node /absolute/path/to/openpaper/packages/server/dist/cli.js mcp
```

Or point an HTTP-capable client at `http://127.0.0.1:29880/mcp` while OpenPaper is running.

Then try:

- *"Create a pricing page for a note-taking app in OpenPaper."*
- *"Make three different directions for the hero section of the selected artboard."*
- *"Turn the selected card into a React component in src/components using Tailwind."*
- *"Create a color and spacing token set, then restyle the design to use it."*

![What the agent sees: get_screenshot](docs/images/agent-screenshot.jpg)

## Built-in design agent

No agent app needed: open a file and type into **Ask AI to design…** at the bottom of the canvas. The built-in agent is Claude, working with the same tools an external MCP agent gets, so you watch it lay out artboards, check its work with screenshots and refine — and you can stop it at any moment.

- **Run it on Claude Code:** if [Claude Code](https://claude.com/claude-code) is installed and signed in, click **Use Claude Code** the first time (or pick *Claude Code sign-in* in settings). OpenPaper runs your own `claude` program in headless mode, connected to this server with only the design tools enabled (no shell, file or web access), so usage counts toward your own Claude account and plan. OpenPaper never reads or stores your Claude credentials; sign in with `claude auth login`.
- **Or use an API key:** paste an Anthropic API key into the chat box (stored only in `~/.openpaper/config.json`, owner-only permissions, never sent to the editor), or start the server with `ANTHROPIC_API_KEY` set, or sign in with `ant auth login`. Requests are billed to that account.
- **Or Codex and Antigravity:** pick *Codex* or *Antigravity (agy)* from the chip beside the agent button, or in settings. OpenPaper runs your own [Codex CLI](https://developers.openai.com/codex) (signed in with `codex login`) or [Antigravity CLI](https://antigravity.google) headless, connected to this server's design tools with no shell and no other file access, so usage counts toward your ChatGPT or Google plan. Both make images with their own image generators (no image API key needed) and place them on the canvas. Codex runs read-only, without your `config.toml` (its plugins and MCP servers would add tools). Headless agy can't ask for permission, so the first time you pick it, **Allow** adds one rule, `mcp(openpaper_openpaper/*)`, to `~/.gemini/antigravity-cli/settings.json`. That rule only matches OpenPaper's own agy workspace (`~/.openpaper/agy`), where a hook also refuses every tool except the design tools and agy's image generator.
- **MCP or CLI:** the toggle in the chat box, also in the prompt beside a selection, picks how the agent uses the design tools. **MCP** (the default) calls them as tools. **CLI** runs them as [`openpaper` commands](#command-line).
  - On Claude Code, CLI mode gets its Bash tool, allowed to run `openpaper` and nothing else, plus Read for the screenshots it saves.
  - On an API key, CLI mode gets one `openpaper` tool, whose command line OpenPaper runs itself.
  - Either way, the commands are held to the design tools and to the chat's own folder under `~/.openpaper/agent-cli`.
  - Switching starts the conversation over. Codex and Antigravity work through MCP only.
- **Context:** every message includes the file, page and selection you're looking at, so *"make the selected card feel more premium"* just works.
- **Settings** (gear icon): what runs the agent, the model (Claude Opus 5.5 by default, Sonnet 5.5, Haiku 5.5; Codex and agy list their own, defaulting to the one you use there) and effort (`low` … `max`). Token usage for the conversation is shown in the header.
- Agent edits land in your undo history, so `Ctrl+Z` takes back what an agent just did. The Agents panel can also undo one agent's last change.
- Conversations are per file and live while the server runs; **New chat** starts over.
- **Point at what to change:** select one or more layers and click the agent button beside the selection (or press `Ctrl+K`). The prompt that opens is aimed at exactly those layers, and the agent is told to leave the rest of the design alone. Progress and the agent's reply show right there; **Show in chat** opens the full conversation. The small chip beside the button picks who answers: Claude Code, Codex or Antigravity. Ask for a change, a review, or an image: *"generate a dark-mode mockup of this card"* puts a generated image in a new artboard beside it.
- **Talk instead of typing:** click the mic in either prompt and speak, then click again (or hold the mic while you talk and let go). `Esc` cancels. The text lands in the prompt for you to check before sending, or press **Send** while the mic is still on to send what you said (plus anything you typed) in one go. The first time, OpenPaper asks before downloading the speech model (NVIDIA Parakeet TDT 0.6B v2, 661 MB) into `~/.openpaper/models`. After that it runs offline on your CPU and turns a few seconds of speech into text in under a second. The engine is an optional native dependency (`sherpa-onnx-node`): if it can't be installed on your platform, the mic says so and everything else works.

## Design systems

Tell agents what your designs should keep to, once. A file can have a design system, and so can a folder, for every file inside it.

- **For a folder:** open it on the home screen and click **Add design system**. **For a file:** open the **Tokens** panel and click **Add a design system**.
- **Paste anything:** guidelines, links, and tokens as CSS variables (`--color-primary: #1f6feb;`) or JSON (the W3C format, Tokens Studio, or plain names and values).
- **Or link one:** a Markdown, text, CSS or JSON file on your computer, or another OpenPaper file whose tokens to follow. It's read when it's needed, so its changes count.
- **Together:** a file follows its folder's design system and its own; where the two disagree, the file's wins. A file can also stand apart from its folder.
- **Agents** see it in `get_basic_info` and read it with `get_design_system` before they design. They can write one for you too (`set_design_system`), but only you can link a document on your computer.
- **Tokens:** new files start with them. In files you already have they change when you ask: with the checkbox as you save, or **Update** in the Tokens panel, which says when a file is out of step.
- **Bringing in a file you already have:** click the move button on its card on the home screen and pick the folder. OpenPaper asks whether to update its tokens.

Design systems are kept in `~/.openpaper/design-systems.json`, not in the design, so they don't travel with a design under version control. Its tokens do.

## Live sites

Edit the site you're actually building, not a mock-up of it. On the home screen, click **Open live site**, paste your dev server's address (`http://localhost:5173`, `:3000`, …) and pick the project folder (**Browse…** opens your system's folder picker). OpenPaper checks that the server answers and, when it can tell, fills in the folder the server runs from.

- The site opens inside OpenPaper with **Select** on: hover to see elements, click one, and the agent prompt appears beside it, ready for you to type or speak (*"make this a pill"*, *"use our brand blue here"*). Turn **Select** off to use the site normally, and switch between desktop, tablet and phone widths in the toolbar.
- The agent is your own Claude Code, running in the project folder. It gets the element you clicked: tag, text, classes, CSS selector, HTML, key computed styles and, when the dev server exposes them, the source file and component names (React, Vue, Svelte, Astro, Angular). It finds the code, makes the change, and your dev server's hot reload shows it.
- It only has Claude Code's file tools: read, search and edit. Edits are accepted inside the project folder only, and there's no shell, so it can't run commands, install packages or restart your server. It also follows the project's `CLAUDE.md`. Choose *Claude Code sign-in* in the agent settings; the API-key, Codex and Antigravity runners don't edit sites.
- How it works: each site is served through a small proxy on its own `127.0.0.1` port that forwards everything to your dev server (hot-reload WebSockets included). The proxy adds a script to each page that lets you pick elements, and lets the page be shown inside OpenPaper. The page can't reach OpenPaper's WebSocket or MCP endpoints. Saved sites are listed on the home screen (`~/.openpaper/sites.json`); removing one never touches your files.

## MCP tools

| Group | Tools |
|---|---|
| Files & folders | `open_file`, `list_resources`, `create_file`, `create_folder`, `rename_resource`, `move_resources`, `archive_resources`, `unarchive_resources` |
| Pages | `create_page`, `update_pages`, `arrange_pages` |
| Reading | `get_basic_info`, `get_selection`, `get_node_info`, `get_children`, `get_tree_summary`, `get_screenshot`, `get_jsx`, `get_computed_styles`, `get_fill_image`, `find_nodes`, `get_font_family_info`, `get_guide` |
| Writing | `write_html`, `create_artboard`, `update_styles`, `set_text_content`, `rename_nodes`, `duplicate_nodes`, `move_nodes`, `delete_nodes`, `finish_working_on_nodes` |
| Tokens | `get_tokens`, `create_tokens`, `set_tokens` |
| Comments | `list_comment_threads`, `get_comment_thread`, `list_comment_thread_authors`, `set_comment_thread_status` |
| Export | `export`, `export_combined_pdf` |
| OpenPaper extensions | `update_shader` (shader layers; create them with `<x-shader>` in `write_html`), `get_keyframes`, `set_keyframes` (CSS animations) |
| | Design systems: `get_design_system`, `set_design_system`, `apply_design_tokens` |
| | Pages and layers: `duplicate_page`, `delete_pages`, `create_section`, `group_nodes`, `ungroup_nodes`, `set_node_properties` (hide, lock, video and Lottie playback) |
| | Components: `create_component`, `create_instances`, `update_instances` |
| | Vectors: `combine_shapes`, `set_vector_paths` |
| | Comments and undo: `create_comment_thread`, `reply_to_comment_thread`, `undo`, `redo` (an agent's own changes only) |
| | Versions (Git): `get_version_history`, `start_version_control`, `save_version`, `sync_versions`, `switch_branch`, `restore_version`, `stop_version_control`, `open_design_folder` |
| | Live sites: `list_live_sites`, `add_live_site`, `update_live_site`, `remove_live_site` |

Full reference: [docs/mcp-tools.md](docs/mcp-tools.md).

## Command line

Every MCP tool is also an `openpaper` command, for scripts, CI and agents that only have a shell. A command starts
OpenPaper in the background when it isn't running, and works on the same files you see in the editor.

```bash
openpaper tools                          # every tool, by group
openpaper write-html --help              # one tool's parameters
openpaper list-resources                 # your files; the one open in front of you is marked active
openpaper create-file --name "Pricing"
openpaper create-artboard --file-id <file> --name Card --styles '{"width":"400px","height":"300px"}'
openpaper write-html --file-id <file> --target-node-id <artboard> --mode insert-children --html-file card.html
openpaper get-screenshot --file-id <file> --node-id <artboard> --out shots/
openpaper undo --file-id <file>          # takes back the last command's change
```

- Parameters are flags: `nodeId` is `--node-id`. Lists repeat the flag (`--node-ids a --node-ids b`) or take a JSON
  array; objects take JSON; switches are `--push` and `--no-push`. Tool names work with dashes or underscores.
- `--<name>-file <path>` reads any parameter from a file, and `-` from standard input. Use it for HTML and JSON, which
  shells mangle (on Windows, `openpaper.cmd` breaks `<` and `>` in arguments). `--input` takes every parameter as one
  JSON object, the way MCP clients send them.
- Results print as JSON. Images (`get-screenshot`, `get-fill-image`) are saved as files, in the current folder or
  where `--out` says. `--raw` prints the whole MCP result. A failed call exits with code 1 and says why on stderr.
- The editor shows the CLI as one agent, *OpenPaper CLI*. Its commands share a session, so `openpaper undo` takes
  back the last command's change, even when it ran in another terminal.

## Shaders

Press `S` (or the blend icon in the toolbar) to open the shader picker: effects, image filters and logo animations, each with live previews. A shader is a layer like any other — size, radius, opacity, borders and its background fill are ordinary CSS — and the inspector adds presets, sliders, colour lists, optional groups (grain, margins, folds…), images and play/pause.

Agents use the same effects:

```html
<x-shader type="MeshGradient" colors="#0b1d51 #725ac1 #f6bd60" speed="0.4" style="width: 1440px; height: 900px"></x-shader>
```

`get_jsx` exports shader layers as [`@paper-design/shaders-react`](https://shaders.paper.design) components with the same parameters, and screenshots/exports render them through headless Chrome. Shaders are powered by Paper Shaders (Apache-2.0) — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Animation

Designs can move, and everything plays on the canvas as you work:

- **CSS animations.** A layer's `animation` style plays the file's `@keyframes`. HTML written by an agent or pasted from a page brings its `<style>` sheet along: its `@keyframes` join the file and its class rules become each layer's own styles (`:hover` and `::before` rules are skipped, `@media` rules apply as on a 1440px-wide screen). Transitions are kept for code export but don't run (a design has no hover states).
- **SVG animation.** `<animate>`, `<animateTransform>` and CSS animations inside a drawing.
- **Video.** `<video>` or a dropped MP4/WebM file becomes a Video layer that plays muted on a loop.
- **Lottie.** `<x-lottie src>` (and `<lottie-player>`, `<dotlottie-player>`), or a dropped `.json` / `.lottie` file, plays with lottie-web.
- **Scripted embeds.** `<x-embed>` holds HTML, CSS and JavaScript (canvas, WebGL, GSAP, three.js…) that runs in a sandboxed frame with no access to your files or the editor; `<iframe src>` embeds a web page.

The play/pause button in the top bar (`Alt+P`) holds every animation still, including shaders, videos and embeds, and remembers the choice; playing again starts them all over (`Alt+Shift+P` replays). Select a layer to pick its keyframes, timing, loop and speed in the inspector's **Motion** section.

Ask an agent for motion in plain words (*"make the headline float"*, *"add a particle background"*): the `animation` guide teaches it the markup, `get_keyframes` / `set_keyframes` manage the file's keyframes, and `get_screenshot({ animationTime: 250 })` shows it any moment of an animation. Screenshots, exports and measurements otherwise show the settled design: animations that end at their end, loops at rest. `get_jsx` exports the keyframes, `<video>`, `DotLottieReact` and sandboxed `<iframe>` layers.

## Paste from Figma

Select layers in Figma, press `Ctrl/⌘ C`, then `Ctrl/⌘ V` in OpenPaper. Frames, groups, auto layout (direction, gap, padding, alignment, hug/fill sizing, wrap), text (fonts, weights, line height, letter spacing, case, decoration, mixed styles in short text), rectangles, ellipses, vectors, stars and polygons, gradients, strokes, shadows, blurs, opacity, blend modes, rotation and clipping come across as editable OpenPaper layers. Component instances are expanded with their overrides. Pasting onto the canvas keeps the layers' arrangement; pasting into a selected frame adds them inside it.

Figma's clipboard holds references to images, not the images themselves. To bring images over, add a Figma [personal access token](https://help.figma.com/hc/en-us/articles/8085703771159) (read-only file content) when OpenPaper asks — it is stored only in `~/.openpaper/config.json`, or set `FIGMA_TOKEN`. Without one, image fills paste as grey placeholders. Not supported yet: masks, shader-like Figma effects (noise, glass), and variable-font axes.

## Version control

Open the **Version control** tab (the branch icon at the end of the right panel's tabs) to keep a design in a Git repository. Pick a GitHub account (OpenPaper uses the login already on your computer: the GitHub CLI's accounts, else the one Git's credential manager keeps), then one of your repositories or **New repository**, the folder inside it, and where the copy lives on your computer. OpenPaper clones the repository when it isn't there yet, writes the design's folder and pushes the first commit. **This computer only** keeps the design in a repository of its own, or in one you pick (with any remote and Git's own sign-in).

To keep a design with your code instead of in a repository of its own, pick **Code project** under *Keep it in*. The projects of your live sites are listed, or choose any folder in a Git repository; the design gets a folder inside it (`designs/<name>` unless you type another). Its versions are commits on the branch you're on, beside the code's, and switching branches in OpenPaper switches the code too. The first commit isn't pushed, since the branch may hold code you aren't ready to share; the panel offers the push, and says when a push would also take earlier commits.

The design is a folder: `openpaper.json` (name and pages), `pages/<id>.json` (each page's layers, one property per line), `tokens.json`, `comments.json`, `assets/` (the images, videos and Lottie files it uses) and a `README.md`. Edits reach the folder a moment after you make them, so `git status` and other Git tools see them. OpenPaper watches the folder, so a pull, stash or branch switch made outside OpenPaper (a terminal, VS Code) shows up on the canvas as soon as Git is done. If you edited the design in that moment, your version is kept and shows as changes.

From the panel you write a message and commit to the current branch or a new one, push, pull (fast-forward only), switch branches (the canvas shows that branch's design) and discard changes. History lists the commits that changed the design: click one to see it on the canvas, read-only, then **Restore** it (one change you can undo) or go back. The arrow beside a commit opens it in a new tab (`#/file/<id>/version/<commit>`). **Open folder** on the home screen opens a design folder from any copy of a repository, or the project folder it's kept in. Git must be installed; which folder each design is kept in is in `~/.openpaper/vcs.json`.

## Keyboard shortcuts

OpenPaper uses Paper's shortcuts, plus Figma's where Paper has none. `Ctrl` is `⌘` on macOS and `Alt` is `⌥`. In the editor, `Ctrl+Shift+?` or `Ctrl+/` opens the full, searchable list (it is generated from the same registry as the key handling).

**Tools**

| Action | Keys |
|---|---|
| Move / Hand / Frame / Rectangle / Ellipse / Text / Pencil / Comment | `V` / `H` / `F` or `A` / `R` / `O` / `T` / `P` / `C` or `Y` |
| Scale (a layer with everything in it) / line / arrow / section | `K` / `L` / `Shift+L` / `Shift+S` |
| Pen: click for corners, drag for curves; finish the path, take back a point | `Shift+P`; `Enter`, `Backspace` |
| Edit the points of a vector; finish | double-click it, or `Enter`; `Esc` |
| Points: add one / corner to curve and back / pull out handles / delete | click the line / double-click a point / `Alt`+drag it / `Delete` |
| Shaders / pick a color (fills the selection, or copies it) | `S` / `I` |
| Place image | `Ctrl+Shift+K` |
| Pan | hold `Space` and drag, or middle-drag |
| Zoom tool: click to zoom in, `Alt`+click to zoom out, drag to zoom to an area | hold `Z` (or `Ctrl+Space`) |
| Back to Move, then select parent (deselects at the top level) | `Esc` |

**View**

| Action | Keys |
|---|---|
| Quick actions: find any command by name and run it | `Ctrl+P` |
| Find layers and text / find and replace | `Ctrl+F` / `Ctrl+H` (macOS `⌘⌥F`) |
| Present artboards full screen | `Ctrl+Enter` or `Ctrl+Alt+Enter` |
| Zoom in / out | `+` / `-` (or `Ctrl+=` / `Ctrl+-`); `Ctrl`+scroll or pinch |
| Zoom to 100% / fit / selection | `Shift+0` or `Ctrl+0` / `Shift+1` / `Shift+2` |
| Pan with the keyboard (nothing selected, `Shift` = faster) | Arrows |
| Next / previous artboard; next / previous page | `N` / `Shift+N`; `PageDown` / `PageUp` |
| Previous / next artboard at the same zoom | `Home` / `End` |
| Rulers and guides / layout guides / pixel grid / outlines | `Shift+R` / `Shift+G` / `Shift+'` / `Shift+O` |
| Focus on the selection (hides everything else) | `Alt+F` |
| Measure distances: select, then hover another layer | hold `Alt` |
| Show / hide UI; collapse / expand panels | `.` or `Ctrl+\`; `Shift+\` or `Shift+.` |
| Layers / Tokens / Components panel; Design / Code / Comments panel | `Alt+1` / `Alt+2` / `Alt+3`; `Alt+8` / `Alt+9` / `Alt+0` |
| Collapse the layer list; show / hide comments | `Alt+L`; `Shift+C` |
| Pause / play animations; replay them | `Alt+P`; `Alt+Shift+P` |
| Keyboard shortcuts | `Ctrl+Shift+?` or `Ctrl+/` |

**Selection**

| Action | Keys |
|---|---|
| Select all / select others | `Ctrl+A` / `Ctrl+Shift+A` |
| Next / previous sibling | `Tab` / `Shift+Tab` |
| Select children (or edit text or points) / select parent | `Enter` / `Shift+Enter` or `\` |
| Add to selection / select inside frames / one level deeper | `Shift`+click / `Ctrl`+click / double-click |
| Select an area, also inside frames | drag / `Ctrl`+drag on an empty spot |
| Select a range in the layer list / add one layer | `Shift`+click / `Ctrl`+click |
| Select the matching layers in other artboards | `Ctrl+Alt+A` |

**Edit**

| Action | Keys |
|---|---|
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` or `Ctrl+Y` |
| Ask the agent about the selection (or focus the chat when nothing is selected) | `Ctrl+K` |
| Cut / copy / paste (as HTML; into a selected frame) | `Ctrl+X` / `Ctrl+C` / `Ctrl+V` |
| Paste on top of the selection / paste to replace it | `Ctrl+Shift+V` / `Ctrl+Shift+R` |
| Copy / paste styles | `Ctrl+Alt+C` / `Ctrl+Alt+V` |
| Duplicate (after moving the copy, again by the same step) | `Ctrl+D`, or `Alt`+drag |
| Delete / rename (several layers at once, too) | `Delete` or `Backspace` / `Ctrl+R` or `F2` |
| Everything else you can do with a layer | right-click |
| Opacity: `1` = 10% … `0` = 100%, two quick digits for an exact value | `0`–`9` |
| Show / hide; lock / unlock; unlock all | `Ctrl+Shift+H`; `Ctrl+Shift+L`; `Ctrl+Shift+Alt+L` |
| Copy as PNG / Tailwind / React | `Ctrl+Shift+C` / `Alt+T` / `Alt+R` |
| Copy a link to the selection; export | `Ctrl+L`; `Ctrl+Shift+E` |
| Back to all files | `Ctrl+Shift+D` |

**Arrange**

| Action | Keys |
|---|---|
| Move into another frame / keep it in its own | drag / hold `Space` while dragging |
| Move or resize without snapping | hold `Ctrl` |
| Nudge 1px / 10px (flex children trade places; the steps are in the zoom menu) | Arrows / `Shift`+arrows |
| Resize 1px / 10px | `Ctrl`+arrows / `Ctrl+Shift`+arrows |
| Move along one axis / keep proportions / resize from the center | `Shift`+drag / `Shift`+drag a handle / `Alt`+drag a handle |
| Draw as a square / from the center / move it while drawing | `Shift` / `Alt` / `Space` while drawing |
| Rotate; in steps of 15° | drag just outside a corner; hold `Shift` |
| Rotate by 1° / 15° | `Ctrl+Alt+←` `→` / with `Shift` |
| Round all corners / one corner | drag a corner dot / `Alt`+drag it |
| Fit an edge to the content / to the parent | double-click it / `Alt`+double-click it |
| Bring forward / send backward | `Ctrl+]` / `Ctrl+[` (or `Ctrl+Alt+↓` / `Ctrl+Alt+↑`) |
| Bring to front / send to back | `]` / `[` (or `Ctrl+Shift+]` / `Ctrl+Shift+[`, `Ctrl+Alt+]` / `Ctrl+Alt+[`) |
| Group / wrap in frame / ungroup | `Ctrl+G` / `Ctrl+Alt+G` or `Shift+F` / `Ctrl+Shift+G` or `Ctrl+Backspace` |
| Create component / detach instance | `Ctrl+Alt+K` / `Ctrl+Alt+B` |
| Union / subtract / intersect / exclude shapes | `Ctrl+Alt+U` / `Ctrl+Alt+S` / `Ctrl+Alt+I` / `Ctrl+Alt+X` |
| Flatten into one vector | `Ctrl+E` |
| Add flex layout (wraps when already flex) / remove it | `Shift+A` / `Alt+Shift+A` |
| Align left / right / top / bottom | `Alt+A` / `Alt+D` / `Alt+W` / `Alt+S` |
| Align horizontal / vertical centers | `Alt+H` / `Alt+V` |
| Distribute horizontally / vertically | `Alt+Shift+H` / `Alt+Shift+V` (macOS `⌃⌥H` / `⌃⌥V`) |
| Tidy up: even gaps, or a grid | `Ctrl+Alt+Shift+T` (macOS `⌃⌥T`) |
| Repeat in a grid | `Alt+G` |
| Mask with the bottom layer | `Ctrl+Alt+M` (macOS `⌃⌘M`) |
| Flip horizontal / vertical | `Shift+H` / `Shift+V` |
| Resize to fit content / fill the parent | `Ctrl+Alt+Shift+R` / `Ctrl+Alt+Shift+F` |
| Clip content; swap fill and border | `Alt+C`; `Shift+X` |
| Remove fill / remove border | `Alt+/` / `Shift+/` |

**Text**

| Action | Keys |
|---|---|
| Bold / italic / underline / strikethrough | `Ctrl+B` / `Ctrl+I` / `Ctrl+U` / `Ctrl+Shift+X` |
| Align text left / center / right / justify | `Ctrl+Alt+L` / `Ctrl+Alt+T` / `Ctrl+Alt+R` / `Ctrl+Alt+J` |
| Bulleted / numbered list, for a layer or the lines you're editing | `Ctrl+Shift+8` / `Ctrl+Shift+7` |
| Start a list while typing; item one level deeper / back; new line in the same item | `- ` or `1. `; `Tab` / `Shift+Tab`; `Shift+Enter` |
| Font size − / + | `Ctrl+Shift+,` / `Ctrl+Shift+.` |
| Font weight − / + | `Ctrl+Alt+,` / `Ctrl+Alt+.` |
| Line height − / + | `Alt+Shift+,` / `Alt+Shift+.` |
| Letter spacing − / + | `Alt+,` / `Alt+.` |

Number fields in the Design panel do sums (`100+20*2`), change what's there (`+10`, `*2`, also for several layers at once) and step with `↑` and `↓` (`Shift` for a big step, `Alt` for a tenth). Drag a field's label to change its value.

Shortcuts never fire while you type in a field or edit text. A browser keeps a few keys for itself (`Ctrl+W`, `Ctrl+T`, `Ctrl+N`, `Ctrl+Tab`).

## How it works

```
packages/core     Isomorphic document model, HTML→layers importer, JSX/HTML export,
                  render rules, tokens, queries (shared by server and editor)
packages/server   `openpaper` CLI: local server, file storage, live sync (WebSocket),
                  MCP server (Streamable HTTP + stdio relay), headless rendering,
                  Tailwind worker, image generation, built-in Claude agent,
                  agent-harness installers
apps/editor       React canvas editor (served by the server)
apps/desktop      Windows app and web installer (Rust + Tauri), and the release packager
```

The server owns every document. Editors and agents send commands; each change becomes a patch broadcast to every open editor, so you see agents work in real time. Agent edits run as their own actor and join the undo timeline, so `Ctrl+Z` reaches them. Rendering rules live in `core`, so headless screenshots, exports and the canvas are identical. See [docs/architecture.md](docs/architecture.md).

**Data:** `~/.openpaper` (override with `OPENPAPER_HOME`) — `files/*.json`, `assets/` (images, content-addressed), `index.json`, `design-systems.json` (what files and folders follow), `vcs.json` (the folders of designs under version control), `views.json` (where you left each file: its page, and each page's zoom, position and selection, so opening it again continues there). Exports go to `~/Downloads/OpenPaper` (`OPENPAPER_EXPORT_DIR`).

**Image generation:** set `OPENAI_API_KEY` and/or `GEMINI_API_KEY` for the server; agents use `paper-gen://` URLs (see `get_guide({topic: "image-generation"})`).

**Browser for rendering:** auto-detected; override with `OPENPAPER_BROWSER=/path/to/chrome`. Without one, screenshots fall back to an open editor tab.

## Development

```bash
npm run dev          # server with live reload (expects the editor on :5173)
npm run dev:editor   # Vite dev server for the editor
npm test             # unit + MCP integration tests (vitest)
npm run typecheck
npm run package:windows   # Windows app, installer and release files (needs Rust; see apps/desktop)
```

## Compatibility with Paper

OpenPaper was built by studying Paper's publicly shipped desktop app and published MCP configuration (see [docs/reverse-engineering.md](docs/reverse-engineering.md)) and reimplementing the behavior from scratch: same tool names, parameters, ID formats (`1-0`, `p-1-0`, `root_node_…`), response shapes and error messages, so agents behave the same. Differences: OpenPaper is local-only (no accounts, teams, quotas or cloud sync), images can be generated with your own API keys, agents can create and edit shader layers (`<x-shader>`, `update_shader`), and video export is not implemented yet.

## License

[MIT](LICENSE)
