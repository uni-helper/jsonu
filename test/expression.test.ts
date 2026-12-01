import { describe, expect, it } from 'vitest'
import { parse } from '../src'

describe('表达式：&&、! 和括号', () => {
  const doc = () => parse(`{
    // #ifdef APP && VUE3
    "appVue3": 1,
    // #endif
    // #ifdef APP && !VUE3-VAPOR
    "appNotVapor": 2,
    // #endif
    // #ifdef (H5 || WEB) && !MP-WEIXIN
    "web": 3,
    // #endif
    // #ifndef MP
    "notMp": 4,
    // #endif
    "always": 5
  }`)

  it('&& 两侧都为真时生效', () => {
    // #ifndef MP 对所有平台名为真，所以 notMp 始终出现
    expect(doc().evaluate('APP', ['VUE3'])).toEqual({
      appVue3: 1,
      appNotVapor: 2,
      notMp: 4,
      always: 5,
    })
    expect(doc().evaluate('APP')).toEqual({
      appNotVapor: 2,
      notMp: 4,
      always: 5,
    })
  })

  it('! 取反标识符', () => {
    expect(doc().evaluate('APP', ['VUE3', 'VUE3-VAPOR'])).toEqual({
      appVue3: 1,
      notMp: 4,
      always: 5,
    })
  })

  it('括号改变优先级', () => {
    expect(doc().evaluate('H5')).toEqual({ web: 3, notMp: 4, always: 5 })
    expect(doc().evaluate('WEB')).toEqual({ web: 3, notMp: 4, always: 5 })
  })

  it('未知平台名按假处理，ifndef 因此生效', () => {
    expect(doc().evaluate('MP-WEIXIN')).toEqual({ notMp: 4, always: 5 })
    expect(doc().evaluate('NOT-A-PLATFORM')).toEqual({ notMp: 4, always: 5 })
  })

  it('表达式语法错误按假处理，不抛错', () => {
    const broken = parse(`{
      // #ifdef H5 &&
      "a": 1,
      // #endif
      "b": 2
    }`)
    expect(broken.evaluate('H5')).toEqual({ b: 2 })
  })

  it('多平台用 || 精确匹配，不受前缀影响', () => {
    const d = parse(`{ // #ifdef H5 || MP-WEIXIN
      "a": 1
      // #endif
    }`)
    expect(d.evaluate('H5')).toEqual({ a: 1 })
    expect(d.evaluate('H')).toEqual({})
    expect(d.evaluate('MP-WEIXIN')).toEqual({ a: 1 })
  })
})

describe('表达式：#else', () => {
  // 两个分支必须各自带逗号，保证剔除任一分支后 JSON 仍合法
  const source = `{
    "pages": [
      // #ifdef H5
      { "path": "pages/web" },
      // #else
      { "path": "pages/native" },
      // #endif
      { "path": "pages/about" }
    ]
  }`

  it('#else 分支与 ifdef 分支互斥', () => {
    const doc = parse(source)
    expect(doc.evaluate('H5')).toEqual({
      pages: [
        { path: 'pages/web' },
        { path: 'pages/about' },
      ],
    })
    expect(doc.evaluate('MP-WEIXIN')).toEqual({
      pages: [
        { path: 'pages/native' },
        { path: 'pages/about' },
      ],
    })
  })

  it('#ifndef 的 #else 分支同样互斥', () => {
    const doc = parse(`{
      // #ifndef H5
      "native": 1,
      // #else
      "web": 2
      // #endif
    }`)
    expect(doc.evaluate('H5')).toEqual({ web: 2 })
    expect(doc.evaluate('MP-WEIXIN')).toEqual({ native: 1 })
  })

  it('stringify 输出等价的反向指令，而不是 #else', () => {
    const doc = parse(source)
    expect(doc.stringify()).toBe(`{
  "pages": [
    // #ifdef H5
    {
      "path": "pages/web"
    },
    // #endif
    // #ifndef H5
    {
      "path": "pages/native"
    },
    // #endif
    {
      "path": "pages/about"
    }
  ]
}`)
  })

  it('stringify 后重新解析，两个平台的求值不变', () => {
    const doc = parse(source)
    const reparsed = parse(doc.stringify())
    for (const platform of ['H5', 'MP-WEIXIN', 'APP-PLUS'])
      expect(reparsed.evaluate(platform)).toEqual(doc.evaluate(platform))
  })

  it('多余的 #else 与重复的 #else 抛错', () => {
    expect(() => parse(`{ "a": 1 // #else\n }`)).toThrow(/多余的 #else/)
    expect(() => parse(`{\n // #ifdef H5\n "a": 1,\n // #else\n "b": 2,\n // #else\n "c": 3\n // #endif\n }`)).toThrow(/重复的 #else/)
  })

  it('delete 的语义匹配能删掉命中平台的 #else 分支', () => {
    const doc = parse(source)
    doc.delete('MP-WEIXIN', ['pages'], { semantic: true })
    expect(doc.evaluate('MP-WEIXIN')).toEqual({
      pages: [
        { path: 'pages/about' },
      ],
    })
    // 语义删除按「生效于 MP-WEIXIN」判断：正向分支不生效，保留
    expect(doc.evaluate('H5')).toEqual({
      pages: [
        { path: 'pages/web' },
        { path: 'pages/about' },
      ],
    })
  })
})

describe('审查修复', () => {
  it('stringify 传负数缩进不抛错', () => {
    const doc = parse('{ "a": { "b": 1 } }')
    expect(() => doc.stringify(-1)).not.toThrow()
    expect(doc.stringify(-1)).toBe(doc.stringify(0))
  })

  it('深度嵌套到 3000 层仍可解析', () => {
    const depth = 3000
    const text = `${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}`
    expect(() => parse(text)).not.toThrow()
  })
})

describe('readme 完整示例', () => {
  const source = `{
  "pages": [
    // #ifdef H5
    { "path": "pages/web" },
    // #else
    { "path": "pages/native" },
    // #endif
    // #ifdef APP && VUE3
    { "path": "pages/vapor" },
    // #endif
    { "path": "pages/about" }
  ]
}`

  it('按示例求值', () => {
    const doc = parse(source)
    expect(doc.evaluate('H5')).toEqual({
      pages: [
        { path: 'pages/web' },
        { path: 'pages/about' },
      ],
    })
    expect(doc.evaluate('APP', ['VUE3'])).toEqual({
      pages: [
        { path: 'pages/native' },
        { path: 'pages/vapor' },
        { path: 'pages/about' },
      ],
    })
  })

  it('按示例序列化并往返', () => {
    const doc = parse(source)
    const text = doc.stringify()
    expect(text).toContain('// #ifdef H5')
    expect(text).toContain('// #ifndef H5')
    expect(text).toContain('// #ifdef APP && VUE3')
    expect(parse(text).evaluate('H5')).toEqual(doc.evaluate('H5'))
    expect(parse(text).evaluate('APP', ['VUE3'])).toEqual(doc.evaluate('APP', ['VUE3']))
  })
})
