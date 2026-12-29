const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

function load(file) {
  const context = {}
  vm.createContext(context)
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/^\.pragma library\s*/, ''),
    context,
    { filename: file })
  return context
}

const Logic = load('WorkspaceLogic.js')
const plain = value => JSON.parse(JSON.stringify(value))

const ws = (id, monitor) => ({ id, monitor })

test('closes a single gap and shifts everything above it down', () => {
  const plan = Logic.planCompaction([
    ws(1, 'DP-1'), ws(2, 'DP-1'), ws(3, 'DP-1'),
    ws(7, 'DP-1'), ws(8, 'DP-1'), ws(9, 'DP-1')
  ])
  assert.deepEqual(plain(plan), [
    { from: 7, to: 4, monitor: 'DP-1' },
    { from: 8, to: 5, monitor: 'DP-1' },
    { from: 9, to: 6, monitor: 'DP-1' }
  ])
})

test('leaves a contiguous sequence untouched', () => {
  const plan = Logic.planCompaction([ws(1, 'DP-1'), ws(2, 'DP-1'), ws(3, 'DP-1')])
  assert.deepEqual(plain(plan), [])
})

test('a lone monitor without blocks stays inside its own ten', () => {
  const plan = Logic.planCompaction([ws(11, 'DP-1'), ws(12, 'DP-1'), ws(14, 'DP-1')])
  assert.deepEqual(plain(plan), [{ from: 14, to: 13, monitor: 'DP-1' }])
})

test('replans later moves against the compacted sequence, not the old ids', () => {
  const plan = Logic.planCompaction([ws(1, 'DP-1'), ws(5, 'DP-1'), ws(7, 'DP-1')])
  assert.deepEqual(plain(plan), [
    { from: 5, to: 2, monitor: 'DP-1' },
    { from: 7, to: 3, monitor: 'DP-1' }
  ])
})

test('compacts two sequential monitor banks independently', () => {
  const plan = Logic.planCompaction([
    ws(1, 'DP-1'), ws(2, 'DP-1'), ws(4, 'DP-1'),
    ws(11, 'DP-2'), ws(12, 'DP-2'), ws(15, 'DP-2')
  ])
  assert.deepEqual(plain(plan), [
    { from: 4, to: 3, monitor: 'DP-1' },
    { from: 15, to: 13, monitor: 'DP-2' }
  ])
})

test('never steals an id owned by another monitor', () => {
  // Interleaved banks: odds on DP-1, evens on DP-2. Closing the apparent gap
  // on DP-1 would land on 2, which DP-2 already owns.
  const plan = Logic.planCompaction([
    ws(1, 'DP-1'), ws(3, 'DP-1'), ws(5, 'DP-1'),
    ws(2, 'DP-2'), ws(4, 'DP-2'), ws(6, 'DP-2')
  ])
  assert.deepEqual(plain(plan), [])
})

test('stops a monitor bank when its target is occupied elsewhere', () => {
  const plan = Logic.planCompaction([
    ws(1, 'DP-1'), ws(3, 'DP-1'), ws(5, 'DP-1'),
    ws(2, 'DP-2')
  ])
  // 3 would need 2 and 5 would need 3, but 2 belongs to DP-2.
  assert.deepEqual(plain(plan), [])
})

test('ignores special and malformed workspaces', () => {
  const plan = Logic.planCompaction([
    ws(-99, 'DP-1'), { id: 'special:scratchpad', monitor: 'DP-1' },
    { id: 'abc', monitor: 'DP-1' }, { id: null, monitor: 'DP-1' },
    null
  ])
  assert.deepEqual(plain(plan), [])
})

test('handles unsorted input and an onlyMonitor filter', () => {
  const plan = Logic.planCompaction([
    ws(9, 'DP-1'), ws(1, 'DP-1'), ws(3, 'DP-1'),
    ws(12, 'DP-2'), ws(14, 'DP-2')
  ], 'DP-2')
  assert.deepEqual(plain(plan), [{ from: 14, to: 13, monitor: 'DP-2' }])
})

