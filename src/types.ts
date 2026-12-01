// 条件编译指令类型
export interface Condition {
  kind: 'ifdef' | 'ifndef'
  // 平台表达式，如 'MP-WEIXIN'、'H5 || MP-WEIXIN'、'APP && VUE3'、'!MP-ALIPAY'
  // 支持 ||、&&、! 和括号；未列出的平台名为假
  platform: string
  // true 表示这个节点来自 #else 分支：判定结果取反
  else?: boolean
}

// 条件树节点
export type TreeNode
  = | { type: 'value', value: string | number | boolean | null }
    | { type: 'object', members: MemberNode[] }
    | { type: 'array', elements: ElementNode[] }

export interface MemberNode {
  key: string
  value: TreeNode
  condition?: Condition
}

export interface ElementNode {
  value: TreeNode
  condition?: Condition
}

// 指令解析出的条件区间（基于 offset）
export interface ConditionalRange {
  start: number // #ifdef 注释的 endOffset
  end: number // #endif 注释的 startOffset
  condition: Condition
}

/** 条件判定用的上下文：一组为真的标识（平台名与 VUE3 这类宏） */
export type DefineSet = ReadonlySet<string>

// 访问路径：对象 key 与数组索引组成的数组
export type Path = (string | number)[]

// 与平台无关的配置标识
// 当 set/merge/delete 的 platform 传此值时，操作的是不带条件编译的通用节点
export const COMMON = '*'
