/**
 * Free post-quantum readiness audit (Technical Specification v1.1 §13.1, "domain-verified readiness check").
 *
 * A company proves control of a domain with a DNS TXT record, then gets a report on the public TLS endpoints of
 * that domain: whether they accept hybrid post-quantum key exchange (X25519MLKEM768, SecP256r1MLKEM768), which TLS
 * versions they accept, and what their certificate uses.
 *
 * ── rules this module keeps ──
 *
 *  · No probe without proof. The DNS record must be present at the moment of the check, every time.
 *  · Public addresses only. A host that resolves to any private, loopback, link-local, CGNAT, multicast or reserved
 *    address is refused, and the connection goes to the address that was checked (no second lookup that a
 *    rebinding DNS server could answer differently).
 *  · Ordinary handshakes only: at most four TLS handshakes per host, port 443, no HTTP request, no credentials.
 *  · No downgrade by us: if this server's OpenSSL cannot offer the hybrid groups, the audit refuses to run rather
 *    than report "not supported" for a group it never offered.
 *  · Nothing is stored. The report goes back to the requester and is not logged.
 *
 * The challenge value is derived from the domain, not random and not secret. It does not need to be secret: the
 * proof is that the requester could publish it in the domain's DNS. The report contains only facts that anyone can
 * already observe by connecting to the same public endpoints.
 */
import { createHash, X509Certificate } from "node:crypto";
import { promises as dnsp } from "node:dns";
import net from "node:net";
import tls from "node:tls";

export const RECORD_LABEL = "_northwind-cipher";
export const REPORT_SCHEMA = "nwc.web-audit.v1";
const MAX_EXTRA_HOSTS = 3;
const HANDSHAKE_TIMEOUT_MS = 6000;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export class AuditError extends Error {
  constructor(
    public code: "BAD_DOMAIN" | "IP_NOT_ALLOWED" | "NOT_VERIFIED" | "PROBE_UNAVAILABLE" | "BAD_HOST",
    message: string,
  ) {
    super(message);
  }
}

export function normaliseDomain(input: string): string {
  const raw = String(input ?? "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  if (net.isIP(raw) || net.isIP(raw.replace(/^\[|\]$/g, ""))) {
    throw new AuditError("IP_NOT_ALLOWED", "Enter a domain name. Ownership cannot be proven for an IP address.");
  }
  if (!HOST_RE.test(raw)) throw new AuditError("BAD_DOMAIN", `"${input}" is not a valid domain name.`);
  return raw;
}

export function challengeFor(domain: string): { name: string; type: "TXT"; value: string } {
  const d = normaliseDomain(domain);
  const digest = createHash("sha256").update(`northwind-cipher web audit v1\0${d}`).digest("hex");
  return { name: `${RECORD_LABEL}.${d}`, type: "TXT", value: `nwc-audit-${digest.slice(0, 32)}` };
}

type TxtResolver = (name: string) => Promise<string[][]>;

export async function verifyRecord(domain: string, resolveTxt: TxtResolver = dnsp.resolveTxt): Promise<boolean> {
  const c = challengeFor(domain);
  try {
    const rows = await resolveTxt(c.name);
    return rows.some((chunks) => chunks.join("").trim() === c.value);
  } catch {
    return false;
  }
}

/** Hosts to check: the domain, www, and up to three more names under the verified domain. */
export function auditHosts(domain: string, extra: string[] = []): string[] {
  const d = normaliseDomain(domain);
  const out = [d, `www.${d}`];
  for (const h of extra.slice(0, MAX_EXTRA_HOSTS)) {
    const n = normaliseDomain(h);
    if (n !== d && !n.endsWith(`.${d}`)) throw new AuditError("BAD_HOST", `${n} is not under ${d}. Only names under the verified domain can be checked.`);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

// Everything that is not the public internet. IPv4-mapped IPv6 is checked by its IPv4 form.
const BLOCK = new net.BlockList();
for (const [a, p] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) BLOCK.addSubnet(a, p, "ipv4");
for (const [a, p] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["2001:db8::", 32], ["64:ff9b::", 96], ["100::", 64]] as const) BLOCK.addSubnet(a, p, "ipv6");

export function isPublicAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return !BLOCK.check(mapped[1]!, "ipv4");
  const fam = net.isIP(ip);
  if (!fam) return false;
  return !BLOCK.check(ip, fam === 4 ? "ipv4" : "ipv6");
}

type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;
const defaultLookup: Lookup = (host) => dnsp.lookup(host, { all: true, verbatim: true });

export interface Handshake {
  ok: boolean;
  protocol?: string | null;
  cipher?: string | null;
  error?: string;
}

export interface CertSummary {
  subject: string | null;
  issuer: string | null;
  key: string | null;
  signature_algorithm: string | null;
  valid_to: string;
  days_left: number;
  trusted: boolean;
  trust_error: string | null;
}

