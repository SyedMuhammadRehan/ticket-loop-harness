'use strict';
// A tool call as another agent host sends it, read into the shape the guards judge. Codex edits
// files with one apply_patch call that carries the whole patch, and starts agents with spawn_agent.
// Reading these is not support for that host: nothing here shows that it runs the hooks.

const PATCH_TOOL = 'apply_patch';
const SPAWN_TOOL = 'spawn_agent';
// Indented headers count: a patch reader that trims its lines would act on one.
const PATCH_FILE = /^[ \t]*\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/gm;
// A header line this does not know could name a file it would miss.
const KNOWN_HEADER = /^\*\*\* (?:Begin Patch|End Patch|End of File|(?:Add File|Update File|Delete File|Move to):\s*\S.*)$/;

// The files a patch writes, or null when the call is not a patch whose files can be read. A
// caller that gets null judges the call as it would any command.
function patchTargets(input) {
  const patch = input && input.tool_name === PATCH_TOOL && input.tool_input && input.tool_input.command;
  if (typeof patch !== 'string' || !patch.trimStart().startsWith('*** Begin Patch')) return null;
  if (patch.split(/\r?\n/).some((line) => line.trimStart().startsWith('***') && !KNOWN_HEADER.test(line.trim()))) return null;
  const files = [...patch.matchAll(PATCH_FILE)].map((m) => m[1]);
  return files.length ? [...new Set(files)] : null;
}

// A spawn_agent call with its agent type and task under the names the dispatch guard reads.
function dispatchInput(input) {
  const toolInput = (input && input.tool_input) || {};
  if (!input || input.tool_name !== SPAWN_TOOL) return toolInput;
  return {
    ...toolInput,
    subagent_type: toolInput.subagent_type || toolInput.agent_type,
    prompt: typeof toolInput.prompt === 'string' ? toolInput.prompt : toolInput.message,
  };
}

// Codex calls every shell command Bash, and on Windows runs it in PowerShell. Its calls carry a
// turn id, which Claude Code's do not.
function runsBash(input, platform = process.platform) {
  return input.tool_name === 'Bash' && !(input.turn_id !== undefined && platform === 'win32');
}

module.exports = { patchTargets, dispatchInput, runsBash };
