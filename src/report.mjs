// Text forms of a check result and a backup plan. Lines stay short so the
// report reads in a narrow terminal.

const mark = (ok) => (ok ? "ok  " : "FAIL");

function summary(entry) {
  const facts = entry.facts ?? {};
  switch (entry.id) {
    case "services":
      return `${facts.services ?? 0} services: non-root, read-only, no capabilities`;
    case "headers":
      return `${facts.headers?.length ?? 0} headers on ${entry.items.length} locations, ${facts.servers ?? 0} servers`;
    case "nginx": {
      const api = facts.api?.[0];
      return api ? `server_tokens off; ${api.location} limited to ${api.rate}, burst ${api.burst}` : "server_tokens, rate limits, logs, TLS";
    }
    case "images": {
      const pulled = new Set((facts.images ?? []).filter((image) => !image.builtHere).map((image) => image.reference));
      return `${pulled.size} pulled images pinned by version and digest`;
    }
    case "secrets":
      return `${facts.scanned ?? 0} files scanned; .env ignored, example empty`;
    case "backups":
      return `daily at ${facts.backupAt} UTC, newest ${facts.keep} kept`;
    default:
      return entry.title;
  }
}

/** The check report as lines of text. */
export function formatCheck(result) {
  const lines = [];
  for (const entry of result.groups) {
    const failed = entry.items.filter((row) => !row.ok);
    lines.push(`${mark(failed.length === 0)}  ${entry.title.padEnd(17)} ${summary(entry)}`);
    for (const row of failed) {
      for (const problem of row.problems) lines.push(`        ${problem.where}  ${problem.message}`);
    }
  }
  const { checks, problems } = result.totals;
  lines.push(problems === 0 ? `${checks} checks passed.` : `${problems} ${problems === 1 ? "problem" : "problems"} in ${checks} checks.`);
  return lines;
}

/** The backup plan as lines of text. */
export function formatPlan(plan) {
  const lines = [`Backups run daily at ${plan.backupAt} UTC (service ${plan.service}).`];
  lines.push(`Kept: the newest ${plan.keep}, on the ${plan.volume ?? "(no)"} volume at ${plan.dir}.`);
  lines.push("Next runs:");
  for (const run of plan.runs) lines.push(`  ${run.at}  ${run.file}`);
  lines.push(...plan.dryRun);
  lines.push(`Restore the newest with: ${plan.restore}`);
  return lines;
}