export interface HostResult {
  host: string;
  address: string | null;
  status: "checked" | "no-address" | "refused-private" | "unreachable";
  note?: string;
  pq_hybrid: { X25519MLKEM768: Handshake; SecP256r1MLKEM768: Handshake } | null;
  classical_tls13: Handshake | null;
  tls12: Handshake | null;
  certificate: CertSummary | null;
  findings: Finding[];
}

export interface Finding {
  level: "good" | "info" | "warn" | "risk";
  title: string;
  detail: string;
}

type Connect = (opts: tls.ConnectionOptions) => tls.TLSSocket;

function handshake(connect: Connect, address: string, host: string, opts: tls.ConnectionOptions): Promise<{ hs: Handshake; cert?: CertSummary }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: { hs: Handshake; cert?: CertSummary }, s?: tls.TLSSocket) => {
      if (done) return;
      done = true;
      s?.destroy();
      resolve(r);
    };
    let s: tls.TLSSocket;
    try {
      s = connect({ host: address, port: 443, servername: host, rejectUnauthorized: false, ALPNProtocols: ["http/1.1"], ...opts });
    } catch (e) {
      finish({ hs: { ok: false, error: (e as Error).message } });
      return;
    }
    s.setTimeout(HANDSHAKE_TIMEOUT_MS, () => finish({ hs: { ok: false, error: "timed out" } }, s));
    s.once("error", (e: NodeJS.ErrnoException) => finish({ hs: { ok: false, error: e.code ?? e.message } }, s));
    s.once("secureConnect", () => {
      const hs: Handshake = { ok: true, protocol: s.getProtocol(), cipher: s.getCipher()?.name ?? null };
      let cert: CertSummary | undefined;
      try {
        const x = s.getPeerX509Certificate();
        if (x) cert = summariseCert(x, s.authorized, s.authorizationError ? String(s.authorizationError) : null);
      } catch {
        /* certificate details are optional */
      }
      finish({ hs, cert }, s);
    });
  });
}

function summariseCert(x: X509Certificate, trusted: boolean, trustError: string | null): CertSummary {
  const pk = x.publicKey;
  const det = pk.asymmetricKeyDetails ?? {};
  const kind = pk.asymmetricKeyType ?? "unknown";
  const key =
    kind === "rsa" || kind === "rsa-pss"
      ? `RSA-${det.modulusLength ?? "?"}`
      : kind === "ec"
        ? `ECDSA ${det.namedCurve ?? ""}`.trim()
        : kind.toUpperCase();
  const first = (dn: string, k: string) => dn.split("\n").find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1) ?? null;
  const validTo = new Date(x.validTo);
  const sig = (x as unknown as { signatureAlgorithm?: string }).signatureAlgorithm ?? null;
  return {
    subject: first(x.subject, "CN"),
    issuer: first(x.issuer, "O") ?? first(x.issuer, "CN"),
    key,
    signature_algorithm: sig,
    valid_to: validTo.toISOString(),
    days_left: Math.floor((validTo.getTime() - Date.now()) / 86_400_000),
    trusted,
    trust_error: trustError,
  };
}

export function opensslSupportsHybrid(version = process.versions.openssl): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? "");
  return !!m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 5));
}

export async function checkHost(host: string, io: { lookup?: Lookup; connect?: Connect } = {}): Promise<HostResult> {
  const lookup = io.lookup ?? defaultLookup;
  const connect = io.connect ?? ((o: tls.ConnectionOptions) => tls.connect(o));
  const base: HostResult = { host, address: null, status: "checked", pq_hybrid: null, classical_tls13: null, tls12: null, certificate: null, findings: [] };
  let addrs: { address: string; family: number }[];
  try {
    addrs = await lookup(host);
  } catch {
    return { ...base, status: "no-address", note: "The name does not resolve." };
  }
  if (!addrs.length) return { ...base, status: "no-address", note: "The name does not resolve." };
  const priv = addrs.find((a) => !isPublicAddress(a.address));
  if (priv) return { ...base, status: "refused-private", address: priv.address, note: "The name resolves to a private or reserved address, so it was not contacted." };
  const address = addrs[0]!.address;

  const t13 = { minVersion: "TLSv1.3", maxVersion: "TLSv1.3" } as const;
  const x = await handshake(connect, address, host, { ...t13, ecdhCurve: "X25519MLKEM768" });
  const p = await handshake(connect, address, host, { ...t13, ecdhCurve: "SecP256r1MLKEM768" });
  const c = await handshake(connect, address, host, { ...t13, ecdhCurve: "X25519:prime256v1:secp384r1" });
  const t12 = await handshake(connect, address, host, { minVersion: "TLSv1.2", maxVersion: "TLSv1.2" });
  const r: HostResult = {
    ...base,
    address,
    pq_hybrid: { X25519MLKEM768: x.hs, SecP256r1MLKEM768: p.hs },
    classical_tls13: c.hs,
    tls12: t12.hs,
    certificate: c.cert ?? x.cert ?? p.cert ?? t12.cert ?? null,
  };
  if (![x, p, c, t12].some((h) => h.hs.ok)) return { ...r, status: "unreachable", note: `No TLS handshake completed on port 443 (${c.hs.error ?? t12.hs.error ?? "no response"}).` };
  r.findings = findingsFor(r);
  return r;
}

