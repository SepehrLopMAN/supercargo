// Measures the invoice reader on synthetic invoices with known answers.
//
//   npm run invoice:accuracy              report, and exit 1 if worse than the baseline
//   npm run invoice:accuracy -- --write   report, and save it as the new baseline

import { writeFile } from "node:fs/promises";
import { accuracyFixtures } from "../app/lib/invoice-accuracy/fixtures.ts";
import {
  compareWithBaseline,
  formatReport,
  runAccuracy,
  toBaseline,
} from "../app/lib/invoice-accuracy/harness.ts";
import {
  BASELINE_JSON,
  BASELINE_REPORT,
  loadBaseline,
  localSubject,
} from "../app/lib/invoice-accuracy/local-subject.ts";

const write = process.argv.includes("--write");
const report = await runAccuracy(localSubject(), accuracyFixtures());
const markdown = formatReport(report);
console.log(markdown);

if (write) {
  await writeFile(
    BASELINE_JSON,
    `${JSON.stringify(toBaseline(report), null, 2)}\n`,
  );
  await writeFile(
    BASELINE_REPORT,
    [
      "# Invoice reader accuracy",
      "",
      "Measured by `npm run invoice:accuracy` on synthetic invoices generated in code",
      "(`app/lib/invoice-accuracy/`); no real documents. `npm test` fails when a change makes any",
      "invoice read worse than the baseline in `invoice-accuracy-baseline.json` (fewer correct",
      "values or lines, or more wrong values). After an improvement, save a new baseline with",
      "`npm run invoice:accuracy -- --write` and commit both files. Times depend on the machine",
      "and are not part of the check.",
      "",
      markdown,
      "",
    ].join("\n"),
  );
  console.log(`\nBaseline saved to ${BASELINE_JSON}`);
} else {
  const problems = compareWithBaseline(report, await loadBaseline());
  if (problems.length > 0) {
    console.error(`\nWorse than the baseline:\n- ${problems.join("\n- ")}`);
    process.exitCode = 1;
  } else {
    console.log("\nAt or above the baseline.");
  }
}
