import type { Condition, MemberNode, Path, TreeNode } from './types'
import { matchPlatform, toDefines } from './conditions'
import { evaluateTree, parseText, stringifyTree } from './tree'
import { COMMON } from './types'

type ContainerNode = Extract<TreeNode, { type: 'object' | 'array' }>

export class JsonuDocument {
  constructor(private root: TreeNode) {}

  // defines 用于 VUE3、UNI-APP-X 这类不随平台变化的宏；平台名自动包含
  evaluate<T = unknown>(platform: string, defines?: readonly string[]): T {
    return evaluateTree(this.root, platform, defines) as T
  }

  stringify(indent = 2): string {
    return stringifyTree(this.root, indent)
  }

  // 覆盖：移除该位置该平台已有的正向条件数据，再写入新的
  // COMMON 走按 key 删的精细语义（避免误清同容器内其他通用配置）
  // 路径不存在时按 data 类型自动创建中间对象/数组；校验失败时不改动文档
  // 标量 data：把 path 最后一段作为 key，包成单字段对象写入父容器
  set(platform: string, data: unknown, path?: Path): this {
    validatePlatform(platform)
    if (isScalar(data)) {
      const { parentPath, key } = splitScalarPath(path)
      return this.set(platform, { [key]: data }, parentPath)
    }
    const node = toContainerNode(data)
    const segs = path ?? []
    this.validateWritePath(segs, node.type, platform)
    // 校验通过后才修改树，保证抛错时不清空已有数据也不残留空容器
    const container = this.navigate(segs, true, node.type, platform)!
    if (platform === COMMON)
      this.removeCommonForSet(container, node)
    else
      this.removeForSet(container, platform)
    this.appendNode(container, node, platform)
    return this
  }

  // 添加：对象追加成员，数组追加元素；不移除已有（同 key 时由 evaluate 取后出现的）
  // 路径不存在时按 data 类型自动创建中间对象/数组；校验失败时不改动文档
  // 标量 data：把 path 最后一段作为 key，包成单字段对象合并进父容器
  merge(platform: string, data: unknown, path?: Path): this {
    validatePlatform(platform)
    if (isScalar(data)) {
      const { parentPath, key } = splitScalarPath(path)
      return this.merge(platform, { [key]: data }, parentPath)
    }
    const node = toContainerNode(data)
    const segs = path ?? []
    this.validateWritePath(segs, node.type, platform)
    const container = this.navigate(segs, true, node.type, platform)!
    this.appendNode(container, node, platform)
    return this
  }

  // 路径不存在时 no-op（删除不存在的数据是合法的空操作）
  // options.semantic=true 时按语义匹配（matchPlatform），可删除复合表达式条件块
  delete(platform: string, path?: Path, options?: { semantic?: boolean }): this {
    const segs = path ?? []
    const container = this.navigate(segs, false, undefined, platform, options?.semantic)
    if (container)
      this.removeConditional(container, platform, options?.semantic)
    return this
  }

