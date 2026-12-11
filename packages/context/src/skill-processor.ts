// @vico/context - SkillProcessor: appends skill catalog to system prompt
import type {ContextProcessor} from './context-processor.js';
import {Priority} from './context-processor.js';
import type {ModelRequestContext} from './model-request-context.js';
import type {Skill} from '@vico/skill';
import {SkillRegistry} from '@vico/skill';
import type {Next} from '@vico/utils';

/** 追加 Skill 目录到系统提示词（HIGH 优先级） */
export class SkillProcessor implements ContextProcessor {
  readonly name = 'skill-processor';
  readonly priority = Priority.HIGH;

  /**
   * @param skills - 技能来源：注册表（每次 handle 读取，动态 loader 可刷新）或静态数组
   */
  constructor(private readonly skills: SkillRegistry | Skill[]) {}

  async handle(ctx: ModelRequestContext, next: Next): Promise<void> {
    const skills = this.skills instanceof SkillRegistry
      ? await this.skills.listAll()
      : this.skills;
    if (skills.length > 0) {
      const skillList = skills
        .map((s) => `- ${s.name}: ${s.description}`)
        .join('\n');
      ctx.systemPrompt.registerSection('skills', `<available_skills>\n${skillList}\n</available_skills>`);
    }

    await next();
  }
}
