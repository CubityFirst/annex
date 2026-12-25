export const groupOf = ({ heldOut, regression }) => (heldOut ? "held-out" : regression ? "regression" : "tuned");

// Markdown tables of how many runs avoided each failure, per variant.
export function report(cases, rows) {
  const labels = [...new Set(rows.map((row) => row.label))];
  const cell = (id, label) => {
    const scored = rows.filter((row) => row.case === id && row.label === label && !row.trouble);
    if (!scored.length) return "-";
    const avoided = scored.filter((row) => !row.failures.length).length;
    const unfinished = scored.filter((row) => !row.done).length;
    return `${avoided}/${scored.length}${unfinished ? ` (${unfinished} unfinished)` : ""}`;
  };
  const table = (title, name) => [
    `${title}: runs that avoided the failure`, "",
    `| Case | ${labels.join(" | ")} |`, `|---|${labels.map(() => "---|").join("")}`,
    ...cases.filter((item) => groupOf(item) === name).map(({ id }) => `| ${id} | ${labels.map((label) => cell(id, label)).join(" | ")} |`), "",
  ];
  const names = [...new Set(rows.flatMap((row) => Object.keys(row.seen ?? {})))];
  const anywhere = (name, label) => {
    const scored = rows.filter((row) => row.label === label && row.seen);
    return `${scored.filter((row) => row.seen[name]).length}/${scored.length}`;
  };
  const errors = rows.filter((row) => row.trouble).length;
  return [
    ...table("Tuned", "tuned"),
    ...table("Held out", "held-out"),
    ...table("Regression checks", "regression"),
    "Runs in which each failure turned up at all, whatever the case was about", "",
    `| Failure | ${labels.join(" | ")} |`, `|---|${labels.map(() => "---|").join("")}`,
    ...names.map((name) => `| ${name} | ${labels.map((label) => anywhere(name, label)).join(" | ")} |`), "",
    ...(errors ? [`${errors} runs hit an error and are not counted.`] : []),
  ].join("\n");
}