export function findingsFor(r: HostResult): Finding[] {
  const f: Finding[] = [];
  const pq = r.pq_hybrid && (r.pq_hybrid.X25519MLKEM768.ok || r.pq_hybrid.SecP256r1MLKEM768.ok);
  if (pq) {
    const groups = Object.entries(r.pq_hybrid!).filter(([, h]) => h.ok).map(([g]) => g).join(" and ");
    f.push({ level: "good", title: "Post-quantum key exchange accepted", detail: `The server completed TLS 1.3 handshakes offering only ${groups}. Traffic to clients that support these groups is protected against harvest-now, decrypt-later.` });
  } else if (r.classical_tls13?.ok) {
    f.push({ level: "risk", title: "No post-quantum key exchange", detail: "TLS 1.3 works, but the server refused both hybrid groups (X25519MLKEM768, SecP256r1MLKEM768). Traffic recorded today could be decrypted once a large quantum computer exists." });
  }
  if (!r.classical_tls13?.ok && !pq) f.push({ level: "risk", title: "TLS 1.3 not accepted", detail: "Post-quantum key exchange in TLS needs TLS 1.3. Enable TLS 1.3 first." });
  if (r.tls12?.ok) f.push({ level: "info", title: "TLS 1.2 still accepted", detail: "TLS 1.2 has no standard post-quantum key exchange. Clients that fall back to it stay classical. Keep it only while older clients need it." });
  const cert = r.certificate;
  if (cert) {
    f.push({ level: "info", title: `Certificate key: ${cert.key ?? "unknown"} (classical)`, detail: "Every publicly trusted certificate today uses a classical signature. Post-quantum certificates are not yet issued by public CAs, so there is nothing to change now; plan certificate agility so the switch is a configuration change." });
    if (cert.days_left < 0) f.push({ level: "risk", title: "Certificate expired", detail: `It expired on ${cert.valid_to.slice(0, 10)}.` });
    else if (cert.days_left < 30) f.push({ level: "warn", title: "Certificate expires soon", detail: `It expires in ${cert.days_left} days (${cert.valid_to.slice(0, 10)}).` });
    if (!cert.trusted) f.push({ level: "warn", title: "Certificate not trusted by this checker", detail: cert.trust_error ?? "The chain did not verify against the public roots." });
  }
  return f;
}

export interface Report {
  schema: typeof REPORT_SCHEMA;
  domain: string;
  generated: string;
  ownership: { method: "dns-txt"; record: string };
  checker: { node: string; openssl: string; groups_offered: string[] };
  summary: { hosts: number; checked: number; pq_hybrid: number; no_pq: number; not_reachable: number };
  hosts: HostResult[];
  not_tested: string[];
  disclaimer: string;
}

export async function runAudit(domain: string, extra: string[] = [], io: { lookup?: Lookup; connect?: Connect; resolveTxt?: TxtResolver; now?: Date } = {}): Promise<Report> {
  const d = normaliseDomain(domain);
  const hosts = auditHosts(d, extra);
  if (!opensslSupportsHybrid()) throw new AuditError("PROBE_UNAVAILABLE", `The checker's OpenSSL (${process.versions.openssl}) cannot offer hybrid groups, so it will not run rather than report a wrong result.`);
  if (!(await verifyRecord(d, io.resolveTxt))) {
    const c = challengeFor(d);
    throw new AuditError("NOT_VERIFIED", `The TXT record ${c.name} with value ${c.value} was not found. DNS changes can take a few minutes to appear.`);
  }
  const results = await Promise.all(hosts.map((h) => checkHost(h, io)));
  const checked = results.filter((r) => r.status === "checked");
  const pqOk = checked.filter((r) => r.pq_hybrid && (r.pq_hybrid.X25519MLKEM768.ok || r.pq_hybrid.SecP256r1MLKEM768.ok));
  return {
    schema: REPORT_SCHEMA,
    domain: d,
    generated: (io.now ?? new Date()).toISOString(),
    ownership: { method: "dns-txt", record: challengeFor(d).name },
    checker: { node: process.versions.node, openssl: process.versions.openssl, groups_offered: ["X25519MLKEM768", "SecP256r1MLKEM768", "X25519", "P-256", "P-384"] },
    summary: { hosts: results.length, checked: checked.length, pq_hybrid: pqOk.length, no_pq: checked.length - pqOk.length, not_reachable: results.length - checked.length },
    hosts: results,
    not_tested: [
      "Anything not on port 443 of the listed names: mail, VPN, SSH, APIs on other ports and internal systems.",
      "Source code, libraries and installed software. The Citadel endpoint audit and BASTION cover those.",
      "Which group your real clients negotiate: this check offers one group at a time.",
      "Certificate chain signatures beyond the leaf key type.",
    ],
    disclaimer: "A point-in-time technical check of public endpoints, run by Northwind Cipher. It is not a certification, a penetration test or a compliance attestation.",
  };
}
