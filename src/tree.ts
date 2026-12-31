import type { Condition, DefineSet, ElementNode, MemberNode, TreeNode } from './types'
import { matchPlatform, parseDirective, toDefines } from './conditions'

// 单趟解析：JSONC 文本 → 条件树，同时收集 #ifdef/#ifndef/#endif 指令。
// 旧实现先让 momoa 全量分词（ranges + tokens，60KB 文件约 9.3 万个 token），
// 再对每个成员/元素做一次全量区间扫描；这里把两件事合成一次线性扫描。

const C_QUOTE = 34
const C_BACKSLASH = 92
const C_SLASH = 47
const C_STAR = 42
const C_LBRACE = 123
const C_RBRACE = 125
const C_LBRACKET = 91
const C_RBRACKET = 93
const C_COLON = 58
const C_COMMA = 44

interface OpenDirective {
  // 块自身的条件（#else 之前的形式），用于未闭合报错
  condition: Condition
  // 当前分支的条件：进入 #else 后变成取反
  current: Condition
  elseSeen: boolean
}

type ParseFrame =
  | {
    type: 'object'
    node: Extract<TreeNode, { type: 'object' }>
    inheritedDepth: number
    key: string
    condition: Condition | undefined
  }
  | {
    type: 'array'
    node: Extract<TreeNode, { type: 'array' }>
    inheritedDepth: number
    condition: Condition | undefined
  }

const BARE_IDENT = /^[\w$][\w$-]*$/

function toConditionExpr(cond: Condition): string {
  const negated = (cond.kind === 'ifndef') !== Boolean(cond.else)
  const expr = cond.platform
  if (BARE_IDENT.test(expr)) {
    return negated
      ? `!${expr}`
      : expr
  }
  return negated
    ? `!(${expr})`
    : `(${expr})`
}

// 合成从父容器继承深度之上的全部打开条件，避免同容器嵌套 #ifdef 丢失外层条件
function combineConditions(stack: readonly OpenDirective[], from: number): Condition | undefined {
  const count = stack.length - from
  if (count <= 0) {
    return undefined
  }
  if (count === 1) {
    return stack[from]!.current
  }
  const parts: string[] = []
  for (let idx = from; idx < stack.length; idx++) {
    parts.push(toConditionExpr(stack[idx]!.current))
  }
  return {
    kind: 'ifdef',
    platform: parts.join(' && '),
  }
}

/** 解析失败时抛出的错误，带行列号，与旧实现（momoa）的错误信息格式一致 */
function position(text: string, offset: number): string {
  let line = 1
  let column = 1
  const start = text.charCodeAt(0) === 0xFEFF
    ? 1
    : 0
  const end = Math.min(offset, text.length)
  for (let i = start; i < end; i++) {
    if (text.charCodeAt(i) === 10) {
      line++
      column = 1
    }
    else {
      column++
    }
  }
  return `(${line}:${column})`
}

/**
 * 解析 jsonu 文本。
 *
 * 语法：JSONC 注释、允许 UTF-8 BOM、不允许尾逗号与字符串内未转义控制字符。
 * 条件按成员/元素起始位置处相对于父容器新增的全部打开指令按 && 合成。
 */
