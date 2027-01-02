export const BUILTIN_TOOL = {
  shell: 'shell',
  sessionFileList: 'session_file_list',
  sessionFileRead: 'session_file_read',
  sessionFileWrite: 'session_file_write',
  sessionFileDelete: 'session_file_delete',
  readSkill: 'read_skill',
  readToolResult: 'read_tool_result',
} as const

export const HOST_TOOL = {
  projectDiff: 'project_diff',
  runProjectCheck: 'run_project_check',
  nameDiscussion: 'name_discussion',
  listAgentCapabilities: 'list_agent_capabilities',
  createAgent: 'create_agent',
  addAgentFromLibrary: 'add_agent_from_library',
  proposeAgentTemplate: 'propose_agent_template',
  updateAgent: 'update_agent',
  removeAgent: 'remove_agent',
  proposePluginSetup: 'propose_plugin_setup',
  askPeer: 'ask_peer',
  escalateToCoordinator: 'escalate_to_coordinator',
  callAgent: 'call_agent',
  teamMeeting: 'team_meeting',
} as const
