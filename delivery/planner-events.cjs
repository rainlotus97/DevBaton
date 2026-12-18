// Parse only documented output channels. Never forward raw lines, tool arguments,
// results, stderr, reasoning blocks, or the plan attached to the visible reply.
const MAX_LINE = 1024 * 1024;
const MAX_TEXT = 16 * 1024;
const MAX_TOOLS = 128;

function visible(raw) {
  const value = raw.trimStart().replace(/^```(?:json)?\s*(?=\{)/i, '');
  if (!value || /^[`\[<]/.test(value)) return '';
  if (!value.startsWith('{')) return value.split(/[<`{]/, 1)[0];
  // The planner normally writes message first. Match just complete JSON string
  // characters so a split escape, quotation mark or nested "message" stays safe.
  const prefix = /^\{\s*"message"\s*:\s*"((?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*)/.exec(value);
  if (prefix) return JSON.parse('"' + prefix[1] + '"');
  if (/\}\s*(?:```)?\s*$/.test(value)) {
    try {
      const parsed = JSON.parse(value.replace(/\s*```\s*$/, ''));
      if (typeof parsed.message === 'string') return parsed.message;
    } catch { /* a nested object may have ended before the full reply */ }
  }
  return '';
}

function plannerEvents(onEvent) {
  let line = '', dropping = false, partial = '', shown = '', remaining = MAX_TEXT;
  let finalMessage, failed = false;
  const tools = new Map();

  function tool(key, name, status) {
    if (!['running', 'done', 'failed'].includes(status)) return;
    if (typeof key !== 'string' && !Number.isSafeInteger(key)) key = name;
    if (typeof key !== 'string' && !Number.isSafeInteger(key)) return;
    if (String(key).length > 256) return;
    let entry = tools.get(key);
    if (!entry) {
      if (tools.size >= MAX_TOOLS || typeof name !== 'string') return;
      // Opaque local IDs also keep paths or parameters embedded in a CLI's
      // original call ID out of the UI.
      entry = { type: 'tool', id: 'tool-' + (tools.size + 1),
        name: /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name) ? name : 'tool' };
      tools.set(key, entry);
    }
    if (entry.status === status || (entry.status && entry.status !== 'running')) return;
    entry.status = status;
    onEvent({ ...entry });
  }

  function reply(raw, delta = false) {
    if (typeof raw !== 'string') return;
    partial = delta ? (partial + raw).slice(0, MAX_LINE) : raw;
    if (!remaining) return;
    const next = visible(partial).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, MAX_TEXT)
      .replace(/[\uD800-\uDBFF]$/, '');
    if (!next || shown === next) return;
    // Claude sends deltas, then an assistant snapshot, then the same result.
    const text = (next.startsWith(shown) ? next.slice(shown.length) : '\n' + next)
      .slice(0, remaining).replace(/[\uD800-\uDBFF]$/, '');
    shown = next;
    remaining -= text.length;
    if (text) onEvent({ type: 'text', text });
  }

  function block(item) {
    if (item?.type === 'tool_use' || item?.type === 'server_tool_use') tool(item.id, item.name, 'running');
    if (item?.type === 'tool_result') tool(item.tool_use_id, undefined, item.is_error ? 'failed' : 'done');
  }

  function event(value) {
    if (failed || !value || typeof value !== 'object') return;
    const { type, item } = value;
    // Only turn-level failures invalidate a reply. A failed tool can be
    // followed by another tool and a successful answer in the same turn.
    const terminal = !type || type === 'result' || type === 'turn.completed';
    if (type === 'turn.failed' || (terminal && (value.is_error || value.error ||
        /^error(?:_|$)/i.test(value.subtype || '') ||
        (value.status != null && !/^(success|completed|done|ok)$/i.test(value.status))))) {
      failed = true;
      return;
    }
    if (['item.started', 'item.updated', 'item.completed'].includes(type) && item) {
      if (item.type === 'agent_message') {
        if (type === 'item.completed' || type === 'item.updated') reply(item.text);
      } else if (['command_execution', 'mcp_tool_call', 'file_change', 'web_search', 'collab_tool_call'].includes(item.type)) {
        const name = item.type === 'mcp_tool_call' ? item.tool || item.type : item.type;
        const failed = item.status === 'failed' || item.error || (Number.isInteger(item.exit_code) && item.exit_code !== 0);
        tool(item.id, name, failed ? 'failed' : type === 'item.completed' ? 'done' : 'running');
      }
      return;
    }
    if (type === 'stream_event') {
      if (['message_start', 'content_block_start', 'content_block_delta'].includes(value.event?.type)) event(value.event);
      return;
    }
    if (type === 'message_start') { partial = ''; return; }
    if (type === 'content_block_start') {
      block(value.content_block);
      if (value.content_block?.type === 'text') reply(value.content_block.text, true);
      return;
    }
    if (type === 'content_block_delta' && value.delta?.type === 'text_delta') return reply(value.delta.text, true);
    if (type === 'assistant' || type === 'user') {
      const content = value.message?.content;
      if (!Array.isArray(content)) return;
      for (const part of content) {
        if (type === 'assistant' || part?.type === 'tool_result') block(part);
      }
      if (type === 'assistant') {
        const text = content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('');
        if (text) reply(text);
      }
      return;
    }
    if (type === 'tool') return tool(value.id, value.name, value.status);
    if (type === 'tool_use' || type === 'tool_call') return tool(value.tool_id ?? value.id, value.tool_name ?? value.name, 'running');
    if (type === 'tool_result') return tool(value.tool_id ?? value.tool_use_id ?? value.id, value.tool_name ?? value.name,
      value.is_error || ['error', 'failed'].includes(value.status) ? 'failed' : 'done');
    if (value.role && value.role !== 'assistant') return;
    if (type === 'text') return reply(value.text, true);
    if (type === 'message' && value.role === 'assistant') return reply(value.content, !!value.delta);
    if (type && type !== 'result') return;
    if (value.structured_output && typeof value.structured_output.message === 'string') {
      finalMessage = JSON.stringify(value.structured_output);
    } else if (typeof value.result === 'string' || typeof value.response === 'string') {
      finalMessage = typeof value.result === 'string' ? value.result : value.response;
    } else if (typeof value.message === 'string') finalMessage = JSON.stringify(value);
    else return;
    reply(finalMessage);
  }

  function parse(input) {
    let value;
    try { value = JSON.parse(input); } catch { return; }
    event(value);
  }
  function write(chunk) {
    const lines = chunk.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (line.length + lines[i].length > MAX_LINE) dropping = true;
      if (!dropping) line += lines[i];
      if (i < lines.length - 1) {
        if (!dropping) parse(line);
        line = '';
        dropping = false;
      }
    }
  }
  function end() {
    if (line && !dropping) parse(line);
    if (failed) return;
    return finalMessage ?? (partial || undefined);
  }
  return { write, end, get failed() { return failed; } };
}

module.exports = { plannerEvents, visible };
