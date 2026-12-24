import { listedTool, type Tool } from './tool.ts';
import { getKeyframes, setKeyframes } from './animation-tools.ts';
import { createCommentThread, getCommentThread, listCommentThreadAuthors, listCommentThreads, replyToCommentThread, setCommentThreadStatus } from './comment-tools.ts';
import { applyDesignTokensTool, getDesignSystem, setDesignSystem } from './design-system-tools.ts';
import { exportCombinedPdf, exportNodes } from './export-tools.ts';
import {
  archiveResources,
  arrangePages,
  createFile,
  createFolder,
  createPage,
  deletePages,
  duplicatePage,
  getGuide,
  listResources,
  moveResources,
  openFile,
  renameResource,
  unarchiveResources,
  updatePages,
} from './file-tools.ts';
import { redo, undo } from './history-tools.ts';
import { createComponentTool, createInstances, updateInstances } from './component-tools.ts';
import { createSectionTool, groupNodes, setNodeProperties, ungroupNodes } from './layer-tools.ts';
import { addLiveSite, listLiveSites, removeLiveSite, updateLiveSite } from './site-tools.ts';
import { findNodes, getBasicInfo, getChildren, getComputedStyles, getFillImage, getFontFamilyInfo, getJsx, getNodeInfo, getScreenshot, getSelection, getTreeSummary } from './read-tools.ts';
import { updateShader } from './shader-tools.ts';
import { combineShapesTool, setVectorPaths } from './shape-tools.ts';
import { createTokens, getTokens, setTokens } from './token-tools.ts';
import {
  getVersionHistory,
  openDesignFolder,
  restoreVersion,
  saveVersion,
  startVersionControl,
  stopVersionControl,
  switchBranch,
  syncVersions,
} from './version-tools.ts';
import { createArtboard, deleteNodes, duplicateNodes, finishWorkingOnNodes, moveNodes, renameNodes, setTextContent, updateStyles, writeHtml } from './write-tools.ts';

/** Every MCP tool, in the order `tools/list` gives them: Paper's first, then OpenPaper's own. */
export const TOOLS: readonly Tool[] = [
  openFile,
  listResources,
  createFile,
  createFolder,
  renameResource,
  archiveResources,
  unarchiveResources,
  moveResources,
  createPage,
  updatePages,
  arrangePages,
  getBasicInfo,
  getSelection,
  getNodeInfo,
  getChildren,
  getScreenshot,
  getJsx,
  getTreeSummary,
  getComputedStyles,
  getFillImage,
  findNodes,
  listCommentThreads,
  getCommentThread,
  listCommentThreadAuthors,
  setCommentThreadStatus,
  getFontFamilyInfo,
  getGuide,
  exportNodes,
  exportCombinedPdf,
  writeHtml,
  createArtboard,
  deleteNodes,
  setTextContent,
  updateShader,
  renameNodes,
  updateStyles,
  duplicateNodes,
  moveNodes,
  finishWorkingOnNodes,
  getTokens,
  createTokens,
  setTokens,
  // OpenPaper's own
  getKeyframes,
  setKeyframes,
  getDesignSystem,
  setDesignSystem,
  applyDesignTokensTool,
  duplicatePage,
  deletePages,
  groupNodes,
  ungroupNodes,
  createSectionTool,
  createComponentTool,
  createInstances,
  updateInstances,
  combineShapesTool,
  setVectorPaths,
  setNodeProperties,
  createCommentThread,
  replyToCommentThread,
  undo,
  redo,
  getVersionHistory,
  startVersionControl,
  saveVersion,
  syncVersions,
  switchBranch,
  restoreVersion,
  stopVersionControl,
  openDesignFolder,
  listLiveSites,
  addLiveSite,
  updateLiveSite,
  removeLiveSite,
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

let listed: Array<ReturnType<typeof listedTool>> | null = null;

/** Tool list for MCP `tools/list`. */
export function mcpToolList() {
  listed ??= TOOLS.map(listedTool);
  return listed;
}

/** One-line description of a call for the editor's activity feed. */
export function summarize(name: string, args: Record<string, unknown>): string {
  return TOOLS_BY_NAME.get(name)?.summarize?.(args) ?? name.replace(/_/g, ' ');
}
