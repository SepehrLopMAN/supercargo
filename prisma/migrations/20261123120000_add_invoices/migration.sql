-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "purchaseOrderName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'uploaded',
    "invoiceNo" TEXT,
    "invoiceDate" TEXT,
    "currency" TEXT,
    "subtotal" TEXT,
    "tax" TEXT,
    "shipping" TEXT,
    "total" TEXT,
    "fileName" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "storageKey" TEXT,
    "fileDeletedAt" DATETIME,
    "approvedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Invoice_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InvoiceLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT,
    "supplierSku" TEXT,
    "quantity" TEXT,
    "unitPrice" TEXT,
    "lineTotal" TEXT,
    "confidence" TEXT,
    "flag" TEXT,
    "poLineId" TEXT,
    CONSTRAINT "InvoiceLine_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "InvoiceLine_invoiceId_shopId_fkey" FOREIGN KEY ("invoiceId", "shopId") REFERENCES "Invoice" ("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Invoice_shopId_createdAt_idx" ON "Invoice"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "Invoice_status_approvedAt_idx" ON "Invoice"("status", "approvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_id_shopId_key" ON "Invoice"("id", "shopId");

-- CreateIndex
CREATE INDEX "InvoiceLine_invoiceId_shopId_idx" ON "InvoiceLine"("invoiceId", "shopId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceLine_invoiceId_position_key" ON "InvoiceLine"("invoiceId", "position");

