// A check result is a list of groups; a group is a list of items, each with
// the problems found for it. `checks` counts the individual assertions made,
// so a report can say how much was looked at, not only what failed.

export function group(id, title) {
  return { id, title, checks: 0, items: [] };
}

/** Adds an item. `problems` is a list of { where, message }. */
export function item(target, text, problems = [], checks = 1) {
  target.items.push({ ok: problems.length === 0, text, problems });
  target.checks += checks;
  return target;
}

export const problemsOf = (target) => target.items.flatMap((entry) => entry.problems);
