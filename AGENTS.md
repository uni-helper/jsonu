# jsonu

`@uni-helper/jsonu`：解析 uni-app 的 JSON 条件编译。把 `pages.json` 里 `#ifdef` / `#ifndef` / `#endif` 注释包围的 JSON 文本读成条件树，之后按平台裁剪（`evaluate`）、按平台增删（`set` / `merge` / `delete`），或写回带注释的文本（`stringify`）。

## Project

- TypeScript，`strict`，`verbatimModuleSyntax`，`noEmit`（`tsconfig.json`）。
- 纯 ESM，单一入口 `src/index.ts`，产物 `dist/index.mjs` + `dist/index.d.mts`。`exports`、`main`、`types`、`inlinedDependencies` 都由 tsdown 的 `exports: true` 写回，不要手改。
- 没有运行时依赖，也没有打包进 bundle 的第三方解析器。JSONC 解析是 `src/tree.ts` 里的单趟手写扫描器，构建产物约 25 kB。
- 包管理器 pnpm 12.31.0（`packageManager`）。Node 版本未固定，CI 跑 22 / 24 / 26。
- `pnpm-workspace.yaml` 没有工作区成员，只提供 `catalog:` 版本表。所有依赖版本写在那里，`package.json` 用 `catalog:cli` 之类的协议引用；直接写版本号无效。
- 构建：tsdown（rolldown 内核），`tsdown.config.ts` 里开了 `dts` / `exports` / `publint`，并挂了 `StaleGuardRecorder()` 插件。`dist/` 已 gitignore。

## Commands

```bash
pnpm install            # 安装依赖；prepare 跑 skills sync，同步 node_modules 里的 skill 软链接
pnpm run build          # tsdown → dist/，同时跑 publint 校验
pnpm run dev            # tsdown --watch
pnpm run test           # vitest run（单次运行，不进监听模式）
pnpm run test:watch     # vitest（监听模式）
pnpm exec vitest run test/evaluate.test.ts   # 单文件
pnpm run lint           # eslint，覆盖 ts / md / json / yaml
pnpm run lint:fix       # eslint --fix
pnpm run typecheck      # tsc --noEmit
pnpm run release        # bumpp：改版本、提交、打 tag（维护者用）
```

测试 `import { parse } from '../src'`，跑源码，不依赖 `dist/`。提交前请单独跑 `pnpm run build` 以验证入口、类型声明和 publint。

## Architecture

| 文件 | 职责 |
| --- | --- |
| `src/index.ts` | `parse` 与 `JsonuDocument`：`evaluate` / `stringify` / `set` / `merge` / `delete`，私有的 `validateWritePath`（写前只读预检）、`navigate`（路径定位与自动创建）、`removeForSet`、`removeConditional`、`removeCommonForSet`、`appendNode` |
| `src/conditions.ts` | `parseDirective`（单条注释 → 条件 / `#else` / `#endif`）、`compileExpression`（把 `\|\|` / `&&` / `!` / 括号编译成判定函数并缓存）、`toDefines`（单平台 `DefineSet` 缓存）、`matchPlatform`（按为真标识集合判定，`ifndef` 与 `#else` 取反） |
| `src/tree.ts` | `parseText`（JSONC 文本 → 条件树，支持 UTF-8 BOM、单趟扫描、合成同容器嵌套条件）、`evaluateTree`（`defines` 集合贯穿整棵树，`__proto__` 定义为自有属性）、`stringifyTree`（数组累加后一次 `join`，尾部条件块使用前置逗号） |
| `src/types.ts` | `Condition` / `TreeNode` / `MemberNode` / `ElementNode` / `DefineSet` / `Path`，以及 `COMMON = '*'` |

数据流：`parse` → `parseText`（一次扫描同时建树、配对指令）→ 树；消费端是 `evaluate`（树 → 普通值）和 `stringify`（树 → 文本）。旧的 momoa 两趟管线（先全量分词、再逐节点全量查区间）已移除。

### 条件标记的挂载规则