  // 只读预检整条写路径：在修改任何节点之前暴露类型不匹配与数组越界
  private validateWritePath(segs: readonly (string | number)[], leafType: 'object' | 'array', platform: string): void {
    let current = this.root
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!
      if (typeof seg === 'number') {
        if (current.type !== 'array')
          throw new Error(`路径期望数组，但遇到 ${current.type}`)
        const el = current.elements[seg]
        if (!el) {
          if (seg !== current.elements.length)
            throw new Error(`数组索引越界：${seg}（当前长度 ${current.elements.length}）`)
          validateRemainingNewSegments(segs, i + 1)
          return
        }
        current = el.value
      }
      else {
        if (current.type !== 'object')
          throw new Error(`路径期望对象，但遇到 ${current.type}`)
        const member = findMember(current.members, seg, platform, true)
        if (!member) {
          validateRemainingNewSegments(segs, i + 1)
          return
        }
        current = member.value
      }
    }
    if (current.type === 'object') {
      if (leafType !== 'object')
        throw new Error('对象容器需要对象数据')
    }
    else if (current.type === 'array') {
      if (leafType !== 'array')
        throw new Error('数组容器需要数组数据')
    }
    else {
      throw new Error(`无法在 ${current.type} 上添加条件数据`)
    }
  }

  // navigate 沿 path 定位节点
  // create=true 时自动创建缺失的中间对象/数组；leafType 指定终点节点类型（由 data 决定）
  // 返回 undefined 表示路径不存在且未创建
  private navigate(
    segs: readonly (string | number)[],
    create: boolean,
    leafType: 'object' | 'array' | undefined,
    platform: string,
    semantic = false,
  ): TreeNode | undefined {
    if (segs.length === 0)
      return this.root

    let current = this.root
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!
      const isLast = i === segs.length - 1
      const nextSeg = segs[i + 1]
      // 节点类型：终点用 leafType，中间根据下一 seg 推断
      const nodeType: 'object' | 'array' = isLast && leafType
        ? leafType
        : (typeof nextSeg === 'number'
            ? 'array'
            : 'object')

      if (typeof seg === 'number') {
        if (current.type !== 'array') {
          if (create)
            throw new Error(`路径期望数组，但遇到 ${current.type}`)
          return undefined
        }
        const el = current.elements[seg]
        if (!el) {
          if (!create)
            return undefined
          // 仅允许追加到末尾，禁止跳过索引填充
          if (seg !== current.elements.length)
            throw new Error(`数组索引越界：${seg}（当前长度 ${current.elements.length}）`)
          const newNode: TreeNode = nodeType === 'array'
            ? { type: 'array', elements: [] }
            : { type: 'object', members: [] }
          current.elements.push({ value: newNode })
          current = newNode
        }
        else {
          current = el.value
        }
      }
      else {
        if (current.type !== 'object') {
          if (create)
            throw new Error(`路径期望对象，但遇到 ${current.type}`)
          return undefined
        }
        let member = findMember(current.members, seg, platform, create, semantic)
        if (!member) {
          if (!create)
            return undefined
          const newNode: TreeNode = nodeType === 'array'
            ? { type: 'array', elements: [] }
            : { type: 'object', members: [] }
          member = { key: seg, value: newNode }
          // 若容器已有同名其他平台条件成员，新无条件中间节点插在其前，避免在 evaluate 时覆盖其他平台分支
          const firstCondIdx = platform !== COMMON
            ? current.members.findIndex(m => m.key === seg && m.condition)
            : -1
          if (firstCondIdx >= 0)
            current.members.splice(firstCondIdx, 0, member)
          else
            current.members.push(member)
        }
        current = member.value
      }
    }
    return current
  }

  // set(platform, data, path) 用：只移除有效语义为 #ifdef <platform> 的块，不误删 #ifndef 和 #else 分支
  private removeForSet(container: TreeNode, platform: string): void {
    if (container.type === 'object') {
      container.members = container.members.filter(
        m => !(m.condition && isExactIfdef(m.condition, platform)),
      )
    }
    else if (container.type === 'array') {
      container.elements = container.elements.filter(
        el => !(el.condition && isExactIfdef(el.condition, platform)),
      )
    }
  }

  // 删除条件块（delete 用）
  // semantic=false（默认）：精确匹配 platform 字段
  // semantic=true（可选）：用 matchPlatform 语义匹配，命中复合表达式（如 'H5 || MP-WEIXIN'）
  // platform === COMMON 时删除无 condition 的通用节点
  private removeConditional(container: TreeNode, platform: string, semantic = false): void {
    if (platform === COMMON) {
      if (container.type === 'object') {
        container.members = container.members.filter(m => m.condition)
      }
      else if (container.type === 'array') {
        container.elements = container.elements.filter(el => el.condition)
      }
      return
    }
    const match = semantic
      ? (cond: Condition) => matchPlatform(cond, toDefines(platform))
      : (cond: Condition) => cond.platform === platform
    if (container.type === 'object') {
      container.members = container.members.filter(
        m => !(m.condition && match(m.condition)),
      )
    }
    else if (container.type === 'array') {
      container.elements = container.elements.filter(
        el => !(el.condition && match(el.condition)),
      )
    }
  }

  // set(COMMON, data, path) 用：按 key 删除容器中无 condition 的同 key member
  // 数组无 key 概念，全删无 condition 元素
  private removeCommonForSet(container: TreeNode, node: ContainerNode): void {
    if (container.type === 'object' && node.type === 'object') {
      const keys = new Set(node.members.map(m => m.key))
      container.members = container.members.filter(m => m.condition || !keys.has(m.key))
    }
    else if (container.type === 'array') {
      container.elements = container.elements.filter(el => el.condition)
    }
  }

  private appendNode(container: TreeNode, node: ContainerNode, platform: string): void {
    const condition = platform === COMMON
      ? undefined
      : { kind: 'ifdef' as const, platform }

    if (container.type === 'object' && node.type === 'object') {
      for (const m of node.members) {
        container.members.push(condition
          ? { ...m, condition }
          : m)
      }
    }
    else if (container.type === 'array' && node.type === 'array') {
      for (const el of node.elements) {
        container.elements.push(condition
          ? { ...el, condition }
          : el)
      }
    }
  }
}

