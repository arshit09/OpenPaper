/** Vector paths for the editor and the tools; combining them stays behind the edits (the library is only needed there). */
export { COMBINE_OPERATIONS, type CombineOperation } from './operations.ts';
export { apply as applyMatrix, invert as invertMatrix, multiply as multiplyMatrix, type Matrix, type Vec } from './matrix.ts';
export * from './path.ts';
export { readVector, viewMatrix, writeVector, type Vector, type VectorEdit, type VectorShape } from './svg.ts';
