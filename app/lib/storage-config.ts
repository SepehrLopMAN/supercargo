// Where invoice files are kept on disk, from the environment.

import { isAbsolute, resolve } from "node:path";

export const DEFAULT_INVOICE_STORAGE_DIR = "uploads/invoices";

/**
 * `INVOICE_STORAGE_DIR` when set (relative paths are taken from the working directory),
 * otherwise `uploads/invoices` in the working directory, which git ignores.
 */
export function invoiceStorageDir(
  env: Record<string, string | undefined>,
  cwd: string = process.cwd(),
): string {
  const configured = env.INVOICE_STORAGE_DIR?.trim();
  const dir =
    configured && configured.length > 0
      ? configured
      : DEFAULT_INVOICE_STORAGE_DIR;
  return isAbsolute(dir) ? resolve(dir) : resolve(cwd, dir);
}
