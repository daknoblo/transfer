import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "transfer-e2e-"));
const server = spawn("./bin/transfer", [], {
  stdio: "inherit",
  env: {
    ...process.env,
    TRANSFER_ADDR: `127.0.0.1:${process.env.TRANSFER_TEST_PORT}`,
    TRANSFER_DATA_DIR: dir,
    TRANSFER_PASSPHRASE: "ephemeral browser test only",
    TRANSFER_PASSPHRASE_FILE: "",
  },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
server.on("error", error => {
  console.error(error);
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = 1;
});
server.on("exit", code => {
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = code || 0;
});
