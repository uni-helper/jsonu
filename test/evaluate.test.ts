import { describe, expect, it } from 'vitest'
import { parse } from '../src'
import { jsonu } from './fixtures'

describe('evaluate', () => {
  it('h5 平台：剔除 MP-WEIXIN 条件块', () => {
    const doc = parse(jsonu)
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

  it('mP-WEIXIN 平台：保留条件块', () => {
    const doc = parse(jsonu)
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
    })
  })

  it('__proto__ 键按自有属性定义，不污染原型（与 JSON.parse 一致）', () => {
    const doc = parse('{"__proto__": {"polluted": 1}, "safe": true}')
    const obj = doc.evaluate<Record<string, unknown>>('H5')
    expect(Object.hasOwn(obj, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(obj)).toBe(Object.prototype)
    expect(obj.polluted).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(obj, '__proto__')?.value).toEqual({ polluted: 1 })
  })
})
