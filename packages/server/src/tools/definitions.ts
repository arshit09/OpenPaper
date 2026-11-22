import { listedTool, type Tool } from './tool.ts';
import { getKeyframes, setKeyframes } from './animation-tools.ts';
import { getCommentThread, listCommentThreadAuthors, listCommentThreads, setCommentThreadStatus } from './comment-tools.ts';
import { exportCombinedPdf, exportNodes } from './export-tools.ts';
import { arrangePages, createFile, createPage, getGuide, listResources, openFile, renameResource, updatePages } from './file-tools.ts';
import { findNodes, getBasicInfo, getChildren, getComputedStyles, getFillImage, getFontFamilyInfo, getJsx, getNodeInfo, getScreenshot, getSelection, getTreeSummary } from './read-tools.ts';
import { updateShader } from './shader-tools.ts';
import { createTokens, getTokens, setTokens } from './token-tools.ts';
import { createArtboard, deleteNodes, duplicateNodes, finishWorkingOnNodes, moveNodes, renameNodes, setTextContent, updateStyles, writeHtml } from './write-tools.ts';

/** Every MCP tool, in the order `tools/list` gives them. */
export const TOOLS: readonly Tool[] = [
  openFile,
  listResources,
  createFile,
  renameResource,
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
  getKeyframes,
  setKeyframes,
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
