import type { Condition, DefineSet } from './types'

// 指令正则（同时支持 // 和 /* */ 注释）
// 与 uni-app 预处理器一致：注释符与指令间允许任意空格/Tab，#ifdef/#ifndef 与表达式间至少一个空格/Tab，末尾允许尾随空白
const RE_IFDEF = /^\/\/[ \t]*#ifdef[ \t]+(\S.*)$|^\/\*[ \t]*#ifdef[ \t]+(\S.*?)\*\/$/
const RE_IFNDEF = /^\/\/[ \t]*#ifndef[ \t]+(\S.*)$|^\/\*[ \t]*#ifndef[ \t]+(\S.*?)\*\/$/
const RE_ELSE = /^\/\/[ \t]*#else[ \t]*$|^\/\*[ \t]*#else[ \t]*\*\/$/
const RE_ENDIF = /^\/\/[ \t]*#endif[ \t]*$|^\/\*[ \t]*#endif[ \t]*\*\/$/

/**
 * 解析一条注释的指令。
 *
 * 返回条件表示开启一个块，返回 `'else'` 表示切换到反分支，返回
 * `'endif'` 表示闭合，不是指令时返回 undefined。块的配对由调用方的
 * 栈完成。
 */
export function parseDirective(comment: string): Condition | 'else' | 'endif' | undefined {
  const ifdef = comment.match(RE_IFDEF)
  if (ifdef) {
    return {
      kind: 'ifdef',
      platform: (ifdef[1] ?? ifdef[2]).trim(),
    }
  }
  const ifndef = comment.match(RE_IFNDEF)
  if (ifndef) {
    return {
      kind: 'ifndef',
      platform: (ifndef[1] ?? ifndef[2]).trim(),
    }
  }
  if (RE_ELSE.test(comment)) {
    return 'else'
  }
  if (RE_ENDIF.test(comment)) {
    return 'endif'
  }
  return undefined
}

type Predicate = (defines: DefineSet) => boolean

const IDENT = /[\w$][\w$-]*/y

// 表达式语法错误或出现未知标识符时按假处理，与 uni-app 一致：
// 未定义平台名的条件编译不生效，#ifndef 反而生效
const ALWAYS_FALSE: Predicate = () => false

/**
 * 把条件表达式编译成判定函数。
 *
 * 语法：`||`、`&&`、`!` 和括号，标识符是平台名。单标识符与旧实现
 * 的精确比较一致。语法错误返回恒假，不抛错。
 */
function compileExpression(source: string): Predicate {
  interface Token { type: 'ident' | 'op', value: string }

  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const c = source[i]!
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++
      continue
    }
    if (c === '&') {
      if (source[i + 1] !== '&') {
        return ALWAYS_FALSE
      }
      tokens.push({ type: 'op', value: '&&' })
      i += 2
      continue
    }
    if (c === '|') {
      if (source[i + 1] !== '|') {
        return ALWAYS_FALSE
      }
      tokens.push({ type: 'op', value: '||' })
      i += 2
      continue
    }
    if (c === '!' || c === '(' || c === ')') {
      tokens.push({ type: 'op', value: c })
      i++
      continue
    }
    IDENT.lastIndex = i
    const ident = IDENT.exec(source)
    if (!ident) {
      return ALWAYS_FALSE
    }
    tokens.push({ type: 'ident', value: ident[0] })
    i = IDENT.lastIndex
  }

  let pos = 0
  const peek = (): Token | undefined => tokens[pos]
  const isOp = (value: string): boolean => {
    const token = peek()
    return token !== undefined && token.type === 'op' && token.value === value
  }

  // 语法错误时抛这个哨兵，由外层统一转成恒假
  const INVALID = Symbol('invalid')

  function parseOr(): Predicate {
    let left = parseAnd()
    while (isOp('||')) {
      pos++
      const right = parseAnd()
      const previous = left
      left = defines => previous(defines) || right(defines)
    }
    return left
  }

  function parseAnd(): Predicate {
    let left = parseUnary()
    while (isOp('&&')) {
      pos++
      const right = parseUnary()
      const previous = left
      left = defines => previous(defines) && right(defines)
    }
    return left
  }

  function parseUnary(): Predicate {
    if (isOp('!')) {
      pos++
      const operand = parseUnary()
      return defines => !operand(defines)
    }
    return parseAtom()
  }

  function parseAtom(): Predicate {
    if (isOp('(')) {
      pos++
      const inner = parseOr()
      if (!isOp(')')) {
        throw INVALID
      }
      pos++
      return inner
    }
    const token = peek()
    if (token?.type === 'ident') {
      pos++
      const name = token.value
      return defines => defines.has(name)
    }
    throw INVALID
  }

  try {
    const predicate = parseOr()
    if (pos !== tokens.length) {
      return ALWAYS_FALSE
    }
    return predicate
  }
  catch {
    return ALWAYS_FALSE
  }
}

// 同一表达式在多份文档、多个节点上重复判定；编译结果按表达式字符串缓存。
// 缓存键来自输入文件，条数受输入内容限制，不做淘汰。
const expressionCache = new Map<string, Predicate>()

// 只含一个平台名、没有运算符的表达式：旧实现按字符串精确比较
const SIMPLE = /^[^|&!()]+$/

function simpleExpression(source: string): string | undefined {
  return SIMPLE.test(source)
    ? source.trim()
    : undefined
}

// 单平台上下文复用同一个 Set，避免 evaluate / semantic delete 重复分配
const defineCache = new Map<string, DefineSet>()

export function toDefines(platform: string, extra?: readonly string[]): DefineSet {
  if (extra === undefined || extra.length === 0) {
    let set = defineCache.get(platform)
    if (set === undefined) {
      set = new Set([platform])
      defineCache.set(platform, set)
    }
    return set
  }
  return new Set([platform, ...extra])
}

/**
 * 判定条件是否成立。
 *
 * `defines` 是为真的标识集合，包含平台名与 `VUE3`、`UNI-APP-X` 这类宏。
 * 多个平台用 `||`，同时成立用 `&&`，取反用 `!`，可以用括号。
 * 全部路径都统一走这个函数，所以 `#else` 的取反和 `#ifndef` 的取反
 * 只有一处定义。
 */
export function matchPlatform(condition: Condition, defines: DefineSet): boolean {
  const simple = simpleExpression(condition.platform)
  let value: boolean
  if (simple !== undefined) {
    value = defines.has(simple)
  }
  else {
    let test = expressionCache.get(condition.platform)
    if (test === undefined) {
      test = compileExpression(condition.platform)
      expressionCache.set(condition.platform, test)
    }
    value = test(defines)
  }
  const base = condition.kind === 'ifdef'
    ? value
    : !value
  return condition.else
    ? !base
    : base
}