test('closing workspace 1 pulls the rest down', () => {
  const live = [2, 3, 4, 5, 6].map(id => ws(id, 'DP-1'))
  const expected = [2, 3, 4, 5, 6].map(id => ({ from: id, to: id - 1, monitor: 'DP-1' }))
  assert.deepEqual(plain(Logic.planCompaction(live, '', { 'DP-1': 0 })), expected)
  assert.deepEqual(plain(Logic.planCompaction(live)), expected)
})

test('a lone workspace becomes the first one', () => {
  assert.deepEqual(plain(Logic.planCompaction([ws(7, 'DP-1')])),
    [{ from: 7, to: 1, monitor: 'DP-1' }])
})

test('several monitors without blocks keep their lowest ids', () => {
  assert.deepEqual(plain(Logic.planCompaction([ws(2, 'DP-1'), ws(3, 'DP-2'), ws(5, 'DP-2')])),
    [{ from: 5, to: 4, monitor: 'DP-2' }])
})

test('each monitor compacts to the start of its own block', () => {
  const plan = Logic.planCompaction([
    ws(2, 'DP-1'), ws(4, 'DP-1'), ws(12, 'DP-2'), ws(15, 'DP-2')
  ], '', { 'DP-1': 0, 'DP-2': 1 })
  assert.deepEqual(plain(plan), [
    { from: 2, to: 1, monitor: 'DP-1' },
    { from: 4, to: 2, monitor: 'DP-1' },
    { from: 12, to: 11, monitor: 'DP-2' },
    { from: 15, to: 12, monitor: 'DP-2' }
  ])
})

test('guests, pinned ids and ids on another monitor are packed around', () => {
  const plan = Logic.planCompaction([
    ws(1, 'DP-2'), ws(3, 'DP-1'), ws(4, 'DP-1'), ws(6, 'DP-1'), ws(25, 'DP-1')
  ], '', { 'DP-1': 0, 'DP-2': 1 }, [4])
  assert.deepEqual(plain(plan), [
    { from: 3, to: 2, monitor: 'DP-1' },
    { from: 6, to: 3, monitor: 'DP-1' }
  ])
})

test('reads the Omarchy state files', () => {
  assert.deepEqual(plain(Logic.parseBlocks('0\tDP-1\tHP Inc. HP E23\n1\t\tFALLBACK\n2\teDP-1\tPanel\n')),
    { 'DP-1': 0, 'eDP-1': 2 })
  assert.deepEqual(plain(Logic.parseBlocks('')), {})
  assert.deepEqual(plain(Logic.parseBlocks('junk\n\tDP-1\tx\n')), {})
  assert.deepEqual(plain(Logic.parseMerged('4\t12\tHP Inc.\n\njunk\n')), [4])
})

test('a bar shows the ten slots of its own block once', () => {
  const rows = [
    { id: 1, monitor: 'DP-1', shown: true }, { id: 11, monitor: 'DP-2', shown: true }
  ]
  const ids = Logic.blockVisibleIds(rows, 'DP-2', [1], true, true, 100)
  assert.deepEqual(plain(ids), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
})

test('a bar lists its own workspaces in use, then guests', () => {
  const rows = [
    { id: 3, monitor: 'DP-2', shown: true }, { id: 12, monitor: 'DP-2', shown: true },
    { id: 11, monitor: 'DP-2', shown: true }, { id: 13, monitor: 'DP-2', shown: false },
    { id: 1, monitor: 'DP-1', shown: true }, { id: -99, monitor: 'DP-2', shown: true }
  ]
  assert.deepEqual(plain(Logic.blockVisibleIds(rows, 'DP-2', [1], true, false, 10)), [11, 12, 3])
  assert.deepEqual(plain(Logic.blockVisibleIds(rows, 'DP-2', [1, 0], false, false, 10)), [1, 3, 11, 12])
})
