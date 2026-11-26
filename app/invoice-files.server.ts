import prisma from "./db.server";
import { localDiskStorage } from "./lib/file-storage";
import { purgeExpiredInvoiceFiles } from "./lib/shop-data";
import { invoiceStorageDir } from "./lib/storage-config";

/** The app's invoice file storage: a folder on the server's disk (see storage-config.ts). */
export const invoiceFiles = localDiskStorage(invoiceStorageDir(process.env));

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

async function sweep() {
  try {
    const deleted = await purgeExpiredInvoiceFiles(prisma, invoiceFiles);
    if (deleted > 0) {
      console.log(JSON.stringify({ event: "invoice_file_retention", deleted }));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[invoices] retention sweep failed: ${message}`);
  }
}

/**
 * Deletes invoice files past their retention period now, then once an hour while the server
 * runs. Called on every authenticated request; only the first call starts anything.
 */
export function startInvoiceRetention(): void {
  if (sweepTimer !== null) return;
  sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS);
  sweepTimer.unref();
  void sweep();
}