export function parseText(text: string): TreeNode {
  const n = text.length
  let i = text.charCodeAt(0) === 0xFEFF
    ? 1
    : 0

  // 打开的指令块（栈顶最内层）；成员/元素条件取栈顶
  const stack: OpenDirective[] = []

  const fail = (message: string, offset: number): never => {
    throw new SyntaxError(`${message} ${position(text, offset)}`)
  }

  // 跳过空白与注释；注释里的指令同步进栈/出栈
  const skip = (): void => {
    while (i < n) {
      const c = text.charCodeAt(i)
      if (c === 32 || c === 9 || c === 10 || c === 13) {
        i++
        continue
      }
      if (c !== C_SLASH) {
        return
      }
      const start = i
      const next = text.charCodeAt(i + 1)
      if (next === C_SLASH) {
        i += 2
        while (i < n) {
          const d = text.charCodeAt(i)
          if (d === 10 || d === 13) {
            break
          }
          i++
        }
        applyDirective(text.slice(start, i))
        continue
      }
      if (next === C_STAR) {
        i += 2
        const end = text.indexOf('*/', i)
        if (end < 0) {
          fail('Unexpected end of input found.', n)
        }
        i = end + 2
        applyDirective(text.slice(start, i))
        continue
      }
      fail('Unexpected character \'/\' found.', i)
    }
  }

  function applyDirective(comment: string): void {
    const directive = parseDirective(comment)
    if (!directive) {
      return
    }
    if (directive === 'endif') {
      if (stack.length === 0) {
        throw new Error('多余的 #endif')
      }
      stack.pop()
      return
    }
    if (directive === 'else') {
      const top = stack[stack.length - 1]
      if (!top) {
        throw new Error('多余的 #else')
      }
      if (top.elseSeen) {
        throw new Error('重复的 #else')
      }
      top.elseSeen = true
      // #else 之后节点条件与之前互斥：块本身的表达式不变，只加取反标记
      top.current = { ...top.current, else: true }
      return
    }
    stack.push({
      condition: directive,
      current: directive,
      elseSeen: false,
    })
  }

  function readString(): string {
    const start = i
    i++
    while (i < n) {
      const c = text.charCodeAt(i)
      if (c === C_QUOTE) {
        i++
        return text.slice(start + 1, i - 1)
      }
      if (c === C_BACKSLASH) {
        return readEscapedString(start)
      }
      if (c < 0x20) {
        fail('Unexpected control character in string.', i)
      }
      i++
    }
    return fail('Unexpected end of input found.', n)
  }

  function readEscapedString(start: number): string {
    i = start + 1
    let out = ''
    let chunk = start + 1
    while (i < n) {
      const c = text.charCodeAt(i)
      if (c === C_QUOTE) {
        i++
        return out + text.slice(chunk, i - 1)
      }
      if (c !== C_BACKSLASH) {
        if (c < 0x20) {
          fail('Unexpected control character in string.', i)
        }
        i++
        continue
      }
      out += text.slice(chunk, i)
      const escape = text.charCodeAt(i + 1)
      switch (escape) {
        case C_QUOTE:
          out += '"'
          break
        case C_BACKSLASH:
          out += '\\'
          break
        case C_SLASH:
          out += '/'
          break
        case 98: // b
          out += '\b'
          break
        case 102: // f
          out += '\f'
          break
        case 110: // n
          out += '\n'
          break
        case 114: // r
          out += '\r'
          break
        case 116: // t
          out += '\t'
          break
        case 117: { // u
          const hex = text.slice(i + 2, i + 6)
          if (!/^[\da-f]{4}$/i.test(hex)) {
            fail(`Invalid unicode escape ${hex}.`, i)
          }
          out += String.fromCharCode(Number.parseInt(hex, 16))
          i += 4
          break
        }
        default:
          fail(`Unexpected character '${text[i + 1] ?? ''}' found.`, i + 1)
      }
      i += 2
      chunk = i
    }
    return fail('Unexpected end of input found.', n)
  }

  // 连续数字；至少要有一位（JSON 不允许 5e、12E+ 这类缺位写法）
  function readDigits(): void {
    const start = i
    let c = text.charCodeAt(i)
    while (c >= 48 && c <= 57) {
      i++
      c = text.charCodeAt(i)
    }
    if (i === start) {
      fail('Unexpected token found.', i)
    }
  }

  function readNumber(): number {
    const start = i
    if (text.charCodeAt(i) === 45) {
      i++
    }
    // JSON 不允许前导零：0 后面不能再跟数字（01、00 非法）
    if (text.charCodeAt(i) === 48) {
      i++
      const next = text.charCodeAt(i)
      if (next >= 48 && next <= 57) {
        fail('Unexpected token found.', i)
      }
    }
    else {
      readDigits()
    }
    let c = text.charCodeAt(i)
    if (c === 46) {
      i++
      readDigits()
      c = text.charCodeAt(i)
    }
    if (c === 101 || c === 69) {
      i++
      c = text.charCodeAt(i)
      if (c === 43 || c === 45) {
        i++
      }
      readDigits()
    }
    return Number(text.slice(start, i))
  }

  function readScalar(): TreeNode {
    switch (text.charCodeAt(i)) {
      case C_QUOTE:
        return {
          type: 'value',
          value: readString(),
        }
      case 116: // t
        if (text.startsWith('true', i)) {
          i += 4
          return { type: 'value', value: true }
        }
        break
      case 102: // f
        if (text.startsWith('false', i)) {
          i += 5
          return { type: 'value', value: false }
        }
        break
      case 110: // n
        if (text.startsWith('null', i)) {
          i += 4
          return { type: 'value', value: null }
        }
        break
      default: {
        const c = text.charCodeAt(i)
        if (c === 45 || (c >= 48 && c <= 57)) {
          return {
            type: 'value',
            value: readNumber(),
          }
        }
      }
    }
    return fail('Unexpected token found.', i)
  }

  // 使用显式堆栈替代递归解析容器，避免深层嵌套在不同 Node/平台下受 V8 调用栈上限影响
  const frames: ParseFrame[] = []
  let inheritedDepth = 0
  let root: TreeNode | undefined

  while (root === undefined) {
    skip()
    if (i >= n) {
      fail('Unexpected end of input found.', n)
    }
    const ch = text.charCodeAt(i)
    let value: TreeNode
    if (ch === C_LBRACE) {
      i++
      skip()
      if (text.charCodeAt(i) === C_RBRACE) {
        i++
        value = { type: 'object', members: [] }
      }
      else {
        if (text.charCodeAt(i) !== C_QUOTE) {
          fail('Unexpected token found.', i)
        }
        // 条件在读值前按成员起始位置快照，防止值内部遇到 #else 翻转当前成员条件
        const depth = stack.length
        const condition = combineConditions(stack, inheritedDepth)
        const key = readString()
        skip()
        if (text.charCodeAt(i) !== C_COLON) {
          fail('Unexpected token found.', i)
        }
        i++
        frames.push({
          type: 'object',
          node: { type: 'object', members: [] },
          inheritedDepth,
          key,
          condition,
        })
        inheritedDepth = depth
        continue
      }
    }
    else if (ch === C_LBRACKET) {
      i++
      skip()
      if (text.charCodeAt(i) === C_RBRACKET) {
        i++
        value = { type: 'array', elements: [] }
      }
      else {
        // 条件在读值前按元素起始位置快照，防止值内部遇到 #else 翻转当前元素条件
        const depth = stack.length
        const condition = combineConditions(stack, inheritedDepth)
        frames.push({
          type: 'array',
          node: { type: 'array', elements: [] },
          inheritedDepth,
          condition,
        })
        inheritedDepth = depth
        continue
      }
    }
    else {
      value = readScalar()
    }

    for (;;) {
      if (frames.length === 0) {
        root = value
        break
      }
      const frame = frames[frames.length - 1]!
      if (frame.type === 'object') {
        const member: MemberNode = {
          key: frame.key,
          value,
        }
        if (frame.condition) {
          member.condition = frame.condition
        }
        frame.node.members.push(member)
        skip()
        const c = text.charCodeAt(i)
        if (c === C_COMMA) {
          i++
          skip()
          if (text.charCodeAt(i) !== C_QUOTE) {
            fail('Unexpected token found.', i)
          }
          const depth = stack.length
          frame.condition = combineConditions(stack, frame.inheritedDepth)
          frame.key = readString()
          skip()
          if (text.charCodeAt(i) !== C_COLON) {
            fail('Unexpected token found.', i)
          }
          i++
          inheritedDepth = depth
          break
        }
        if (c === C_RBRACE) {
          i++
          frames.pop()
          value = frame.node
          continue
        }
        fail('Unexpected token found.', i)
      }
      else {
        const element: ElementNode = { value }
        if (frame.condition) {
          element.condition = frame.condition
        }
        frame.node.elements.push(element)
        skip()
        const c = text.charCodeAt(i)
        if (c === C_COMMA) {
          i++
          skip()
          const depth = stack.length
          frame.condition = combineConditions(stack, frame.inheritedDepth)
          inheritedDepth = depth
          break
        }
        if (c === C_RBRACKET) {
          i++
          frames.pop()
          value = frame.node
          continue
        }
        fail('Unexpected token found.', i)
      }
    }
  }
  skip()
  if (i < n) {
    fail('Unexpected token found.', i)
  }
  if (stack.length > 0) {
    throw new Error(`未闭合的 #${stack[stack.length - 1].condition.kind}`)
  }
  return root!
}

