import { describe, expect, it } from 'vitest'
import { parse } from '../src'
import { jsonu, jsonuBlock } from './fixtures'

describe('stringify', () => {
  it('parse 后 stringify 保持条件块且不重复嵌套', () => {
    const doc = parse(jsonu)
    expect(doc.stringify()).toBe(`{
  "pages": [
    {
      "path": "pages/index",
      "style": {
        "navigationBarTitleText": "默认"
      }
    },
    // #ifdef MP-WEIXIN
    {
      "path": "pages/wx",
      "style": {
        "navigationBarTitleText": "微信"
      }
    },
    // #endif
    {
      "path": "pages/about",
      "style": {
        "navigationBarTitleText": "关于"
      }
    }
  ]
}`)
  })

  it('ifndef + 块注释 stringify 往返保持条件块（统一输出 // 风格）', () => {
    const doc = parse(jsonuBlock)
    expect(doc.stringify()).toBe(`{
  "pages": [
    {
      "path": "pages/index"
    }
    // #ifndef H5
    , {
      "path": "pages/native"
    }
    // #endif
  ]
}`)
  })

  it('尾部条件节点将逗号放入条件块内，裁剪后为合法 JSON 且可无损往返', () => {
    const doc = parse(`{ "a": 1, "list": [1] }`)
    doc.merge('H5', { b: 2 })
    doc.merge('MP-WEIXIN', { c: 3 })
    doc.merge('H5', [2], ['list'])
    doc.merge('MP-WEIXIN', [3], ['list'])

    const output = doc.stringify()
    // 模拟 uni-app 预处理器按平台剥离不生效的条件块后，用原生 JSON.parse 验证无尾逗号
    const stripFor = (platform: string) => {
      const lines = output.split('\n')
      const kept: string[] = []
      let active = true
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed.startsWith('// #ifdef ')) {
          active = trimmed.slice('// #ifdef '.length) === platform
          continue
        }
        if (trimmed === '// #endif') {
          active = true
          continue
        }
        if (active)
          kept.push(line)
      }
      return JSON.parse(kept.join('\n'))
    }

    expect(stripFor('APP')).toEqual({
      a: 1,
      list: [1],
    })
    expect(stripFor('H5')).toEqual({
      a: 1,
      b: 2,
      list: [1, 2],
    })
    expect(stripFor('MP-WEIXIN')).toEqual({
      a: 1,
      c: 3,
      list: [1, 3],
    })

    const reparsed = parse(output)
    for (const p of ['APP', 'H5', 'MP-WEIXIN']) {
      expect(reparsed.evaluate(p)).toEqual(doc.evaluate(p))
    }
  })

  it('非有限 indent 按 0 处理，不抛 RangeError', () => {
    const doc = parse('{"a": 1}')
    expect(doc.stringify(Number.POSITIVE_INFINITY)).toBe(doc.stringify(0))
    expect(doc.stringify(Number.NaN)).toBe(doc.stringify(0))
  })
})