- 条件只挂在 `MemberNode` / `ElementNode` 上，`value` / `object` / `array` 节点自己不带条件。节点在读值前按起始位置采集相对于父容器新增的全部打开指令并按 `&&` 合成，外层跨容器条件不重复标记，同容器嵌套条件不丢失。
- 指令配对靠解析时的栈。`#else` 把栈顶条件换成取反形式，所以节点带 `else: true`。`#else` 多余或重复时抛错。
- 表达式由 `compileExpression` 编译成闭包，双竖线、双与号、`!`、括号按优先级递归下降。语法错误返回恒假，不抛错。单标识符走精确比较，平台名可以含 `*` 等任意字符。

### 写入语义

- `set` / `merge` 先校验 `platform`、转换 `data` 并通过 `validateWritePath` 只读预检整条路径，全部通过后再修改树，确保抛错时不清空已有数据也不残留空容器。
- `navigate` 定位对象成员时优先命中最后一个无条件成员（与 `evaluate` 后覆盖前一致）；若容器仅有其他平台的同名条件成员，新无条件中间节点插在其前，避免覆盖其他平台分支。`create=false`（`delete` 用）找不到路径时返回 `undefined`，表现为安全空操作。
- 标量 `data` 先经 `splitScalarPath` 变成 `{ [key]: data }`，效果等同单字段对象；`path` 为空或最后一段是数字时抛错。非有限数字（`NaN` / `Infinity`）与循环引用在写入前抛错。
- `set` 走 `removeForSet`，只移除有效语义为 `#ifdef <platform>` 的正向块（不误删 `#ifndef` 和 `#else`）；`delete` 走 `removeConditional`，默认精确比较 `cond.platform === platform`，`semantic: true` 走 `matchPlatform`。
- `platform === COMMON` 时走独立分支：`removeCommonForSet` 按 key 删同名无条件成员，数组容器全删无条件元素；`removeConditional` 的 COMMON 分支删掉该位置全部无条件成员或元素，是整段清空。

### 序列化不变量

- 最后一个无条件节点之前的条件节点把逗号放在块内末尾（值之后、`#endif` 之前）；最后一个无条件节点之后的尾部条件节点把逗号作为前置逗号放在块内开头（`#ifdef` 之后、键/值之前），避免按平台剥离尾部条件块后留下尾逗号。
- `#else` 节点输出成等价的反向指令：`#ifdef X` 的 `#else` 分支写 `#ifndef X`，反过来也一样。每条数据仍然是一对指令。
- `indent` 小于等于 `0` 或非有限值时按 `0` 处理，避免 `' '.repeat` 抛 `RangeError`。
- 输出统一 `//` 注释，`/* */` 输入会被改写；非条件注释和原始缩进丢失，往返非无损。
- 空对象输出 `{}`、空数组输出 `[]`，其余按 `indent`（默认 2）分层，第一层缩进就是 `indent`。

## Conventions

- ESLint 用 `@antfu/eslint-config`（`type: 'lib'`，`pnpm: true`，关了 `ts/explicit-function-return-type`），不使用 Prettier。风格问题交给 `pnpm run lint:fix`，`.vscode/settings.json` 已配置保存时自动修。
- 注释和测试标题用中文，简短说明「为什么」。类型定义和对外 API 的注释留在 `src/types.ts` 与 `src/index.ts`。
- 测试按能力分文件（`parse` / `expression` / `evaluate` / `set` / `merge` / `delete` / `delete-semantic` / `stringify` / `scalar-leaf` / `path-autocreate` / `ifndef-block-comment` / `common`），无快照。期望值手写，不要用 `-u` 覆盖失败输出。
- 提交信息遵循 Conventional Commits（`feat` / `fix` / `docs` / `chore` / `ci` / `refactor`，破坏性变更用 `!`）。仓库没有 git 钩子，提交前手动跑 `pnpm run build && pnpm run lint && pnpm run typecheck && pnpm run test`。
- 不要手改 `dist/` 和 `pnpm-lock.yaml`；不要手动 `npm publish`，发布走 `pnpm run release` + tag。
