import {Hono} from 'hono';
import type {Variables} from '../index.js';
import {getAuthContext} from './helpers.js';
import {getContainer} from '../container.js';
import {listSkills} from '../lib/utils.js';

export function dashboardRoutes(app: Hono<{ Variables: Variables }>) {
  app.get('/api/v1/dashboard/stats', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const agentManager = getContainer().get('agentManager');
    const knowledgeManager = getContainer().get('knowledgeManager');
    const threadManager = getContainer().get('threadManager');

    const [
      activeAgents,
      totalAgents,
      totalKnowledgeBases,
      totalThreads,
      recentThreads,
      skills,
    ] = await Promise.all([
      agentManager.countEnabled(),
      agentManager.count(),
      knowledgeManager.count(),
      threadManager.count(auth.userId),
      threadManager.recent(auth.userId, 5),
      // Skill 数量取自 boot 容器装配的技能注册表（与 /api/v1/skills 同源）
      listSkills(),
    ]);

    return c.json({
      totalThreads,
      activeAgents,
      totalAgents,
      installedSkills: skills.length,
      totalKnowledgeBases,
      recentThreads,
    });
  });
}
