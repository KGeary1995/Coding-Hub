import { describe, expect, it } from 'vitest';
import { findTools, setToolInventory, useToolSearch } from './tool-search';
import type { ConfigInventory } from '../../shared/hub';

const inventory: ConfigInventory = {
  servers: [{ id: 's', name: 'aws-mcp', engine: 'claude', enabled: true, transport: { type: 'stdio', command: 'x', args: [], envVariableNames: [] }, source: { path: '/c', scope: 'user', format: 'json' }, status: 'unknown', origin: 'claude-computer' }],
  extensions: [{ id: 'p', engine: 'claude', name: 'codesign', path: '/p', kind: 'plugin', scope: 'user', preview: '', enabled: null, origin: 'claude-account' }, { id: 'm', engine: 'claude', name: 'CLAUDE.md', path: '/m', kind: 'memory', scope: 'user', preview: '', enabled: null }],
  warnings: [], notes: [{ origin: 'claude-account', text: 'Connectors.', names: ['Gmail'] }],
};

describe('Find a setting in Settings → Tools', () => {
  it('finds servers (on the advanced card), skills, plugins and connectors by name, and nothing before the list is read', () => {
    useToolSearch.setState({ items: null }); expect(findTools('', null)).toEqual([]);
    setToolInventory(inventory);
    expect(findTools('codesign', null)).toEqual([{ section: 'tools', name: 'codesign' }]);
    expect(findTools('aws', null)).toEqual([{ section: 'tools', name: 'aws-mcp', advanced: true }]);
    expect(findTools('gmail', null)).toEqual([{ section: 'tools', name: 'Gmail' }]);
    expect(findTools('claude.md', null)).toEqual([]); expect(findTools('  ', null)).toEqual([]);
  });
});
