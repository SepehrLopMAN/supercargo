-- CreateTable
CREATE TABLE "InvoiceDecision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "flagValues" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "InvoiceDecision_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "InvoiceDecision_invoiceId_shopId_fkey" FOREIGN KEY ("invoiceId", "shopId") REFERENCES "Invoice" ("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "InvoiceDecision_invoiceId_shopId_idx" ON "InvoiceDecision"("invoiceId", "shopId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceDecision_invoiceId_flagKey_key" ON "InvoiceDecision"("invoiceId", "flagKey");
