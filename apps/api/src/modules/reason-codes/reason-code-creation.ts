import { z } from 'zod';
const text = (max: number) =>
  z
    .string()
    .refine((v) => !v.includes('\0'))
    .transform((v) => v.normalize('NFC').trim())
    .pipe(z.string().min(1).max(max));
export const reasonCreateSchema = z
  .object({
    module: text(48),
    code: text(48),
    name: text(120),
    requires_note: z.boolean(),
    requires_attachment: z.boolean(),
  })
  .strict();
export const receiptSchema = z
  .object({ id: z.string().uuid(), module: z.string(), code: z.string(), version_no: z.literal(1) })
  .strict();
export type ReasonCreated = z.output<typeof receiptSchema>;
