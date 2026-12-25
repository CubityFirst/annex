// Turns Claude Code's stream-json output into a flat list of tool calls.

const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => part?.text ?? "").join("\n")
      : "";

export function parseTranscript(raw) {
  const calls = [];
  const byId = new Map();
  const results = [];
  let init = null;
  for (const line of raw.split("\n")) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === "system" && event.subtype === "init") init = event;
    if (event.type === "result") results.push(event);
    for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
      if (block.type === "tool_use") {
        const call = { tool: block.name, input: block.input ?? {}, output: "", isError: false };
        byId.set(block.id, call);
        calls.push(call);
      } else if (block.type === "tool_result" && byId.has(block.tool_use_id)) {
        const call = byId.get(block.tool_use_id);
        call.output = textOf(block.content);
        call.isError = Boolean(block.is_error);
      }
    }
  }
  return { init, calls, results, answer: results.at(-1)?.result ?? "" };
}

export const isShell = (call) => call.tool === "Bash" || call.tool === "PowerShell";
export const commandOf = (call) => (isShell(call) ? (call.input.command ?? "") : "");
