import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import babel from 'next/dist/compiled/babel/core.js'
import reactPreset from 'next/dist/compiled/babel/preset-react.js'

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('.jsx') && /^\.\.?\/.*[^.]$/.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
      for (const ext of ['.jsx', '.js', '.mjs']) {
        try { return next(`${specifier}${ext}`, context) } catch { /* try next */ }
      }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context)
    const { code } = babel.transformSync(readFileSync(new URL(url), 'utf8'), {
      presets: [[reactPreset, { runtime: 'automatic' }]],
      babelrc: false,
      configFile: false,
    })
    return { format: 'module', source: code, shortCircuit: true }
  },
})

const {
  WorkbenchSkeleton,
  WorkbenchLoadError,
  InlineSkeleton,
  StorageBodySkeleton,
  DraftListSkeleton,
} = await import('../ui/LoadingSkeleton.jsx')
const { default: Workbench } = await import('../ui/Workbench.jsx')
hooks.deregister()

test('WorkbenchSkeleton renders a neutral boot shell before client hash resolution', () => {
  const html = renderToStaticMarkup(React.createElement(WorkbenchSkeleton, { view: 'overview', routeReady: false }))
  assert.match(html, /sk-boot/)
  assert.match(html, /aria-busy="true"/)
  assert.match(html, /正在读取工作区记录…/)
  assert.doesNotMatch(html, /focus-main|sk-fans|archive-grid/)
})

test('WorkbenchSkeleton matches every page and sub-view layout cleanly', () => {
  const cases = [
    ['overview', {}, [/data-skeleton-view="overview"/, /focus-main/, /sk-hero/, /focus-agenda/, /focus-recent/, /fan-summary/, /pac-grid/]],
    ['archive', {}, [/data-skeleton-view="archive"/, /<h1>作品<\/h1>/, /archive-grid/]],
    ['archive', { layout: 'list' }, [/<h1>作品<\/h1>/, /archive-list/]],
    ['distribution', { view: 'list' }, [/<h1>发布<\/h1>/, /publish-matrix/, /href="#distribution" class="filter-pill on"/]],
    ['distribution', { view: 'calendar' }, [/<h1>发布<\/h1>/, /panel cal/, /周一/, /href="#calendar" class="filter-pill on"/]],
    ['analytics', { view: 'overview' }, [/<h1>数据分析<\/h1>/, /analytics-overview/, /overview-metrics/, /href="#analytics" class="filter-pill on"/]],
    ['analytics', { view: 'fans' }, [/<h1>数据分析<\/h1>/, /fan-analysis sk-fans/, /fa-summary/, /fa-charts/, /fa-details/, /href="#analytics\?view=fans" class="filter-pill on"/]],
    ['analytics', { view: 'performance' }, [/<h1>数据分析<\/h1>/, /class="g4"/, /sk-review-list/, /href="#analytics\?view=performance" class="filter-pill on"/]],
    ['analytics', { view: 'compare' }, [/<h1>数据分析<\/h1>/, /archive-compare/, /archive-picker/, /href="#analytics\?view=compare" class="filter-pill on"/]],
    ['storage', {}, [/<h1>存储管理<\/h1>/, /storage-capacity/, /storage-list/]],
    ['drafts', {}, [/<h1>创作稿<\/h1>/, /sk-draft-list/]],
    ['agent', {}, [/bot-workbench/, /agent-session chat-desk sk-agent/, /agent-session-nav/, /agent-session-stream/]],
  ]
  for (const [view, filter, patterns] of cases) {
    const html = renderToStaticMarkup(React.createElement(WorkbenchSkeleton, { view, filter, routeReady: true }))
    assert.match(html, /aria-busy="true"/, `${view} should set aria-busy`)
    assert.equal((html.match(/role="status"/g) || []).length, 1, `${view} should expose exactly one status node`)
    for (const pattern of patterns) assert.match(html, pattern, `${view} (${JSON.stringify(filter)}) failed ${pattern}`)
  }
})

test('Standalone secondary skeletons preserve accessible status labels', () => {
  const inline = renderToStaticMarkup(React.createElement(InlineSkeleton, { label: '正在读取账号…', rows: 2, card: true, className: 'wide accounts-loading' }))
  assert.match(inline, /role="status"/)
  assert.match(inline, /aria-busy="true"/)
  assert.match(inline, /正在读取账号…/)
  assert.equal((inline.match(/sk-inline-card/g) || []).length, 2)

  const storage = renderToStaticMarkup(React.createElement(StorageBodySkeleton))
  assert.match(storage, /role="status"/)
  assert.match(storage, /正在读取存储数据…/)
  assert.match(storage, /storage-capacity/)

  const drafts = renderToStaticMarkup(React.createElement(DraftListSkeleton))
  assert.match(drafts, /role="status"/)
  assert.match(drafts, /正在读取草稿…/)
  assert.match(drafts, /sk-draft-list/)
})

test('WorkbenchLoadError renders alert state and retry button', () => {
  const idle = renderToStaticMarkup(React.createElement(WorkbenchLoadError, { error: '服务暂时不可用', syncing: false, onRetry: () => {} }))
  assert.match(idle, /role="alert"/)
  assert.match(idle, /无法读取工作区记录/)
  assert.match(idle, /服务暂时不可用/)
  assert.match(idle, />重试<\/button>/)

  const busy = renderToStaticMarkup(React.createElement(WorkbenchLoadError, { error: '服务暂时不可用', syncing: true, onRetry: () => {} }))
  assert.match(busy, /disabled=""/)
  assert.match(busy, />重试中…<\/button>/)
})

test('Workbench SSR renders cleanly without window and uses boot shell instead of narrow empty-state bar', () => {
  const html = renderToStaticMarkup(React.createElement(Workbench))
  assert.match(html, /sk-boot/)
  assert.doesNotMatch(html, /<p class="empty-state">正在读取工作区记录…<\/p>/)
})
