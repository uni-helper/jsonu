import { describe, expect, it } from 'vitest'
import { parse } from '../src'

describe('parse 单趟解析', () => {
  it('字符串转义还原成实际字符', () => {
    const doc = parse(`{ "a": "x\\u00e9", "b": "\\"q\\"", "c": "tab\\there", "d": "\\\\" }`)
    expect(doc.evaluate('H5')).toEqual({
      a: 'xé',
      b: '"q"',
      c: 'tab\there',
      d: '\\',
    })
  })

  it('字符串里的 // 不当注释', () => {
    const doc = parse(`{ "a": "// #ifdef H5" }`)
    expect(doc.evaluate('H5')).toEqual({ a: '// #ifdef H5' })
  })

  it('数字按 JSON 规则解析', () => {
    const doc = parse(`{ "a": -0, "b": 1.5, "c": 1e3, "d": -2.5e-3, "e": 0 }`)
    expect(doc.evaluate('H5')).toEqual({
      a: -0,
      b: 1.5,
      c: 1000,
      d: -0.0025,
      e: 0,
    })
  })

  it('拒绝前导零与尾逗号', () => {
    expect(() => parse(`{ "a": 01 }`)).toThrow(/Unexpected token/)
    expect(() => parse(`{ "a": 1, }`)).toThrow(/Unexpected token/)
    expect(() => parse(`{ "a": [1, ] }`)).toThrow(/Unexpected token/)
  })

  it('条件按成员起始位置判定', () => {
    // 冒号前的普通注释不影响成员条件
    const doc = parse(`{
      "a" /* note */ : { "x": 1 },
      // #ifdef H5
      "b": 2
      // #endif
    }`)
    expect(doc.evaluate('MP-WEIXIN')).toEqual({
      a: { x: 1 },
    })
    expect(doc.stringify()).toBe(`{
  "a": {
    "x": 1
  }
  // #ifdef H5
  , "b": 2
  // #endif
}`)
  })

  it('跨容器嵌套条件各自挂在对应层级', () => {
    const doc = parse(`{
      // #ifdef H5
      "a": {
        // #ifdef MP-WEIXIN
        "b": 1,
        // #endif
        "c": 2
      },
      // #endif
      "d": 3
    }`)
    expect(doc.evaluate('MP-WEIXIN')).toEqual({ d: 3 })
    expect(doc.stringify()).toBe(`{
  // #ifdef H5
  "a": {
    // #ifdef MP-WEIXIN
    "b": 1,
    // #endif
    "c": 2
  },
  // #endif
  "d": 3
}`)
  })

  it('同容器嵌套条件合并外层与内层表达式，不向其他平台泄漏', () => {
    const doc = parse(`{
      "pages": [
        // #ifdef APP
        { "path": "pages/app" },
        // #ifdef VUE3
        { "path": "pages/app-vue3" },
        // #endif
        // #endif
        // #ifndef H5
        // #ifdef H5 || WEB || MP-WEIXIN
        { "path": "pages/mp-only" },
        // #endif
        // #endif
        { "path": "pages/index" }
      ]
    }`)
    // H5 + VUE3 不应匹配 #ifdef APP 内的 #ifdef VUE3
    expect(doc.evaluate('H5', ['VUE3'])).toEqual({
      pages: [
        { path: 'pages/index' },
      ],
    })
    expect(doc.evaluate('APP', ['VUE3'])).toEqual({
      pages: [
        { path: 'pages/app' },
        { path: 'pages/app-vue3' },
        { path: 'pages/index' },
      ],
    })
    expect(doc.evaluate('MP-WEIXIN')).toEqual({
      pages: [
        { path: 'pages/mp-only' },
        { path: 'pages/index' },
      ],
    })
    // stringify 输出合成表达式并可无损往返求值
    const str = doc.stringify()
    expect(str).toContain('// #ifdef APP && VUE3')
    expect(str).toContain('// #ifdef !H5 && (H5 || WEB || MP-WEIXIN)')
    const reparsed = parse(str)
    for (const [p, d] of [
      [
        'H5',
        ['VUE3'],
      ],
      [
        'APP',
        ['VUE3'],
      ],
      ['MP-WEIXIN', undefined],
    ] as const) {
      expect(reparsed.evaluate(p, d)).toEqual(doc.evaluate(p, d))
    }
  })

  it('值内部遇到 #else 时不翻转外层已开始的成员条件', () => {
    const doc = parse(`{
      // #ifdef H5
      "a": {
        "x": 1,
        // #else
        "y": 2
      }
      // #endif
    }`)
    expect(doc.evaluate('H5')).toEqual({
      a: { x: 1, y: 2 },
    })
    expect(doc.evaluate('MP-WEIXIN')).toEqual({})
  })

  it('指令注释支持无空格、多空格、Tab 与尾随空白', () => {
    const doc = parse(`{
      //#ifdef H5
      "noSpace": 1,
      //#endif
      //  #ifdef\t\tMP-WEIXIN   
      "multiSpace": 2,
      // #else   
      "elseBranch": 3,
      // #endif   
      /*#ifdef H5*/
      "blockNoSpace": 4,
      /*#endif*/
      /*  #ifndef  H5  */
      "blockSpaces": 5,
      /*  #endif  */
      "common": 6
    }`)
    expect(doc.evaluate('H5')).toEqual({
      noSpace: 1,
      elseBranch: 3,
      blockNoSpace: 4,
      common: 6,
    })
    expect(doc.evaluate('MP-WEIXIN')).toEqual({
      multiSpace: 2,
      blockSpaces: 5,
      common: 6,
    })
    // #endif 后跟非空白字符不是合法指令，不误配对
    expect(() => parse('{\n// #ifdef H5\n"a": 1\n// #endif extra\n}')).toThrow(/未闭合的 #ifdef/)
  })

  it('支持 UTF-8 BOM 并保持错误列号准确', () => {
    const doc = parse('\uFEFF{"a": 1}')
    expect(doc.evaluate('H5')).toEqual({ a: 1 })
    expect(() => parse('\uFEFFinvalid')).toThrow(/\(1:1\)/)
  })

  it('拒绝字符串中的未转义控制字符', () => {
    expect(() => parse('{"a": "line1\nline2"}')).toThrow(SyntaxError)
    expect(() => parse('{"a": "tab\there"}')).toThrow(SyntaxError)
    expect(() => parse('{"a": "ok\\"bad\nline"}')).toThrow(SyntaxError)
  })

  it('指令不成对时抛错', () => {
    expect(() => parse(`{ // #ifdef H5\n "a": 1 }`)).toThrow(/未闭合的 #ifdef/)
    expect(() => parse(`{ "a": 1 // #endif\n }`)).toThrow(/多余的 #endif/)
  })

  it('大型 pages 数组解析与裁剪', () => {
    const entries: string[] = []
    for (let i = 0; i < 5000; i++) {
      const entry = `    { "path": "pages/p${i}" }`
      entries.push(i % 4 === 0
        ? `    // #ifdef MP-WEIXIN\n${entry}\n    // #endif`
        : entry)
    }
    const lines = entries.map((entry, i) => entry.includes('#endif')
      ? entry.replace(/\n {4}\/\/ #endif$/, i < entries.length - 1
          ? ',\n    // #endif'
          : '\n    // #endif')
      : entry + (i < entries.length - 1
        ? ','
        : ''))
    const text = `{\n  "pages": [\n${lines.join('\n')}\n  ]\n}`

    const doc = parse(text)
    expect(doc.evaluate<{ pages: { path: string }[] }>('H5').pages).toHaveLength(3750)
    expect(doc.evaluate<{ pages: { path: string }[] }>('MP-WEIXIN').pages).toHaveLength(5000)
    expect(doc.stringify()).toContain('// #ifdef MP-WEIXIN')
  })
})
