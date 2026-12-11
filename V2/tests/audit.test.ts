import assert from "node:assert/strict";
import { test } from "node:test";

import { AuditError, auditHosts, challengeFor, checkHost, isPublicAddress, normaliseDomain, runAudit } from "../src/lib/audit/probe";

test("domain input is normalised; IPs and junk are refused", () => {
  assert.equal(normaliseDomain("HTTPS://Example.com:443/path?q"), "example.com");
  assert.throws(() => normaliseDomain("1.2.3.4"), (e: AuditError) => e.code === "IP_NOT_ALLOWED");
  assert.throws(() => normaliseDomain("[::1]"), (e: AuditError) => e.code === "IP_NOT_ALLOWED");
  assert.throws(() => normaliseDomain("localhost"), (e: AuditError) => e.code === "BAD_DOMAIN");
});

test("challenge is per domain and stable", () => {
  const a = challengeFor("example.com");
  assert.equal(a.name, "_northwind-cipher.example.com");
  assert.match(a.value, /^nwc-audit-[0-9a-f]{32}$/);
  assert.equal(challengeFor("EXAMPLE.com.").value, a.value);
  assert.notEqual(challengeFor("example.org").value, a.value);
});

test("only names under the verified domain are checked", () => {
  assert.deepEqual(auditHosts("example.com", ["api.example.com"]), ["example.com", "www.example.com", "api.example.com"]);
  assert.throws(() => auditHosts("example.com", ["example.com.evil.net"]), (e: AuditError) => e.code === "BAD_HOST");
  assert.throws(() => auditHosts("example.com", ["notexample.com"]), (e: AuditError) => e.code === "BAD_HOST");
});

test("private, reserved and mapped addresses are not public", () => {
  for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "100.64.0.1", "192.168.1.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "0.0.0.0", "224.0.0.1"]) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("a host resolving to a private address is refused without any connection", async () => {
  let connected = false;
  const r = await checkHost("intranet.example.com", { lookup: async () => [{ address: "10.0.0.5", family: 4 }], connect: () => { connected = true; throw new Error("must not connect"); } });
  assert.equal(r.status, "refused-private");
  assert.equal(connected, false);
});

test("no record, no audit: nothing is probed", async () => {
  let looked = false;
  await assert.rejects(
    runAudit("example.com", [], { resolveTxt: async () => [["something-else"]], lookup: async () => { looked = true; return []; } }),
    (e: AuditError) => e.code === "NOT_VERIFIED",
  );
  assert.equal(looked, false);
});
