/** 导出所有 Drizzle 表定义，供 drizzle-kit 生成迁移 */
export { user, session, account, verification } from './auth-schema';
export { model_configs, agents, memory_entries, knowledge_bases, documents, agent_knowledge_bases, exec_approvals, threads, agent_main_threads, turns, thread_messages, light_apps, scheduled_tasks, scheduled_task_runs, roles, user_roles, mcp_servers, agent_mcp_servers, exec_devices } from './schema';
