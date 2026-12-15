/**
 * Vico 平台 ToolKit — 聚合所有工具定义。
 *
 * 每个工具完整定义（schema、类型、render、display）在其独立的 .tool.ts 文件中，
 * 此处仅做 defineToolkit 组装。
 */
import {defineToolkit} from '@assistant-ui/react';
import {getWeatherTool} from './get-weather.tool';
import {bashTool} from './bash.tool';
import {knowledgeSearchTool} from './knowledge-search.tool';
import {readTool} from './read.tool';
import {globTool} from './glob.tool';
import {grepTool} from './grep.tool';
import {writeTool} from './write.tool';
import {editTool} from './edit.tool';
import {browserNavigateTool, browserSnapshotTool, browserClickTool} from './browser.tool';
import {todoWriteTool} from './simple.tool';
import {askUserTool} from './ask-user.tool';
import {webFetchTool} from './web-fetch.tool';
import {delegateTool} from './delegate.tool';
import {createAgentTool} from './create-agent.tool';
import {listAgentsTool} from './list-agents.tool';
import {createScheduledTaskTool} from './create-scheduled-task.tool';
import {listScheduledTasksTool} from './list-scheduled-tasks.tool';
import {semanticMemoryTool} from './semantic-memory.tool';

export const toolkit = defineToolkit({
  'get-weather': getWeatherTool,
  bash: bashTool,
  search_knowledge_base: knowledgeSearchTool,

  // Filesystem
  read: readTool,
  glob: globTool,
  grep: grepTool,
  write: writeTool,
  edit: editTool,

  // Browser
  browser_navigate: browserNavigateTool,
  browser_snapshot: browserSnapshotTool,
  browser_click: browserClickTool,

  // Simple
  todo_write: todoWriteTool,

  // Ask user
  ask_user: askUserTool,

  // Web fetch
  web_fetch: webFetchTool,

  // Delegate
  delegate: delegateTool,

  // Create agent（服务端 policy=always，必须审批）
  create_agent: createAgentTool,

  // List agents（只读）
  list_agents: listAgentsTool,

  // Create scheduled task（服务端 policy=always，必须审批；新建/更新双模式）
  create_scheduled_task: createScheduledTaskTool,

  // List scheduled tasks（只读）
  list_scheduled_tasks: listScheduledTasksTool,

  // Semantic memory
  update_semantic_memory: semanticMemoryTool,
});
