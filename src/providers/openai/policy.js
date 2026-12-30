import { resolve } from 'node:path';
import { workspaceTools } from './workspace.js';

// Both roles delegate through Skylla. Disable the native command path entirely:
// the sandbox can execute commands that never ask the client for approval.
const disabled = ['shell_tool', 'multi_agent', 'multi_agent_v2', 'code_mode', 'apps', 'plugins', 'hooks'];
export const policyArgs = [
  ...disabled.flatMap(key => ['--disable', key]),
  '-c', 'mcp_servers={}', '-c', 'web_search="disabled"',
];

export const modes = ['acceptEdits', 'manual'];

export function policyFor(mode) {
  if (!modes.includes(mode)) throw new Error('Unsupported Codex mode. Choose ask or manual.');
  return {
    sandbox: 'read-only',
    ephemeral: true, isolatedDynamicTools: true, environments: [], dynamicTools: workspaceTools,
    approvalPolicy: 'on-request', approvalsReviewer: 'user',
  };
}

export async function checkConfig(client, cwd) {
  const { requirements } = await client.request('configRequirements/read', null);
  if (requirements === undefined || requirements?.allowLocal === false || requirements?.allowedPermissionProfiles != null ||
      (requirements?.allowedSandboxModes != null && !requirements.allowedSandboxModes.includes('workspace-write')))
    throw new Error('Managed permissions do not authorize Skylla workspace edits. No prompt was sent.');
  const { config } = await client.request('config/read', { cwd, includeLayers: false, excludeOrigins: true });
  if (config?.web_search !== 'disabled' || Object.keys(config.mcp_servers ?? {}).length ||
      disabled.some(key => config.features?.[key] !== false))
    throw new Error('Codex configuration cannot enforce Skylla tool restrictions. No prompt was sent.');
}

// Validate the actual loaded thread. Managed policy and project configuration can
// change the effective settings even when app-server accepted our arguments.
export async function verifyPolicy(client, started, cwd, mode) {
  const { sandbox, approvalPolicy, approvalsReviewer } = started;
  if (!modes.includes(mode) || started.isolatedDynamicTools !== true ||
      typeof started.cwd !== 'string' || resolve(started.cwd) !== resolve(cwd) ||
      sandbox?.type !== 'readOnly' || sandbox.networkAccess !== false ||
      approvalPolicy !== 'on-request' || approvalsReviewer !== 'user')
    throw new Error('Codex returned an unexpected workspace or permission policy. No prompt was sent.');

  const flags = await client.request('experimentalFeature/list', { threadId: started.thread.id, names: disabled, limit: 100 });
  if (!Array.isArray(flags?.data) || flags.nextCursor ||
      disabled.some(key => flags.data.find(f => f.name === key)?.enabled !== false))
    throw new Error('Codex could not confirm disabled shell, subagent and extension tools. No prompt was sent.');
}
