// /audit: free domain-verified post-quantum readiness check. Talks only to /api/audit on this origin.
// Every value from the server is written with textContent, never as HTML.
(() => {
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; };
  const form = $("#au-form"), domainIn = $("#au-domain"), step2 = $("#au-step2"), out = $("#au-report"), msg = $("#au-msg");
  if (!form) return;
  let domain = "", report = null;

  const say = (text, bad) => { msg.textContent = text || ""; msg.classList.toggle("is-bad", !!bad); };
  const post = async (body) => {
    const r = await fetch("/api/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let j = {}; try { j = await r.json(); } catch { /* empty */ }
    return { status: r.status, ...j };
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    say("Preparing your record…");
    const r = await post({ action: "challenge", domain: domainIn.value });
    if (!r.ok) return say(r.error || "That did not work. Check the domain and try again.", true);
    domain = domainIn.value.trim();
    $("#au-rec-name").textContent = r.record.name;
    $("#au-rec-value").textContent = r.record.value;
    step2.hidden = false; out.hidden = true; say("");
    step2.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-copy-from]");
    if (!b) return;
    navigator.clipboard?.writeText($(b.dataset.copyFrom).textContent).then(() => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1400); });
  });

  $("#au-run").addEventListener("click", async () => {
    const btn = $("#au-run");
    const hosts = $("#au-hosts").value.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean).slice(0, 3);
    btn.disabled = true; say("Checking the DNS record, then running up to four TLS handshakes per host. This takes up to a minute.");
    try {
      const r = await post({ action: "run", domain, hosts });
      if (!r.ok) return say(r.error || "The audit could not run.", true);
      report = r.report; say(""); render(report);
    } catch { say("The audit could not be completed. Try again.", true); }
    finally { btn.disabled = false; }
  });

  const LEVEL = { good: "Good", info: "Note", warn: "Attention", risk: "Risk" };
  const yes = (h) => (h && h.ok ? "Accepted" : "Refused");

  function render(rep) {
    out.replaceChildren();
    const head = el("div", "au-rhead");
    head.append(el("p", "eyebrow", "Readiness report"), el("h2", "h2", rep.domain));
    const meta = el("p", "au-meta", `Generated ${rep.generated.replace("T", " ").slice(0, 16)} UTC · ownership proven by DNS TXT at ${rep.ownership.record} · checker OpenSSL ${rep.checker.openssl}`);
    head.append(meta);
    const s = rep.summary;
    const stats = el("div", "au-stats");
    for (const [n, label] of [[s.pq_hybrid, "hosts accept post-quantum key exchange"], [s.no_pq, "hosts reachable without it"], [s.not_reachable, "names not checked or not reachable"]]) {
      const c = el("div", "au-stat"); c.append(el("b", null, n), el("span", null, label)); stats.append(c);
    }
    out.append(head, stats);

    for (const h of rep.hosts) {
      const sec = el("section", "au-host");
      sec.append(el("h3", "h3", h.host), el("p", "au-meta", h.address ? `Address ${h.address}` : ""));
      if (h.status !== "checked") { sec.append(el("p", "au-note", h.note || h.status)); out.append(sec); continue; }
      const t = el("table", "tiers au-table");
      const tb = el("tbody");
      const row = (k, v) => { const tr = el("tr"); tr.append(el("th", null, k), el("td", null, v)); tb.append(tr); };
      row("TLS 1.3 + X25519MLKEM768 (hybrid)", yes(h.pq_hybrid?.X25519MLKEM768));
      row("TLS 1.3 + SecP256r1MLKEM768 (hybrid)", yes(h.pq_hybrid?.SecP256r1MLKEM768));
      row("TLS 1.3, classical groups", yes(h.classical_tls13));
      row("TLS 1.2", yes(h.tls12));
      if (h.certificate) {
        const c = h.certificate;
        row("Certificate", `${c.subject ?? "?"} · issued by ${c.issuer ?? "?"}`);
        row("Certificate key / signature", `${c.key ?? "?"}${c.signature_algorithm ? " · " + c.signature_algorithm : ""}`);
        row("Certificate expiry", `${c.valid_to.slice(0, 10)} (${c.days_left} days)${c.trusted ? "" : " · not trusted"}`);
      }
      t.append(tb); sec.append(t);
      const ul = el("ul", "au-findings");
      for (const f of h.findings) { const li = el("li", `au-f au-f--${f.level}`); li.append(el("b", null, `${LEVEL[f.level]}: ${f.title}`), el("span", null, f.detail)); ul.append(li); }
      sec.append(ul); out.append(sec);
    }
    const nt = el("section", "au-host");
    nt.append(el("h3", "h3", "Not tested"));
    const ul = el("ul", "au-list"); for (const x of rep.not_tested) ul.append(el("li", null, x)); nt.append(ul);
    nt.append(el("p", "au-note", rep.disclaimer));
    const acts = el("div", "actions");
    const dl = (name, type, text) => { const a = el("button", "btn btn--ghost btn--sm", name); a.type = "button"; a.addEventListener("click", () => { const u = URL.createObjectURL(new Blob([text], { type })); const l = document.createElement("a"); l.href = u; l.download = `${rep.domain}-pq-readiness.${type.includes("json") ? "json" : "md"}`; l.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); }); return a; };
    acts.append(dl("Download JSON", "application/json", JSON.stringify(rep, null, 2)), dl("Download Markdown", "text/markdown", markdown(rep)));
    const pr = el("button", "btn btn--ghost btn--sm", "Print"); pr.type = "button"; pr.addEventListener("click", () => window.print()); acts.append(pr);
    const call = el("a", "btn btn--sm", "Talk to us about the results"); call.href = "https://cal.com/coolnwc"; call.target = "_blank"; call.rel = "noopener"; acts.append(call);
    nt.append(acts); out.append(nt);
    out.hidden = false; out.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function markdown(rep) {
    const L = [`# Post-quantum readiness report: ${rep.domain}`, "", `Generated ${rep.generated} by Northwind Cipher. Ownership proven by DNS TXT at \`${rep.ownership.record}\`. Checker: Node ${rep.checker.node}, OpenSSL ${rep.checker.openssl}.`, ""];
    L.push(`Summary: ${rep.summary.pq_hybrid} of ${rep.summary.checked} reachable hosts accept hybrid post-quantum key exchange; ${rep.summary.not_reachable} names not checked or not reachable.`, "");
    for (const h of rep.hosts) {
      L.push(`## ${h.host}`, "");
      if (h.status !== "checked") { L.push(h.note || h.status, ""); continue; }
      L.push("| Check | Result |", "|---|---|");
      L.push(`| TLS 1.3 + X25519MLKEM768 | ${yes(h.pq_hybrid?.X25519MLKEM768)} |`, `| TLS 1.3 + SecP256r1MLKEM768 | ${yes(h.pq_hybrid?.SecP256r1MLKEM768)} |`, `| TLS 1.3 classical | ${yes(h.classical_tls13)} |`, `| TLS 1.2 | ${yes(h.tls12)} |`);
      if (h.certificate) L.push(`| Certificate | ${h.certificate.subject} · ${h.certificate.issuer} · ${h.certificate.key} · expires ${h.certificate.valid_to.slice(0, 10)} |`);
      L.push("");
      for (const f of h.findings) L.push(`- **${LEVEL[f.level]}: ${f.title}.** ${f.detail}`);
      L.push("");
    }
    L.push("## Not tested", "", ...rep.not_tested.map((x) => `- ${x}`), "", `_${rep.disclaimer}_`, "");
    return L.join("\n");
  }
})();
