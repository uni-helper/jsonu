import { describe, expect, it } from 'vitest'
import { COMMON, parse } from '../src'
import { jsonu } from './fixtures'

describe('set', () => {
  it('在根级覆盖平台数据', () => {
    const doc = parse(jsonu)
    doc.set('MP-WEIXIN', {
      globalStyle: { navigationBarTitleText: '微信全局' },
    })
    expect(doc.evaluate('MP-WEIXIN')).toEqual({
      pages: [
        {
          path: 'pages/index',
          style: { navigationBarTitleText: '默认' },
        },
        {
          path: 'pages/wx',
          style: { navigationBarTitleText: '微信' },
        },
        {
          path: 'pages/about',
          style: { navigationBarTitleText: '关于' },
        },
      ],
      globalStyle: { navigationBarTitleText: '微信全局' },
    })
    expect(doc.evaluate('H5')).toEqual({
      pages: [
        {
          path: 'pages/index',
          style: { navigationBarTitleText: '默认' },
        },
        {
          path: 'pages/about',
          style: { navigationBarTitleText: '关于' },
        },
      ],
    })
  })

  it('在嵌套路径覆盖', () => {
    const doc = parse(jsonu)
    doc.set('MP-WEIXIN', { navigationBarTitleText: '微信标题' }, ['pages', 0, 'style'])
    expect(doc.evaluate('MP-WEIXIN')).toEqual({
      pages: [
        {
          path: 'pages/index',
          style: { navigationBarTitleText: '微信标题' },
        },
        {
          path: 'pages/wx',
          style: { navigationBarTitleText: '微信' },
        },
        {
          path: 'pages/about',
          style: { navigationBarTitleText: '关于' },
        },
      ],
    })
    expect(doc.evaluate('H5')).toEqual({
      pages: [
        {
          path: 'pages/index',
          style: { navigationBarTitleText: '默认' },
        },
        {
          path: 'pages/about',
          style: { navigationBarTitleText: '关于' },
        },
      ],
    })
  })

  it('set 后 stringify 输出带条件注释', () => {
    const doc = parse(jsonu)
    doc.set('MP-WEIXIN', {
      globalStyle: { navigationBarTitleText: '微信' },
    })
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
  // #ifdef MP-WEIXIN
  , "globalStyle": {
    "navigationBarTitleText": "微信"
  }
  // #endif
}`)
  })

  it('set 只覆盖同平台正向条件块，不误删 #ifndef 与 #else 分支', () => {
    const withElse = parse(`{
      // #ifdef H5
      "a": 1,
      // #else
      "b": 2
      // #endif
    }`)
    withElse.set('H5', { a: 10 })
    expect(withElse.evaluate('H5')).toEqual({ a: 10 })
    expect(withElse.evaluate('MP-WEIXIN')).toEqual({ b: 2 })

    const withIfndef = parse(`{
      // #ifndef H5
      "native": 1
      // #endif
    }`)
    withIfndef.set('H5', { web: 2 })
    expect(withIfndef.evaluate('H5')).toEqual({ web: 2 })
    expect(withIfndef.evaluate('MP-WEIXIN')).toEqual({ native: 1 })

    // #ifndef H5 的 #else 分支有效语义为 #ifdef H5，应被 set('H5') 替换
    const ifndefElse = parse(`{
      // #ifndef H5
      "native": 1,
      // #else
      "web": 2
      // #endif
    }`)
    ifndefElse.set('H5', { web: 20 })
    expect(ifndefElse.evaluate('H5')).toEqual({ web: 20 })
    expect(ifndefElse.evaluate('MP-WEIXIN')).toEqual({ native: 1 })
  })

  it('路径导航优先命中最后一个无条件成员，不落入其他平台条件分支', () => {
    const conditionalFirst = parse(`{
      // #ifdef H5
      "style": { "x": 1 },
      // #endif
      "style": { "x": 0 }
    }`)
    conditionalFirst.set('MP-WEIXIN', { y: 2 }, ['style'])
    expect(conditionalFirst.evaluate('MP-WEIXIN')).toEqual({
      style: { x: 0, y: 2 },
    })

    const duplicateCommon = parse(`{
      "style": { "x": 1 },
      "style": { "x": 2 }
    }`)
    duplicateCommon.set(COMMON, { y: 3 }, ['style'])
    expect(duplicateCommon.evaluate('H5')).toEqual({
      style: { x: 2, y: 3 },
    })

    // 仅存在其他平台的条件成员时，新无条件中间节点不覆盖原平台分支
    const onlyOtherPlatform = parse(`{
      // #ifdef H5
      "style": { "x": 1 }
      // #endif
    }`)
    onlyOtherPlatform.set('MP-WEIXIN', { y: 2 }, ['style'])
    expect(onlyOtherPlatform.evaluate('H5')).toEqual({
      style: { x: 1 },
    })
    expect(onlyOtherPlatform.evaluate('MP-WEIXIN')).toEqual({
      style: { y: 2 },
    })
  })

  it('set / merge 校验失败时保持原子性，不破坏已有数据也不残留空容器', () => {
    const doc1 = parse(`{
      "style": {
        // #ifdef MP-WEIXIN
        "x": 1
        // #endif
      }
    }`)
    const before1 = doc1.stringify()
    expect(() => doc1.set('MP-WEIXIN', [1, 2], ['style'])).toThrow(/对象容器需要对象数据/)
    expect(doc1.stringify()).toBe(before1)

    const doc2 = parse(`{}`)
    expect(() => doc2.set('MP-WEIXIN', { a: undefined }, ['p', 'q'])).toThrow(/不支持的数据类型/)
    expect(doc2.stringify()).toBe('{}')

    const doc3 = parse(`{}`)
    expect(() => doc3.merge('MP-WEIXIN', { x: 1 }, ['newObj', 'arr', 5])).toThrow(/数组索引越界/)
    expect(doc3.stringify()).toBe('{}')
  })

  it('set / merge 拒绝空白、含首尾空格或含换行的 platform 以及循环引用', () => {
    const doc = parse(`{}`)
    for (const bad of [
      '',
      '   ',
      ' H5',
      'H5 ',
      'H5\n"injected": 1,',
      'H5\r',
    ]) {
      expect(() => doc.set(bad, { a: 1 })).toThrow(/无效的平台标识/)
      expect(() => doc.merge(bad, { a: 1 })).toThrow(/无效的平台标识/)
    }
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => doc.set('H5', circular)).toThrow(/循环引用/)
    expect(doc.stringify()).toBe('{}')
  })
})