// 有效语义为「仅当 platform 成立」：#ifdef platform（非 else）或 #ifndef platform 的 else 分支
function isExactIfdef(cond: Condition, platform: string): boolean {
  if (cond.platform !== platform)
    return false
  return cond.kind === 'ifdef'
    ? !cond.else
    : Boolean(cond.else)
}

// 优先取最后一个无条件同名成员（与 evaluate 后覆盖前一致），避免写入落入其他平台条件分支
function findMember(
  members: readonly MemberNode[],
  key: string,
  platform: string,
  create: boolean,
  semantic = false,
): MemberNode | undefined {
  for (let i = members.length - 1; i >= 0; i--) {
    const m = members[i]!
    if (m.key === key && !m.condition)
      return m
  }
  if (platform === COMMON)
    return undefined
  for (let i = members.length - 1; i >= 0; i--) {
    const m = members[i]!
    if (m.key !== key || !m.condition)
      continue
    const matched = create
      ? isExactIfdef(m.condition, platform)
      : (semantic
          ? matchPlatform(m.condition, toDefines(platform))
          : m.condition.platform === platform)
    if (matched)
      return m
  }
  return undefined
}

function validateRemainingNewSegments(segs: readonly (string | number)[], start: number): void {
  for (let i = start; i < segs.length; i++) {
    const seg = segs[i]!
    if (typeof seg === 'number' && seg !== 0)
      throw new Error(`数组索引越界：${seg}（当前长度 0）`)
  }
}

function validatePlatform(platform: string): void {
  if (platform === COMMON)
    return
  if (platform.length === 0 || platform.trim() !== platform || /[\r\n]/.test(platform))
    throw new Error(`无效的平台标识：${JSON.stringify(platform)}`)
}

// 标量叶子写入：path 最后一段作为 key，剩余作为父容器路径
// 要求 path 非空且最后一段是 string（数组索引不支持标量替换）
function splitScalarPath(path: Path | undefined): { parentPath: (string | number)[] | undefined, key: string } {
  const segs = path ?? []
  if (segs.length === 0)
    throw new Error('标量数据需要 path 指定目标 key')
  const last = segs[segs.length - 1]
  if (typeof last !== 'string')
    throw new TypeError('标量叶子的 path 最后一段必须是 string key（数组请用对象包装）')
  const parent = segs.slice(0, -1)
  return {
    parentPath: parent.length ? parent : undefined,
    key: last,
  }
}

function isScalar(value: unknown): boolean {
  return value === null
    || typeof value === 'string'
    || typeof value === 'number'
    || typeof value === 'boolean'
}

function toContainerNode(data: unknown): ContainerNode {
  const node = toTreeNode(data)
  if (node.type === 'value')
    throw new Error('需要对象或数组数据')
  return node
}

function toTreeNode(value: unknown, seen = new Set<object>()): TreeNode {
  if (value === null)
    return { type: 'value', value: null }
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new RangeError(`不支持非有限数字：${value}`)
    return { type: 'value', value }
  }
  if (typeof value === 'string' || typeof value === 'boolean')
    return { type: 'value', value }
  if (typeof value === 'object') {
    if (seen.has(value))
      throw new TypeError('不支持循环引用的数据')
    seen.add(value)
    try {
      if (Array.isArray(value)) {
        return {
          type: 'array',
          elements: value.map(v => ({
            value: toTreeNode(v, seen),
          })),
        }
      }
      return {
        type: 'object',
        members: Object.entries(value as Record<string, unknown>).map(([k, v]) => ({
          key: k,
          value: toTreeNode(v, seen),
        })),
      }
    }
    finally {
      seen.delete(value)
    }
  }
  throw new Error(`不支持的数据类型：${typeof value}`)
}

export function parse(jsonu: string): JsonuDocument {
  return new JsonuDocument(parseText(jsonu))
}

export { evaluateTree, stringifyTree }
export * from './types'
