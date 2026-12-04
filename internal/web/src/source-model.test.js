import test from "node:test";
import assert from "node:assert/strict";
import { applySourceChanges, normalizeLines, rawOffset } from "./source-model.js";

test("unchanged mixed newlines, tabs, whitespace and BOM are preserved", () => {
  const raw = "\ufefffunc main() {\r\n\tfoo()  \n}\r";
  assert.equal(applySourceChanges(raw, []), raw);
  assert.equal(normalizeLines(raw), "\ufefffunc main() {\n\tfoo()  \n}\n");
  assert.equal(rawOffset("a\r\nb", 2), 3);
});

test("editing one line preserves untouched mixed newline sequences", () => {
  const raw = "a\r\n\tb  \nc\rd";
  assert.equal(applySourceChanges(raw, [{ from: 3, to: 4, text: "B" }]), "a\r\n\tB  \nc\rd");
  assert.equal(applySourceChanges("a\r\nb", [{ from: 3, to: 3, text: "\nc" }]), "a\r\nb\r\nc");
});

test("pasting preserves original clipboard bytes including mixed separators", () => {
  const paste = "\tfoo\r\nbar  \rbaz\n";
  assert.equal(applySourceChanges("start\nend", [{ from: 6, to: 9, text: normalizeLines(paste) }], paste), "start\n" + paste);
});

test("multiple edits and UTF-16 positions match the original text", () => {
  assert.equal(applySourceChanges("😀\r\nb\r\nc", [
    { from: 0, to: 2, text: "x" }, { from: 5, to: 6, text: "C" },
  ]), "x\r\nb\r\nC");
});
