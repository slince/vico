# @vico/skill

Skill 插件系统：加载、注册与工具。

基于文件系统的 Skill 加载（`SKILL.md` + front-matter），提供注册表，以及一组让 Agent 加载 / 检索 / 读取
Skill 的工具。Loader 可以是静态的（首次缓存）或 `dynamic: true`（每次读取刷新）。

## 快速使用

```ts
import { createFSSkillLoader, SkillRegistry } from '@vico/skill';

// 扫描目录下所有 SKILL.md（含一级子目录）
const loader = createFSSkillLoader(['./skills', '~/.vico/skills']);
const skills = await loader();

// 注册表：静态技能 + 可选 loader（同名后者覆盖前者）
const registry = new SkillRegistry(skills);
const skill = await registry.get('my-skill');
const matches = await registry.search('关键词', 10);
```

`SkillRegistry` 的 `get` / `search` / `listAll` 都是异步的（loader 可能在首次访问时才真正扫描）。
`defineSkillLoader(fn, { dynamic })` 可把任意 `() => Skill[]` 包成 loader，供 `@vico/boot` 按
`SKILL_LOADER_TAG` 收集。
