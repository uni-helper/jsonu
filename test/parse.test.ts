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
  },
  // #ifdef H5
  "b": 2
  // #endif
}`)
  })

  it('嵌套条件按最内层标签输出（既有语义）', () => {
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
    // 嵌套块拍平：只保留最内层标签（既有语义，见 README 注意事项）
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
