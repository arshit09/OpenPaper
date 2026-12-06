import { join } from 'node:path';
import type { VcsTrackPlan } from '@openpaper/core';
import { z } from 'zod';
import type { VcsResult, VcsService } from '../vcs/service.ts';
import { editorUrl } from './context.ts';
import { type Call, defineTool, type FileCall, ToolError } from './tool.ts';

/**
 * Version control from the Version tab: a design kept as a folder in a Git repository, with commits, branches,
 * pushes and pulls. Network steps (clone, push, pull) get longer than the usual minute.
 */

const NETWORK_TIMEOUT_MS = 10 * 60_000;

function vcsOf(call: Call): VcsService {
  if (!call.env.vcs) throw new ToolError('Version control isn’t available on this server.');
  return call.env.vcs;
}

/** A tracked file's version control, or an error saying how to start it. */
function trackedVcs(call: FileCall): VcsService {
  const vcs = vcsOf(call);
  if (!vcs.isTracked(call.live.id)) throw new ToolError('This file isn’t under version control yet. Start it with start_version_control when the user asks for it.');
  return vcs;
}

/** What Git said, as the agent's to deal with (it isn't a server fault). */
async function git<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : String(error));
  }
}

/** Editors showing the file ask for its version-control status again. */
function changed(call: FileCall): void {
  call.env.views.broadcast(call.live.id, { t: 'vcs', fileId: call.live.id });
}

function result(r: VcsResult) {
  return { status: r.status, ...(r.warning ? { warning: r.warning } : {}), ...(r.notice ? { notice: r.notice } : {}) };
}

/** A folder name made from a design's name. */
function folderName(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
      .trim()
      .replace(/[. ]+$/, '') || 'design'
  );
}

export const getVersionHistory = defineTool({
  name: 'get_version_history',
  scope: 'file-optional-id',
  annotations: { readOnlyHint: true },
  description:
    "OpenPaper extension. The design's version control: where its folder and repository are, the branch, uncommitted changes (in the design's terms, like Page “Home”), commits not pushed or not pulled yet, the branches, and the commits that changed the design, newest first (hash, message, author, date, pushed). Says tracked: false for a file that isn't under version control.",
  input: z.object({
    limit: z.number().int().min(1).max(100).optional().describe('Most commits to list (default 20).'),
    skip: z.number().int().min(0).optional().describe('Newest commits to skip, to page back through history.'),
  }),
  timeoutMs: NETWORK_TIMEOUT_MS,
  async run(call) {
    const vcs = vcsOf(call);
    const fileId = call.live.id;
    if (!vcs.isTracked(fileId)) return { data: { tracked: false, note: 'Not under version control. start_version_control keeps the design in a Git repository.' } };
    // Asks the remote what's new at most once a minute.
    const fetched = await vcs.fetch(fileId).catch(() => null);
    const status = fetched?.status ?? (await vcs.status(fileId));
    if (status.problem) return { data: { status } };
    const { commits, more } = await git(() => vcs.log(fileId, call.args.skip ?? 0, call.args.limit ?? 20));
    const branches = await vcs.branches(fileId).catch(() => []);
    return { data: { status, ...(fetched?.warning ? { warning: fetched.warning } : {}), commits, moreCommits: more, branches } };
  },
});

