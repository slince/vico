// @vico/context - SkillProcessor: appends skill catalog to system prompt
import type {ContextProcessor} from './context-processor.js';
import {Priority} from './context-processor.js';
import type {ModelRequestContext} from './model-request-context.js';
import type {SkillRegistry} from '@vico/skill';
import type {Next} from '@vico/utils';

/** 追加 Skill 目录到系统提示词（HIGH 优先级） */
export class SkillProcessor implements ContextProcessor {
  readonly name = 'skill-processor';
  readonly priority = Priority.HIGH;

  /**
   * @param skills - 技能注册表；每次 handle 读取，动态 loader 可刷新
   */
  constructor(private readonly skills: SkillRegistry) {}

  async handle(ctx: ModelRequestContext, next: Next): Promise<void> {
    const skills = await this.skills.listAll();
    if (skills.length > 0) {
      const skillList = skills
        .map((s) => `- ${s.name}: ${s.description}`)
        .join('\n');
      ctx.systemPrompt.registerSection('skills', `<available_skills>\n${skillList}\n</available_skills>`);
    }

    await next();
  }
}
