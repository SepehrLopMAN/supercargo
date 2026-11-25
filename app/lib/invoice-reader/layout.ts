// Groups positioned text (a PDF's text layer, or OCR words) into rows and cells, then lines the
// cells up under the table header's columns, so the same table reader can read them.
//
// Coordinates are layout positions in points or pixels, top-down. They only decide which words
// belong together; no amount is ever computed from them.

import { headerMapping } from "./columns.ts";
import type { Cell } from "./table.ts";

export interface TextItem {
  text: string;
  x: number;
  /** Top edge, growing downwards. */
  y: number;
  width: number;
  height: number;
  /** 0–100. */
  confidence: number;
}

interface PlacedCell extends Cell {
  x0: number;
  x1: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Items whose vertical centres are within half a line height of each other share a row. */
export function groupRows(items: TextItem[]): TextItem[][] {
  const visible = items.filter((item) => item.text.trim() && item.height > 0);
  const lineHeight = median(visible.map((item) => item.height)) || 1;
  const sorted = [...visible].sort(
    (a, b) => a.y + a.height / 2 - (b.y + b.height / 2) || a.x - b.x,
  );
  const rows: { centre: number; items: TextItem[] }[] = [];
  for (const item of sorted) {
    const centre = item.y + item.height / 2;
    const row = rows.at(-1);
    if (row && Math.abs(centre - row.centre) <= lineHeight / 2) {
      row.items.push(item);
      row.centre =
        row.items.reduce((sum, i) => sum + i.y + i.height / 2, 0) /
        row.items.length;
    } else {
      rows.push({ centre, items: [item] });
    }
  }
  return rows.map((row) => row.items.sort((a, b) => a.x - b.x));
}

/**
 * Joins the items of one row into cells: words closer than about one character height are
 * the same cell ("Glass jar 250ml"), a wider gap starts the next one.
 */
export function rowCells(row: TextItem[]): PlacedCell[] {
  const cells: PlacedCell[] = [];
  for (const item of row) {
    const last = cells.at(-1);
    const gap = last ? item.x - last.x1 : Infinity;
    if (last && gap < item.height * 0.9) {
      last.text = `${last.text} ${item.text.trim()}`;
      last.x1 = Math.max(last.x1, item.x + item.width);
      last.confidence = Math.min(last.confidence, item.confidence);
    } else {
      cells.push({
        text: item.text.trim(),
        x0: item.x,
        x1: item.x + item.width,
        confidence: item.confidence,
      });
    }
  }
  return cells;
}

/**
 * Rows of cells for the table reader. Rows from the table header on are re-cut into the
 * header's columns: each cell goes to the column whose span contains its centre (spans meet
 * halfway between neighbouring header cells), and cells landing in the same column are joined.
 */
export function layoutRows(items: TextItem[]): Cell[][] {
  const rows = groupRows(items).map(rowCells);
  const headerIndex = rows.findIndex(
    (row) => headerMapping(row.map((cell) => cell.text)) !== null,
  );
  if (headerIndex < 0)
    return rows.map((row) =>
      row.map(({ text, confidence }) => ({ text, confidence })),
    );

  const header = rows[headerIndex];
  const bounds = header.map((cell, i) => {
    const left = i === 0 ? -Infinity : (header[i - 1].x1 + cell.x0) / 2;
    const right =
      i === header.length - 1 ? Infinity : (cell.x1 + header[i + 1].x0) / 2;
    return { left, right };
  });
  const columnOf = (cell: PlacedCell) => {
    const centre = (cell.x0 + cell.x1) / 2;
    const index = bounds.findIndex((b) => centre >= b.left && centre < b.right);
    return index < 0 ? bounds.length - 1 : index;
  };

  return rows.map((row, r) => {
    if (r < headerIndex)
      return row.map(({ text, confidence }) => ({ text, confidence }));
    const out: Cell[] = header.map(() => ({ text: "", confidence: 100 }));
    for (const cell of row) {
      // A totals label and its amount may share a column ("Subtotal 100.00"); the table
      // reader reads the label and the amount after it from the joined text.
      const column = columnOf(cell);
      const target = out[column];
      target.text = target.text ? `${target.text} ${cell.text}` : cell.text;
      target.confidence = Math.min(target.confidence, cell.confidence);
    }
    return out;
  });
}