// 条件树 → 普通 JS 值（按平台裁剪）
// defines 可以包含 VUE3 这类宏；平台名本身也算为真
export function evaluateTree(node: TreeNode, platform: string | DefineSet, defines?: readonly string[]): unknown {
  const context: DefineSet = typeof platform === 'string'
    ? toDefines(platform, defines)
    : platform
  return evaluateNode(node, context)
}

function evaluateNode(node: TreeNode, defines: DefineSet): unknown {
  switch (node.type) {
    case 'value':
      return node.value
    case 'object': {
      const result: Record<string, unknown> = {}
      for (const m of node.members) {
        if (m.condition && !matchPlatform(m.condition, defines)) {
          continue
        }
        const value = evaluateNode(m.value, defines)
        // 同 key 时后出现的覆盖前面的（与 JSON.parse 一致）；__proto__ 必须定义为自有属性，避免触发原型 setter
        if (m.key === '__proto__') {
          Object.defineProperty(result, '__proto__', {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          })
        }
        else {
          result[m.key] = value
        }
      }
      return result
    }
    case 'array': {
      const result: unknown[] = []
      for (const el of node.elements) {
        if (el.condition && !matchPlatform(el.condition, defines)) {
          continue
        }
        result.push(evaluateNode(el.value, defines))
      }
      return result
    }
  }
}

