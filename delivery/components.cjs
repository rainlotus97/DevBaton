// Adapt the existing DevBaton tools without requiring a second local HTTP server.
const { requireThat } = require('./protocol.cjs');

const localComponents = {
  async call(name, args) {
    requireThat(['app_list_bundles', 'export_component_snapshot', 'read_component_artifact'].includes(name), 'Unknown component operation');
    const result = require('../packages/mcp-server').handleToolCall(name, args);
    requireThat(!result.isError, result.content[0].text);
    return result.structuredContent;
  }
};

module.exports = { localComponents };
