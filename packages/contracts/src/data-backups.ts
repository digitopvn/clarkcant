import { z } from "zod";

/** One copy of a node's data, as the page lists it. Where it is on the node's machine is said, since a person looks for it there. */
export const dataBackupSchema = z.object({
  /** What the command that puts it back calls it. */
  name: z.string().min(1).max(200),
  folder: z.string().min(1).max(4_096),
  createdAt: z.string().max(40),
  bytes: z.number().int().nonnegative(),
  /** How many files could not be read, and so are not in it. */
  unread: z.number().int().nonnegative(),
  /** The command that puts it back, as it runs where this node is installed. */
  restore: z.string().min(1).max(10_000),
});
export type DataBackup = z.infer<typeof dataBackupSchema>;

/** `GET /backups`: the copies kept with the node's data, newest first, and whether one is being made. */
export const dataBackupsSchema = z.object({
  dataDir: z.string().min(1).max(4_096),
  making: z.boolean(),
  backups: z.array(dataBackupSchema).max(50),
});
export type DataBackups = z.infer<typeof dataBackupsSchema>;