// 条件树 → jsonu 字符串
export function stringifyTree(node: TreeNode, indent = 2): string {
  // 负数与非有限值会让 ' '.repeat 抛 RangeError；缩进没有这类语义，按 0 输出
  if (!Number.isFinite(indent) || !(indent > 0)) {
    indent = 0
  }
  const parts: string[] = []
  emitNode(node, '', indent, parts)
  return parts.join('')
}

function findLastUnconditional(items: readonly { condition?: Condition }[]): number {
  for (let k = items.length - 1; k >= 0; k--) {
    if (!items[k]!.condition) {
      return k
    }
  }
  return -1
}

function emitNode(node: TreeNode, pad: string, indent: number, out: string[]): void {
  switch (node.type) {
    case 'value':
      out.push(JSON.stringify(node.value))
      return
    case 'object': {
      const members = node.members
      if (members.length === 0) {
        out.push('{}')
        return
      }
      const inner = pad + ' '.repeat(indent)
      // 最后一个无条件节点之后的条件节点使用前置逗号放在指令块内，保证裁剪任意尾部条件块后不残留尾逗号
      const lastUnconditional = findLastUnconditional(members)
      out.push('{\n')
      for (let k = 0; k < members.length; k++) {
        const m = members[k]!
        const leadingComma = lastUnconditional >= 0 && k > lastUnconditional
        const trailingComma = lastUnconditional >= 0
          ? k < lastUnconditional
          : k < members.length - 1
        out.push(inner)
        if (m.condition) {
          out.push(directiveLine(m.condition), '\n', inner)
        }
        if (leadingComma) {
          out.push(', ')
        }
        out.push(JSON.stringify(m.key), ': ')
        emitNode(m.value, inner, indent, out)
        out.push(trailingComma ? ',\n' : '\n')
        if (m.condition) {
          out.push(inner, '// #endif\n')
        }
      }
      out.push(pad, '}')
      return
    }
    case 'array': {
      const elements = node.elements
      if (elements.length === 0) {
        out.push('[]')
        return
      }
      const inner = pad + ' '.repeat(indent)
      // 最后一个无条件元素之后的条件元素使用前置逗号放在指令块内，保证裁剪任意尾部条件块后不残留尾逗号
      const lastUnconditional = findLastUnconditional(elements)
      out.push('[\n')
      for (let k = 0; k < elements.length; k++) {
        const el = elements[k]!
        const leadingComma = lastUnconditional >= 0 && k > lastUnconditional
        const trailingComma = lastUnconditional >= 0
          ? k < lastUnconditional
          : k < elements.length - 1
        out.push(inner)
        if (el.condition) {
          out.push(directiveLine(el.condition), '\n', inner)
        }
        if (leadingComma) {
          out.push(', ')
        }
        emitNode(el.value, inner, indent, out)
        out.push(trailingComma ? ',\n' : '\n')
        if (el.condition) {
          out.push(inner, '// #endif\n')
        }
      }
      out.push(pad, ']')
    }
  }
}

// 节点条件 → 开启指令。`#else` 分支单独输出成等价的取反指令：
// `#ifdef X` 的 else 等于 `#ifndef X`，反过来也一样。这样输出仍然
// 是每条数据一对指令，已有文件的字节不变。
function directiveLine(condition: Condition): string {
  const kind = condition.else
    ? (condition.kind === 'ifdef'
        ? 'ifndef'
        : 'ifdef')
    : condition.kind
  return `// #${kind} ${condition.platform}`
}
