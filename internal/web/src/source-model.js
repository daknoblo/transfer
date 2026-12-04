export function normalizeLines(text) {
  return text.replace(/\r\n?|\n/g, "\n");
}

export function rawOffset(text, normalizedOffset) {
  let raw = 0;
  for (let normalized = 0; normalized < normalizedOffset && raw < text.length; normalized++) {
    if (text[raw] === "\r" && text[raw + 1] === "\n") raw++;
    raw++;
  }
  return raw;
}

export function applySourceChanges(raw, changes, pasted = null) {
  const separator = raw.match(/\r\n|\r|\n/)?.[0] || "\n";
  for (let i = changes.length - 1; i >= 0; i--) {
    const change = changes[i];
    const inserted = changes.length === 1 && pasted !== null && normalizeLines(pasted) === change.text
      ? pasted
      : change.text.replace(/\n/g, separator);
    raw = raw.slice(0, rawOffset(raw, change.from)) + inserted + raw.slice(rawOffset(raw, change.to));
  }
  return raw;
}
