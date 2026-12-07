import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import test from "node:test";

const exec = promisify(execFile);
const image = process.env.TRANSFER_TEST_IMAGE || "transfer:smoke";
const passphrase = "container-smoke-test-only-passphrase";
const headers = { "X-Transfer-Request": "1" };

async function docker(...args) {
  const { stdout } = await exec("docker", args, { timeout: 60_000, maxBuffer: 4 << 20 });
  return stdout.trim();
}

async function inspect(container) {
  return JSON.parse(await docker("inspect", container))[0];
}

function address(container) {
  return `http://127.0.0.1:${container.NetworkSettings.Ports["8080/tcp"][0].HostPort}`;
}

async function request(base, path, method = "GET", body, extraHeaders = {}) {
  const response = await fetch(base + path, {
    method, body, headers: { ...headers, ...extraHeaders }, signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    assert.fail(`${method} ${path}: HTTP ${response.status} ${await response.text()}`);
  }
  return response;
}

async function json(base, path, body) {
  return (await request(base, path, "POST", JSON.stringify(body), {
    "Content-Type": "application/json",
  })).json();
}

async function ready(container, base) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const state = (await inspect(container)).State;
    assert.ok(state.Running, `container exited: ${await docker("logs", container)}`);
    try {
      const response = await fetch(base + "/healthz", { signal: AbortSignal.timeout(1000) });
      if (response.status === 204) {
        await docker("exec", container, "/app/transfer", "-healthcheck");
        return;
      }
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== "TimeoutError") throw error;
    }
    await delay(200);
  }
  assert.fail(`container never became healthy: ${await docker("logs", container)}`);
}

test("Compose has one service and requires the environment passphrase", async () => {
  const args = ["compose", "--file", "deploy/docker-compose.example.yml", "config", "--format", "json"];
  await assert.rejects(exec("docker", args, {
    env: { ...process.env, TRANSFER_PASSPHRASE: "" }, timeout: 10_000,
  }), error => error.code === 1 && error.stderr.includes("Passphrase in .env setzen"));
  const { stdout } = await exec("docker", args, {
    env: { ...process.env, TRANSFER_PASSPHRASE: passphrase }, timeout: 10_000,
  });
  const compose = JSON.parse(stdout);
  assert.deepEqual(Object.keys(compose.services), ["transfer"]);
  assert.deepEqual(compose.services.transfer.environment, { TRANSFER_PASSPHRASE: passphrase });
  assert.equal(compose.secrets, undefined);
  assert.equal(compose.services.transfer.labels, undefined);
  assert.ok(Object.values(compose.networks || {}).every(network => !network.external));
});

