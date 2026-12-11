import { NextResponse } from "next/server";
import { z } from "zod";

import { AuditError, challengeFor, runAudit } from "@/lib/audit/probe";
import { rateBucket, requestContext } from "@/lib/auth/request";
import { db, portalConfigured } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("challenge"), domain: z.string().min(3).max(253) }),
  z.object({ action: z.literal("run"), domain: z.string().min(3).max(253), hosts: z.array(z.string().max(253)).max(3).optional() }),
]);

/**
 * Free post-quantum readiness audit. Two steps:
 *
 *   challenge: returns the DNS TXT record that proves control of the domain.
 *   run:       checks that record is present right now, then probes the domain's public TLS endpoints.
 *
 * Rate limited per network prefix: 10 runs an hour through the shared limiter when the database is configured,
 * and through an in-process window otherwise (per instance, so it is a floor, not a guarantee). Nothing about the
 * request or the report is stored.
 */
const local = new Map<string, number[]>();
function localAllow(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const hits = (local.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) return false;
  hits.push(now);
  local.set(key, hits);
  return true;
}

async function allowed(action: string, limit: number): Promise<boolean> {
  const ctx = await requestContext();
  const bucket = rateBucket(`audit-${action}`, ctx);
  if (portalConfigured()) {
    const { data, error } = await db().rpc("consume_rate_limit", { p_bucket: bucket, p_limit: limit, p_window: "1 hour" });
    if (!error) return !!data;
    console.error("[audit] limiter unavailable", error.message);
  }
  return localAllow(bucket, limit, 3_600_000);
}

const STATUS: Record<AuditError["code"], number> = { BAD_DOMAIN: 400, BAD_HOST: 400, IP_NOT_ALLOWED: 400, NOT_VERIFIED: 403, PROBE_UNAVAILABLE: 503 };

export async function POST(request: Request) {
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await request.json());
  } catch {
    return NextResponse.json({ ok: false, error: "Send a domain name." }, { status: 400 });
  }
  try {
    if (body.action === "challenge") {
      if (!(await allowed("challenge", 60))) return NextResponse.json({ ok: false, error: "Too many requests from this network. Try again later." }, { status: 429 });
      return NextResponse.json({ ok: true, record: challengeFor(body.domain) });
    }
    if (!(await allowed("run", 10))) return NextResponse.json({ ok: false, error: "Too many audits from this network. Try again in an hour." }, { status: 429 });
    const report = await runAudit(body.domain, body.hosts ?? []);
    return NextResponse.json({ ok: true, report }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof AuditError) {
      const extra = e.code === "NOT_VERIFIED" ? { record: challengeFor(body.domain) } : {};
      return NextResponse.json({ ok: false, code: e.code, error: e.message, ...extra }, { status: STATUS[e.code] });
    }
    console.error("[audit] failed", (e as Error).message);
    return NextResponse.json({ ok: false, error: "The audit could not be completed. Try again." }, { status: 500 });
  }
}
