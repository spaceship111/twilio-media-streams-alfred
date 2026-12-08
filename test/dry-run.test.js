import test from "node:test";
import assert from "node:assert/strict";
import { runDryRun } from "../src/dry-run.js";

test("mocked media path plays µ-law frames and can clear on barge-in", async () => {
  const report = await runDryRun();
  assert.equal(report.ok, true);
  assert.equal(report.twimlUsesConnect, true);
  assert.equal(report.twimlUsesStart, false);
  assert.equal(report.frameBytes, 160);
  assert.ok(report.clearEvents >= 1);
  assert.ok(report.replyFrames >= 1);
  assert.equal(report.staleFrames, 0);
  assert.ok(report.freshFrames >= 1);
  assert.match(report.reply, /evening is clear/i);
});