export const startVersionControl = defineTool({
  name: 'start_version_control',
  scope: 'file',
  annotations: { destructiveHint: true, consequentialHint: true },
  description: `OpenPaper extension. Put this design under version control: it is kept as a folder in a Git repository (rewritten a moment after each edit), and save_version commits it. Only do this when the user asks. Give exactly one of:
- folder: a folder on this computer. Inside a Git repository (a code project, say) the design joins that repository and its branches; anywhere else the folder becomes a new repository. The first version is committed; it is pushed only with push: true, when the repository has a remote.
- github: a GitHub repository, through an account signed in on this computer (GitHub CLI or Git's credential manager). Name an existing repository ("owner/name") or create one with newRepository (private unless private: false). The first version is committed and pushed.`,
  input: z.object({
    folder: z.string().optional().describe('Absolute path of the folder to keep the design in.'),
    push: z.boolean().optional().describe('With folder: also push the first version (default false).'),
    github: z
      .object({
        repository: z.string().optional().describe('An existing repository, "owner/name".'),
        newRepository: z
          .object({ name: z.string().describe('Repository name: letters, numbers, dots, dashes and underscores.'), private: z.boolean().optional().describe('Default true.') })
          .optional()
          .describe('Create this repository on GitHub instead.'),
        account: z.string().optional().describe('GitHub login to use. Defaults to the active account on this computer.'),
        localFolder: z.string().optional().describe("Where the repository's copy on this computer goes (default: <Documents>/OpenPaper/<repository name>). An existing copy of the repository is used as it is."),
        path: z.string().optional().describe("Folder inside the repository for the design, '/'-separated. Default: the top of a new repository, or a folder named after the design in an existing one."),
      })
      .optional()
      .describe('Keep the design in a GitHub repository.'),
  }),
  summarize: () => 'Started version control',
  timeoutMs: NETWORK_TIMEOUT_MS,
  async run(call) {
    const vcs = vcsOf(call);
    const fileId = call.live.id;
    if (vcs.isTracked(fileId)) throw new ToolError('This file is under version control already: get_version_history shows where.');
    const { folder, github, push } = call.args;
    if (!folder === !github) throw new ToolError('Give either folder or github.');
    let plan: VcsTrackPlan;
    if (folder) plan = { kind: 'local', dir: folder, push: push === true };
    else {
      const g = github!;
      if (!g.repository === !g.newRepository) throw new ToolError('github needs either repository (an existing one) or newRepository.');
      const setup = await vcs.setup();
      const account = g.account ?? setup.accounts.find((a) => a.active)?.login ?? setup.accounts[0]?.login;
      if (!account) throw new ToolError('No GitHub account is signed in on this computer. The user can sign in with `gh auth login`; or keep the design in a folder instead.');
      const fullName = g.repository ? (g.repository.includes('/') ? g.repository : `${account}/${g.repository}`) : null;
      const repoName = g.newRepository?.name ?? fullName!.split('/').pop()!;
      plan = {
        kind: 'github',
        account,
        repo: g.newRepository ? { create: { name: g.newRepository.name, private: g.newRepository.private !== false } } : { fullName: fullName! },
        local: g.localFolder ?? join(setup.defaultRoot, repoName),
        path: g.path ?? (g.newRepository ? '' : folderName(call.live.doc.name)),
      };
    }
    const r = await git(() => vcs.track(fileId, plan));
    changed(call);
    return { data: result(r) };
  },
});

export const stopVersionControl = defineTool({
  name: 'stop_version_control',
  scope: 'file',
  annotations: { destructiveHint: true },
  description: "OpenPaper extension. Stop keeping this design under version control. Its folder, the repository and its history stay as they are; OpenPaper just stops writing the design there. Only do this when the user asks.",
  input: z.object({}),
  summarize: () => 'Stopped version control',
  async run(call) {
    const vcs = trackedVcs(call);
    const before = await vcs.status(call.live.id);
    await git(() => vcs.untrack(call.live.id));
    changed(call);
    return { data: { tracked: false, ...(before.dir ? { folderLeft: before.dir } : {}) } };
  },
});

export const saveVersion = defineTool({
  name: 'save_version',
  scope: 'file',
  annotations: { destructiveHint: true },
  description:
    "OpenPaper extension. Commit the design as it is now, with a message saying what changed (like a Git commit message). Only the design's folder is committed, even in a code project. push: true also pushes the branch, which publishes it: do that only when the user asked. A warning says when the commit worked but the push didn't.",
  input: z.object({
    message: z.string().min(1).describe('What changed, e.g. "Add the pricing page".'),
    push: z.boolean().optional().describe('Also push to the remote (default false).'),
  }),
  summarize: (a) => `Saved version “${String(a.message ?? '').slice(0, 40)}”`,
  timeoutMs: NETWORK_TIMEOUT_MS,
  async run(call) {
    const vcs = trackedVcs(call);
    const r = await git(() => vcs.commit(call.live.id, call.args.message, call.args.push === true));
    changed(call);
    return { data: result(r) };
  },
});

