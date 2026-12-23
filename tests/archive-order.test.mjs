import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveOrder } from '../ui/archive-order.mjs'

const recent = (a,b) => b.at - a.at

test('series stay together, recent bookings and future dates cannot move earlier episodes ahead', () => {
  const works = [17,15,14,13,12,20,19,18,16,11,10,9,2,1].map((episode,i) => ({ series:'AI', episode:String(episode), at:100 - i }))
  works.splice(1,0,{ series:'B', episode:'02', at:99 })
  const before = structuredClone(works)
  assert.deepEqual(archiveOrder(works, recent).map(w => w.episode), '20 19 18 17 16 15 14 13 12 11 10 9 2 1 02'.split(' '))
  assert.deepEqual(works, before)
})

test('Chinese ordinals, explicit title prefixes, editions, duplicate and absent numbers', () => {
  const works = ['四期','未编号 2026','第04期-海外','第十一期','第04期-国内','三期','第十期','02','2'].map((title,i) => ({
    series:'A', title, episode:title.includes('-') ? '' : title, at:i,
  }))
  assert.deepEqual(archiveOrder(works, recent).map(w => w.title), ['第十一期','第十期','第04期-国内','第04期-海外','四期','三期','2','02','未编号 2026'])
})
