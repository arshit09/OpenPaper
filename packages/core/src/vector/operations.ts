/** How closed shapes become one. */
export type CombineOperation = 'union' | 'subtract' | 'intersect' | 'exclude';
export const COMBINE_OPERATIONS: readonly CombineOperation[] = ['union', 'subtract', 'intersect', 'exclude'];