export const syncVersions = defineTool({
  name: 'sync_versions',
  scope: 'file',
  annotations: { destructiveHint: true, consequentialHint: true },
  description:
    "OpenPaper extension. push sends this branch's commits to the remote (that publishes them: only when the user asks). pull brings in the remote's new commits on this branch and shows them on the canvas; it needs the design's changes committed first, and only fast-forwards (diverged branches are left for the user to merge).",
  input: z.object({
    direction: z.enum(['push', 'pull']).describe('"push" to send commits, "pull" to bring them in.'),
  }),
  summarize: (a) => (a.direction === 'pull' ? 'Pulled versions' : 'Pushed versions'),
  timeoutMs: NETWORK_TIMEOUT_MS,
  async run(call) {
    const vcs = trackedVcs(call);
    const r = await git(() => (call.args.direction === 'pull' ? vcs.pull(call.live.id) : vcs.push(call.live.id)));
    changed(call);
    return { data: result(r) };
  },
});

export const switchBranch = defineTool({
  name: 'switch_branch',
  scope: 'file',
  annotations: { destructiveHint: true, consequentialHint: true },
  description:
    "OpenPaper extension. Switch the design's repository to another branch and show that branch's version of the design. create: true makes a new branch from the current one and takes uncommitted changes along; switching to an existing branch needs them committed first. In a code project this switches the whole repository, code included, so only do it when the user asks. get_version_history lists the branches.",
  input: z.object({
    name: z.string().min(1).describe('Branch name.'),
    create: z.boolean().optional().describe('Make a new branch with this name (default false).'),
  }),
  summarize: (a) => `Switched to ${String(a.name ?? 'a branch')}`,
  async run(call) {
    const vcs = trackedVcs(call);
    const r = await git(() => vcs.switchBranch(call.live.id, call.args.name, call.args.create === true));
    changed(call);
    return { data: result(r) };
  },
});

export const restoreVersion = defineTool({
  name: 'restore_version',
  scope: 'file',
  annotations: { destructiveHint: true, consequentialHint: true },
  description:
    'OpenPaper extension. Put an earlier version of the design (a commit from get_version_history) back on the canvas, as one change the user can undo. It is not committed: save it with save_version to keep it. Or pass discardChanges: true to go back to the last commit, dropping every change not committed yet (comments included).',
  input: z.object({
    commit: z.string().optional().describe('Hash of the commit to bring back (full or short).'),
    discardChanges: z.boolean().optional().describe('Go back to the last commit instead.'),
  }),
  summarize: (a) => (a.discardChanges ? 'Discarded changes' : 'Restored a version'),
  async run(call) {
    const vcs = trackedVcs(call);
    const discard = call.args.discardChanges === true;
    if (discard === !!call.args.commit) throw new ToolError('Give either commit or discardChanges: true.');
    const restored = await git(() =>
      vcs.restore(call.live.id, discard ? 'HEAD' : call.args.commit!, call.actor, discard ? { comments: true, label: 'Discard changes' } : {})
    );
    changed(call);
    return { data: { restored, status: await vcs.status(call.live.id) } };
  },
});

export const openDesignFolder = defineTool({
  name: 'open_design_folder',
  scope: 'app',
  annotations: { destructiveHint: false },
  description:
    "OpenPaper extension. Open a design kept as a folder on this computer (the folder with an openpaper.json, e.g. in a cloned repository, or a code project with one design in it) as a file in OpenPaper, under version control from there. If it's open already, that file is returned. Then call open_file with the fileId.",
  input: z.object({
    path: z.string().min(1).describe('Absolute path of the design folder, or of the project it is in.'),
  }),
  async run(call) {
    const fileId = await git(() => vcsOf(call).openFolder(call.args.path));
    call.env.resourcesChanged();
    return { data: { fileId, url: editorUrl(call, fileId) } };
  },
});