for (const readOnly of [false, true]) {
  test(`fresh named volume, nonroot, read_only=${readOnly}`, { timeout: 150_000 }, async () => {
    const name = `transfer-smoke-${randomUUID()}`;
    const volume = `${name}-data`;
    let pendingUpload;
    let uploadError;
    await docker("volume", "create", volume);
    try {
      await docker("run", "--detach", "--name", name,
        ...(readOnly ? ["--read-only"] : []),
        "--publish", "127.0.0.1::8080",
        "--env", `TRANSFER_PASSPHRASE=${passphrase}`,
        "--volume", `${volume}:/data`, image);
      const container = await inspect(name);
      const initialDiff = await docker("diff", name);
      assert.equal(container.Config.User, "65532:65532");
      assert.equal(container.HostConfig.ReadonlyRootfs, readOnly);
      assert.ok(!container.HostConfig.Tmpfs || Object.keys(container.HostConfig.Tmpfs).length === 0);
      assert.ok(container.Config.Healthcheck.Test.includes("-healthcheck"));
      assert.equal(container.Mounts.find(m => m.Destination === "/data").Name, volume);
      let base = address(container);
      await ready(name, base);
      const settings = await (await request(base, "/api/config")).json();
      assert.equal(settings.max_file_size, 5 * 1024 ** 3);
      assert.equal(settings.chunk_size, 50 * 1024 ** 2);

      const source = "\ufeffcontainer paste\r\n\tkeeps exact bytes  \n";
      const entry = await json(base, "/api/entries", { type: "code", content: source, title: "Smoke paste" });
      assert.equal(Buffer.from(await (await request(base, `/raw/${entry.id}`)).arrayBuffer()).toString("utf8"), source);
      const data = Buffer.alloc(settings.chunk_size + 17, 0x71);
      const file = await json(base, `/api/entries/${entry.id}/files`, { name: "smoke.bin", size: data.length });
      const uploadPath = `/api/entries/${entry.id}/files/${file.id}`;
      for (let offset = 0; offset < data.length; offset += settings.chunk_size) {
        const response = await request(base, uploadPath, "PUT", data.subarray(offset, offset + settings.chunk_size), {
          "Upload-Offset": String(offset), "Content-Type": "application/octet-stream",
        });
        assert.equal(Number(response.headers.get("Upload-Offset")), Math.min(offset + settings.chunk_size, data.length));
      }
      assert.equal((await json(base, `${uploadPath}/complete`, {})).complete, true);
      assert.deepEqual(Buffer.from(await (await request(base, `${uploadPath}/download`)).arrayBuffer()), data);

      let interrupted;
      if (readOnly) {
        interrupted = await json(base, `/api/entries/${entry.id}/files`, { name: "interrupted.bin", size: 4096 });
        pendingUpload = http.request(base + `/api/entries/${entry.id}/files/${interrupted.id}`, {
          method: "PUT", headers: { ...headers, "Upload-Offset": "0", "Content-Length": "4096" },
        });
        // SIGTERM must leave an in-flight, unacknowledged chunk resumable.
        pendingUpload.on("error", error => { uploadError = error; });
        pendingUpload.write(Buffer.alloc(1));
        let started = false;
        for (let attempt = 0; attempt < 30; attempt++) {
          assert.equal(uploadError, undefined, `stalled upload failed early: ${uploadError}`);
          const { stdout } = await exec("docker", ["cp", `${name}:/data/blobs/${interrupted.id}`, "-"], {
            encoding: "buffer", timeout: 10_000, maxBuffer: 1 << 20,
          });
          if (stdout.includes(Buffer.from(".pending-"))) {
            started = true;
            break;
          }
          await delay(100);
        }
        assert.ok(started, "stalled upload never reached encrypted temporary-file write");
      }
      try {
        assert.equal(await docker("diff", name), initialDiff, "application wrote outside its data volume");
        await docker("stop", "--time", "40", name);
      } finally {
        pendingUpload?.destroy();
      }
      const stopped = await inspect(name);
      assert.equal(stopped.State.ExitCode, 0, `unclean shutdown: ${await docker("logs", name)}`);
      const startup = (await docker("logs", name)).split("\n").map(line => JSON.parse(line))
        .find(line => line.msg === "Transfer gestartet");
      const offset = new Intl.DateTimeFormat("en", {
        timeZone: "Europe/Berlin", timeZoneName: "longOffset",
      }).formatToParts(new Date(startup.time)).find(part => part.type === "timeZoneName").value.replace("GMT", "");
      assert.ok(startup.time.endsWith(offset), `Berlin timezone missing: ${startup.time}`);

      await docker("start", name);
      base = address(await inspect(name));
      await ready(name, base);
      assert.equal(Buffer.from(await (await request(base, `/raw/${entry.id}`)).arrayBuffer()).toString("utf8"), source);
      assert.deepEqual(Buffer.from(await (await request(base, `${uploadPath}/download`)).arrayBuffer()), data);
      if (interrupted) {
        const restored = await (await request(base, `/api/entries/${entry.id}`)).json();
        assert.equal(restored.files.find(f => f.id === interrupted.id).offset, 0);
        const path = `/api/entries/${entry.id}/files/${interrupted.id}`;
        const bytes = Buffer.alloc(4096, 0x73);
        await request(base, path, "PUT", bytes, { "Upload-Offset": "0" });
        await json(base, `${path}/complete`, {});
        assert.deepEqual(Buffer.from(await (await request(base, `${path}/download`)).arrayBuffer()), bytes);
      }
      await docker("stop", "--time", "40", name);
      assert.equal((await inspect(name)).State.ExitCode, 0);
    } finally {
      pendingUpload?.destroy();
      await docker("rm", "--force", name);
      await docker("volume", "rm", volume);
    }
  });
}
