// The accuracy check: the local reader on every synthetic invoice must stay at or above the
// committed baseline (docs/testing/invoice-accuracy-baseline.json). Runs real OCR.

import assert from "node:assert/strict";
import { test } from "node:test";
import { accuracyFixtures } from "./fixtures.ts";
import { compareWithBaseline, runAccuracy } from "./harness.ts";
import { loadBaseline, localSubject } from "./local-subject.ts";

test(
  "the local reader is at or above the accuracy baseline",
  { timeout: 300_000 },
  async () => {
    const report = await runAccuracy(localSubject(), accuracyFixtures());
    assert.deepEqual(compareWithBaseline(report, await loadBaseline()), []);
  },
);
