// @vico/context - ModelRequestContext：技能集归一化与 SkillProcessor 读取来源
import { describe, expect, it } from 'vitest';
import { ModelRequestContext, SkillProcessor } from '@vico/context';
import { SkillRegistry, defineSkillLoader, type Skill } from '@vico/skill';

const makeSkill = (name: string): Skill =>
  ({ name, description: `desc-${name}`, path: `/tmp/${name}`, content: '' }) as unknown as Skill;

const session = { thread: { id: 't1', userId: 'u1' }, turn: { id: 'turn1' } } as never;
const agent = { id: 'a', name: 'a', systemPrompt: '', temperature: 0, maxSteps: 1 };

async function render(skills: Skill[] | SkillRegistry): Promise<string> {
  const ctx = new ModelRequestContext({ agent, skills, session });
  await new SkillProcessor().handle(ctx, async () => {});
  return ctx.systemPrompt.render();
}

describe('SkillProcessor 从上下文读取技能', () => {
  it('注册表（含动态 loader）每轮刷新技能目录', async () => {
    let disk: Skill[] = [makeSkill('disk-a')];
    const registry = new SkillRegistry([makeSkill('base')], [
      defineSkillLoader(async () => disk, { dynamic: true }),
    ]);

    const first = await render(registry);
    expect(first).toContain('base');
    expect(first).toContain('disk-a');

    disk = [makeSkill('disk-b')];
    const second = await render(registry);
    expect(second).toContain('disk-b');
    expect(second).not.toContain('disk-a');
  });

  it('数组形态仍可用', async () => {
    const text = await render([makeSkill('arr')]);
    expect(text).toContain('desc-arr');
  });
});
