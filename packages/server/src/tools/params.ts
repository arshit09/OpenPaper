import { z } from 'zod';

export const pageIdParam = z
  .string()
  .describe(
    "The page to operate on. Defaults to the page the user is viewing, which can change between calls — prefer passing explicit page ids."
  );

export const styleValue = z.union([z.string(), z.number()]);
