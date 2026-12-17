import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, type TestContext } from "node:test";
import { connect } from "node:tls";
import { configuredOllama, privateOllama } from "./ozo-provider.ts";
import { ozoProvider } from "./router.ts";
import type { HostConfig } from "./config.ts";

// Exercises Ozo's real mTLS transport against a real TLS server. Every key and certificate is
// generated here at run time in a temporary folder and removed afterwards; none is committed.

const host = "ozo.home.internal";
const approved = { name: "fixture:local", digest: "a".repeat(64) };
const unapproved = { name: "other:local", digest: "b".repeat(64) };
const installedVersion = "0.40.21";

function hasOpenssl() {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("Ozo mTLS transport", { skip: hasOpenssl() ? false : "openssl is not installed" }, () => {
  let dir: string;
  let server: Server;
  let port: number;
  let fingerprint: string;
  let files: Record<string, string>;
  let interception: string | undefined;
  const read = (name: string) => readFileSync(files[name]!);

  // Some Windows security products (for example Norton Web/Mail Shield) intercept TLS even on
  // loopback and re-sign the server certificate with their own root. The handshake tests then
  // see a certificate that never came from this fixture, and they correctly refuse it. Verification
  // is never relaxed: when the certificate the client receives is not the fixture's own, those
  // tests are skipped with the reason printed, and under CI (CI is set) the suite fails instead.
  function probeInterception(): Promise<string | undefined> {
    return new Promise((resolve) => {
      const socket = connect({ host: "127.0.0.1", port, servername: host, rejectUnauthorized: false }, () => {
        const received = socket.getPeerCertificate().fingerprint256;
        socket.destroy();
        resolve(
          received === fingerprint
            ? undefined
            : "loopback TLS is being intercepted and re-signed by a local security product " +
                "(the server certificate received is not the fixture's); exclude 127.0.0.1 or Node from its TLS/web scanning to run this test",
        );
      });
      socket.on("error", () => {
        resolve(undefined); // Not an interception signal: let the real tests report the failure.
      });
    });
  }
  const handshake = (body: () => Promise<void>) => async (t: TestContext) => {
    if (interception) {
      if (process.env.CI) assert.fail(interception);
      t.skip(interception);
      return;
    }
    await body();
  };

  // Same certificate profile as deploy/ozo-relay/new-ozo-certs.ps1.
  function issue(name: string, subject: string, ca?: string, san?: string, usage?: "serverAuth" | "clientAuth") {
    const args = ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
    args.push("-keyout", join(dir, `${name}.key`), "-out", join(dir, `${name}.crt`));
    args.push("-subj", subject, "-days", "1");
    if (ca) args.push("-CA", join(dir, `${ca}.crt`), "-CAkey", join(dir, `${ca}.key`));
    if (san) args.push("-addext", `subjectAltName=${san}`);
    if (usage) args.push("-addext", "basicConstraints=critical,CA:FALSE", "-addext", `extendedKeyUsage=${usage}`);
    else args.push("-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign");
    execFileSync("openssl", args, { stdio: "ignore" });
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "ozo-mtls-"));
    issue("ca", "/CN=Fixture Ozo CA");
    issue("server", `/CN=${host}`, "ca", `DNS:${host}`, "serverAuth");
    issue("client", "/CN=mission-control", "ca", undefined, "clientAuth");
    issue("rogue-ca", "/CN=Rogue CA");
    issue("rogue-client", "/CN=mission-control", "rogue-ca", undefined, "clientAuth");
    files = Object.fromEntries(
      ["ca", "server", "client", "rogue-client", "rogue-ca"].flatMap((name) => [
        [`${name}.crt`, join(dir, `${name}.crt`)],
        [`${name}.key`, join(dir, `${name}.key`)],
      ]),
    );
    fingerprint = new X509Certificate(read("server.crt")).fingerprint256;
    server = createServer(
      {
        key: read("server.key"),
        cert: read("server.crt"),
        ca: read("ca.crt"),
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        const body =
          req.url === "/api/version"
            ? { version: installedVersion }
            : req.url === "/api/tags"
              ? { models: [approved, unapproved] }
              : undefined;
        if (!body) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
      },
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
    interception = await probeInterception();
  });

  after(() => {
    server?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function provider(overrides: Partial<Parameters<typeof privateOllama>[0]> = {}) {
    return privateOllama({
      host,
      address: "127.0.0.1",
      port,
      fingerprint,
      tls: { ca: read("ca.crt"), cert: read("client.crt"), key: read("client.key") },
      allowed: [approved],
      version: installedVersion,
      ...overrides,
    });
  }
  const signal = () => AbortSignal.timeout(5000);

  it("lists only approved models from a pinned server with a valid client certificate", handshake(async () => {
    assert.deepEqual(await provider().models(signal()), [approved]);
  }));

  it("offers no models when the installed Ollama release is not the pinned one", handshake(async () => {
    assert.deepEqual(await provider({ version: "0.40.19" }).models(signal()), []);
  }));

  it("refuses a server whose certificate does not match the pin", handshake(async () => {
    await assert.rejects(
      provider({ fingerprint: fingerprint.replace(/^[0-9A-F]{2}/, (x) => (x === "00" ? "01" : "00")) }).models(signal()),
      /provider_identity/,
    );
  }));

  it("refuses a server certificate issued for another name", handshake(async () => {
    await assert.rejects(provider({ host: "other.home.internal" }).models(signal()), (error: NodeJS.ErrnoException) =>
      error.code === "ERR_TLS_CERT_ALTNAME_INVALID",
    );
  }));

  it("is refused by the server when the client certificate is from another authority", handshake(async () => {
    await assert.rejects(
      provider({
        tls: { ca: read("ca.crt"), cert: read("rogue-client.crt"), key: read("rogue-client.key") },
      }).models(signal()),
      // The server ends the handshake: an alert or a reset, never an HTTP response.
      (error: NodeJS.ErrnoException) =>
        /^ERR_SSL_|^ECONNRESET$|^EPIPE$/.test(error.code ?? "") || /alert|socket hang up/i.test(error.message),
    );
  }));

  it("fails closed when the endpoint is unavailable", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const unusedPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await assert.rejects(provider({ port: unusedPort }).models(signal()), (error: NodeJS.ErrnoException) =>
      error.code === "ECONNREFUSED",
    );
  });

  it("accepts an operator-pinned Ollama release and refuses a malformed one", () => {
    const env = {
      MC_OZO_INFERENCE: "1",
      MC_OZO_HOST: host,
      MC_OZO_IPV4: "100.100.100.100",
      MC_OZO_CERT_SHA256: fingerprint,
      MC_OZO_CA_FILE: files["ca.crt"],
      MC_OZO_CLIENT_CERT_FILE: files["client.crt"],
      MC_OZO_CLIENT_KEY_FILE: files["client.key"],
      MC_OZO_MODELS: JSON.stringify([approved]),
    };
    assert.ok(configuredOllama(env));
    assert.ok(configuredOllama({ ...env, MC_OZO_OLLAMA_VERSION: installedVersion }));
    for (const bad of ["latest", "0.40", "0.40.21-rc1", " 0.40.21"]) {
      assert.throws(
        () => configuredOllama({ ...env, MC_OZO_OLLAMA_VERSION: bad }),
        /private transport/,
      );
    }
    // The running host builds the provider from the same settings, never in preview or
    // simulation, and an invalid configuration leaves Ozo offline instead of failing requests.
    const live = { previewSession: false } as HostConfig;
    assert.ok(ozoProvider(live, env));
    assert.equal(ozoProvider(live, {}), undefined);
    assert.equal(ozoProvider({ previewSession: true } as HostConfig, env), undefined);
    assert.equal(ozoProvider(live, { ...env, MC_PLATFORM_SIMULATION: "1" }), undefined);
    assert.equal(ozoProvider(live, { ...env, MC_OZO_IPV4: "8.8.8.8" }), undefined);
    const missing = join(dir, "missing.key");
    writeFileSync(join(dir, "empty.key"), "");
    for (const key of [missing, join(dir, "empty.key")]) {
      assert.throws(
        () => configuredOllama({ ...env, MC_OZO_CLIENT_KEY_FILE: key }),
        /transport credentials/,
      );
    }
  });
});
