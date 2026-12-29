.pragma library

// Pure workspace-compaction planning. Kept free of Quickshell types so the
// rules that decide which workspace ids move can run under Node in tests.
//
// Hyprland hands out numeric workspace ids and never reuses the gap a
// destroyed workspace leaves behind. `hl.dsp.workspace.change_id` can move a
// live workspace, windows included, onto a free id. This module answers the
// only question that matters before doing that: which id moves where.

// Normalise the workspace list the caller got from `hyprctl -j workspaces`.
// Only positive numeric ids can be changed: special workspaces are negative
// and named workspaces have a managed id that `change_id` refuses to touch.
function numericWorkspaces(workspaces) {
  var result = []
  if (!workspaces) return result

  for (var i = 0; i < workspaces.length; i++) {
    var workspace = workspaces[i]
    if (!workspace) continue

    var id = Number(workspace.id)
    if (!isFinite(id) || id <= 0 || Math.floor(id) !== id) continue

    result.push({
      id: id,
      monitor: String(workspace.monitor || "")
    })
  }
  return result
}

// Omarchy 4.6 gives every monitor a block of ten ids (1-10, 11-20, ...) and
// resolves SUPER+number inside the focused monitor's block.
var SLOTS = 10

function blockOf(id) {
  return Math.floor((id - 1) / SLOTS)
}

function slotOf(id) {
  return (id - 1) % SLOTS + 1
}

// Connector -> block, from Omarchy's `monitors/workspaces` state file. Each
// line is "block<TAB>connector<TAB>identity"; an unplugged monitor keeps its
// line with an empty connector. An Omarchy without the file yields {}.
function parseBlocks(text) {
  var blocks = {}
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var fields = lines[i].split("\t")
    if (fields.length < 3 || fields[1] === "" || !/^\d+$/.test(fields[0])) continue
    blocks[fields[1]] = parseInt(fields[0], 10)
  }
  return blocks
}

// Ids of workspaces waiting for an unplugged monitor to come back, from
// Omarchy's `monitors/workspaces-merged` ("id<TAB>original id<TAB>identity").
function parseMerged(text) {
  var ids = []
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var match = /^(\d+)\t\d+\t./.exec(lines[i])
    if (match) ids.push(parseInt(match[1], 10))
  }
  return ids
}

// Plans the moves that close every gap inside each monitor's own sequence.
//
// With a block for the monitor, its sequence starts at the block's first id, so
// closing workspace 1 pulls the rest down to 1. Ids outside the block are
// guests and stay put, and so do `pinned` ids: Omarchy remembers those by
// number to send them home when their monitor returns. Ids that stay put, or
// that sit on another monitor, are packed around.
//
// Without blocks (Omarchy before 4.6) a lone monitor starts at the first id of
// the ten its lowest workspace is in. Several monitors may be split any way the
// user's rules say, so each keeps its lowest id, and a monitor's plan stops
// when another one owns the target. That is what keeps interleaved layouts
// (odds on one monitor, evens on another) stable.
//
// The returned moves are in ascending source order, which is also a safe
// execution order: each target has already been vacated by the move before it.
function planCompaction(workspaces, onlyMonitor, blocks, pinned) {
  var list = numericWorkspaces(workspaces)
  if (list.length === 0) return []

  var groups = {}
  var order = []
  for (var i = 0; i < list.length; i++) {
    var monitor = list[i].monitor
    if (!groups[monitor]) {
      groups[monitor] = []
      order.push(monitor)
    }
    groups[monitor].push(list[i].id)
  }

  var plans = []
  for (var g = 0; g < order.length; g++) {
    var groupMonitor = order[g]
    if (onlyMonitor && groupMonitor !== onlyMonitor) continue

    var block = blocks ? blocks[groupMonitor] : undefined
    var hasBlock = block !== undefined

    // Ids this monitor may move, and ids nothing may move onto.
    var ids = []
    var blocked = {}
    for (var m = 0; m < list.length; m++) {
      var candidate = list[m].id
      var movable = list[m].monitor === groupMonitor
        && (!hasBlock || blockOf(candidate) === block)
        && !(pinned && pinned.indexOf(candidate) !== -1)
      if (movable) ids.push(candidate)
      else blocked[candidate] = true
    }
    if (ids.length === 0) continue
    ids.sort(function(left, right) { return left - right })

    var nextFree = ids[0]
    if (hasBlock) nextFree = block * SLOTS + 1
    else if (order.length === 1) nextFree = blockOf(ids[0]) * SLOTS + 1

    for (var j = 0; j < ids.length; j++) {
      var id = ids[j]
      // Never skips past `id` itself, which is not blocked.
      if (hasBlock) while (blocked[nextFree]) nextFree++
      if (id > nextFree) {
        if (blocked[nextFree]) break
        plans.push({ from: id, to: nextFree, monitor: groupMonitor })
      }
      nextFree++
    }
  }

  return plans
}

// The pills of a bar whose monitor has a block: the block's own workspaces,
// then guests, which had no room in the block. `rows` are
// { id, monitor, shown }, where `shown` means it holds windows or is active.
// `ownBlocks` is the bar's own block, or every monitor's when the bar is not
// per monitor. `maxSlot` caps the numbers within a block.
function blockVisibleIds(rows, monitor, ownBlocks, perMonitor, showEmpty, maxSlot) {
  var limit = Math.min(SLOTS, maxSlot)
  var own = []
  var guests = []

  if (showEmpty) {
    for (var b = 0; b < ownBlocks.length; b++) {
      for (var slot = 1; slot <= limit; slot++) own.push(ownBlocks[b] * SLOTS + slot)
    }
  }

  for (var i = 0; i < rows.length; i++) {
    var row = rows[i]
    if (!(row.id > 0) || !row.shown) continue
    // An unknown owner is kept rather than dropped: better a stray pill than
    // a workspace that silently vanishes from every bar.
    if (perMonitor && row.monitor !== "" && row.monitor !== monitor) continue
    var target = ownBlocks.indexOf(blockOf(row.id)) !== -1 ? own : guests
    if (target === own && slotOf(row.id) > limit) continue
    if (target.indexOf(row.id) === -1) target.push(row.id)
  }

  var ascending = function(left, right) { return left - right }
  return own.sort(ascending).concat(guests.sort(ascending))
}
