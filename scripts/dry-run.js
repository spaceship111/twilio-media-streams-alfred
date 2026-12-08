import { runDryRun } from "../src/dry-run.js";

try {
  const report = await runDryRun();
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error?.stack || error?.message || error);
  process.exit(1);
}
