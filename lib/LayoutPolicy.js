.pragma library

// Where the dashboard goes on a Display and how much of it is usable.
//
// Screen selection follows the shape of lacuna-shell's ScreenModel.js
// (github.com/OldJobobo/lacuna-shell, MIT, Copyright (c) 2026 Lacuna Omarchy
// Plugins contributors), narrowed to pinning by output name.
//
// A Display names its output by port ("HDMI-A-2") or, as Hyprland's monitor
// rules do, by EDID description ("desc:JRP JRP7006H 0"), so it follows the
// panel to whatever port it is plugged into and shows nothing while another
// monitor holds that port.

var DESC_PREFIX = "desc:"

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function screenName(screen) {
  if (!screen || screen.name === undefined || screen.name === null) return ""
  return String(screen.name)
}

// Screens that show the Display. Empty while the output is unplugged, which is
// what lets a Variants over this list tear the surface down and bring it back.
function displayScreens(screens, displayName) {
  var wanted = String(displayName || "").trim()
  var source = screens && screens.length !== undefined ? screens : []
  var out = []
  if (wanted === "") return out
  for (var i = 0; i < source.length; i++) {
    if (screenName(source[i]) !== wanted) continue
    out.push(source[i])
    break
  }
  return out
}

function isDescName(name) {
  return typeof name === "string" && name.indexOf(DESC_PREFIX) === 0
}

// The description a desc: name asks for, trimmed as Hyprland trims it; "" for
// a port name.
function descSelector(name) {
  return isDescName(name) ? name.slice(DESC_PREFIX.length).trim() : ""
}

function field(monitor, key) {
  return typeof monitor[key] === "string" ? monitor[key] : ""
}

// Whether a monitor from `hyprctl -j monitors` answers to a desc: selector.
// Mirrors Hyprland's CMonitor::matchesStaticSelector (0.56): the selector is a
// prefix of the description or of "<make> <model> <serial>", with commas
// removed from both.
function describesMonitor(monitor, selector) {
  if (!monitor || typeof selector !== "string" || selector === "") return false
  var description = field(monitor, "description").replace(/,/g, "")
  var short = (field(monitor, "make") + " " + field(monitor, "model") + " " + field(monitor, "serial")).trim().replace(/,/g, "")
  return description.indexOf(selector) === 0 || short.indexOf(selector) === 0
}

// Quickshell's screen carries the EDID model but no make or serial. A screen
// whose model differs from what hyprctl last said is on its port is another
// monitor plugged in since that read, so it is not taken at hyprctl's word.
function sameModel(screen, monitor) {
  var model = screen && typeof screen.model === "string" ? screen.model : ""
  return model === "" || model === field(monitor, "model")
}

// The output each Display is on now. `displays`: Config's, in order;
// `screens`: Quickshell.screens; `monitors`: DetectPolicy.parseMonitors'
// list, null until it is read. A port name is on its port while a screen is
// there; a desc: name is on the first connected monitor it describes. An
// output holds one Display, the first in Config order: a later Display that
// wants it is on no output and listed in `conflicts`.
// -> { outputs: { <Display name>: output, "" when on none },
//      conflicts: [{ name, output, holder }] }
function displayOutputs(displays, screens, monitors) {
  var list = Array.isArray(displays) ? displays : []
  var source = screens && screens.length !== undefined ? screens : []
  var connected = {}
  for (var i = 0; i < source.length; i++) {
    var port = screenName(source[i])
    if (port !== "" && !own(connected, port)) connected[port] = source[i]
  }
  var known = Array.isArray(monitors) ? monitors : []
  var claimed = {}
  var outputs = {}
  var conflicts = []
  for (var d = 0; d < list.length; d++) {
    var display = list[d]
    if (!display || typeof display.name !== "string" || own(outputs, display.name)) continue
    var name = display.name
    var output = ""
    var taken = ""
    if (isDescName(name)) {
      var selector = descSelector(name)
      for (var m = 0; m < known.length; m++) {
        var monitor = known[m]
        if (!monitor || monitor.disabled === true || typeof monitor.name !== "string" || !own(connected, monitor.name)) continue
        if (!describesMonitor(monitor, selector) || !sameModel(connected[monitor.name], monitor)) continue
        if (own(claimed, monitor.name)) {
          if (taken === "") taken = monitor.name
          continue
        }
        output = monitor.name
        break
      }
    } else if (name !== "" && own(connected, name)) {
      if (own(claimed, name)) taken = name
      else output = name
    }
    if (output !== "") claimed[output] = name
    else if (taken !== "") conflicts.push({ name: name, output: taken, holder: claimed[taken] })
    outputs[name] = output
  }
  return { outputs: outputs, conflicts: conflicts }
}

// The output a Display is on in a displayOutputs result, or "".
function outputFor(resolved, name) {
  var outputs = resolved && resolved.outputs ? resolved.outputs : {}
  return typeof name === "string" && own(outputs, name) ? String(outputs[name]) : ""
}

// The Display holding the output this one wants, or "".
function conflictFor(resolved, name) {
  var conflicts = resolved && Array.isArray(resolved.conflicts) ? resolved.conflicts : []
  for (var i = 0; i < conflicts.length; i++) if (conflicts[i] && conflicts[i].name === name) return String(conflicts[i].holder)
  return ""
}

function normalizeBarPosition(position) {
  var value = String(position || "")
  return value === "bottom" || value === "left" || value === "right" ? value : "top"
}

// Edge space the Omarchy bar covers. The surface uses ExclusionMode.Ignore and
// spans under the bar, so content must step out of the way itself.
function barInset(position, size, hidden) {
  var inset = { top: 0, right: 0, bottom: 0, left: 0 }
  if (hidden) return inset
  var amount = Number(size)
  if (!isFinite(amount) || amount <= 0) return inset
  inset[normalizeBarPosition(position)] = Math.round(amount)
  return inset
}

// The usable content rectangle of a surface. Surfaces report 0x0 before their
// first configure, so sizes clamp at zero.
function contentRect(width, height, inset) {
  var edges = inset || { top: 0, right: 0, bottom: 0, left: 0 }
  var w = Math.max(0, Number(width) || 0)
  var h = Math.max(0, Number(height) || 0)
  return {
    x: edges.left,
    y: edges.top,
    width: Math.max(0, w - edges.left - edges.right),
    height: Math.max(0, h - edges.top - edges.bottom)
  }
}

// Columns of Cards that fit a width without any column getting narrower than
// minColumnWidth. Portrait fits one; landscape and wide tiles fit more.
function columnsFor(width, minColumnWidth, maxColumns) {
  var w = Number(width)
  var min = Number(minColumnWidth)
  var max = Math.floor(Number(maxColumns))
  if (!isFinite(w) || !isFinite(min) || min <= 0 || !isFinite(max) || max < 1) return 1
  return Math.max(1, Math.min(max, Math.floor(w / min)))
}

// Where each Card goes when Cards may differ in height (an open Recap grows its
// Card). Cards fill rows left to right in key order; a row is as tall as its
// tallest Card, so an open Card pushes every row below it down. `heights` maps
// key -> measured height; a missing or unusable one is baseHeight. Each row is
// followed by `gap`, as a grid cell would be.
// -> { positions: { key: { column, y } }, contentHeight }
function cardPlacement(keys, heights, columns, baseHeight, gap) {
  var list = Array.isArray(keys) ? keys : []
  var sizes = heights !== null && typeof heights === "object" ? heights : {}
  var cols = Math.max(1, Math.floor(Number(columns)) || 1)
  var base = Math.max(0, Number(baseHeight) || 0)
  var spacing = Math.max(0, Number(gap) || 0)
  var positions = {}
  var y = 0
  for (var start = 0; start < list.length; start += cols) {
    var rowHeight = 0
    for (var i = start; i < Math.min(list.length, start + cols); i++) {
      var own = Object.prototype.hasOwnProperty.call(sizes, list[i]) ? Number(sizes[list[i]]) : NaN
      var height = isFinite(own) && own > 0 ? own : base
      Object.defineProperty(positions, list[i], { value: { column: i - start, y: y }, enumerable: true })
      rowHeight = Math.max(rowHeight, height)
    }
    y += rowHeight + spacing
  }
  return { positions: positions, contentHeight: y }
}

// The scroll offset after Cards changed height without changing order: the
// Card at the top edge of the view keeps its place on screen, so a Recap
// opening or refreshing above the view does not shift what is being read.
function keepScroll(before, after, keys, contentY) {
  var y = Number(contentY) || 0
  var list = Array.isArray(keys) ? keys : []
  if (!before || !after || !before.positions || !after.positions) return y
  var anchor = ""
  for (var i = 0; i < list.length; i++) {
    var was = before.positions[list[i]]
    if (!was || !Object.prototype.hasOwnProperty.call(before.positions, list[i])) continue
    if (was.y > y) break
    anchor = list[i]
  }
  if (anchor === "" || !Object.prototype.hasOwnProperty.call(after.positions, anchor)) return y
  return y + after.positions[anchor].y - before.positions[anchor].y
}

// The scroll offset after a list of equal-height rows changed (rows expanded,
// collapsed, added or removed): the row at the top edge of the view keeps its
// place on screen. When that row is gone, the nearest surviving row above it
// does. `pitch` is a row's height plus the gap after it.
function keepRowScroll(beforeKeys, afterKeys, pitch, contentY) {
  var y = Number(contentY) || 0
  var step = Number(pitch)
  var before = Array.isArray(beforeKeys) ? beforeKeys : []
  var after = Array.isArray(afterKeys) ? afterKeys : []
  if (!isFinite(step) || step <= 0 || y <= 0 || before.length === 0) return y
  var top = Math.min(before.length - 1, Math.floor(y / step))
  for (var i = top; i >= 0; i--) {
    var index = after.indexOf(before[i])
    if (index >= 0) return y + (index - i) * step
  }
  return y
}

// A scroll offset kept as it is, unless the content became too short for it.
function clampScroll(contentY, contentHeight, viewHeight) {
  var y = Number(contentY)
  var limit = Math.max(0, (Number(contentHeight) || 0) - (Number(viewHeight) || 0))
  if (!isFinite(y) || y < 0) return 0
  return Math.min(y, limit)
}

// The most of a stacked Layout's height its pinned Modules take together.
var MAX_PIN_SHARE = 0.5

// Whether a content area stacks its Modules (portrait, or square) rather than
// placing them side by side (landscape).
function stacksModules(width, height) {
  return !(Math.floor(Number(width) || 0) > Math.floor(Number(height) || 0))
}

// Where each Module of a Layout goes in the content area. A landscape area
// places Modules side by side, a portrait one stacks them; either way each
// takes a share of the length by weight (a junk weight counts as 1), with
// `gap` between neighbours, and the last one takes the rounding.
//
// `pins`, optional, has one entry per Module: null when it is not pinned,
// else its content height. Pinned Modules go after the others, flush against
// the end: the bottom of a stack, the right edge side by side. Stacked, a
// pinned Module with a content height (a positive number) takes exactly that,
// the pinned Modules together at most MAX_PIN_SHARE of the height (shrunk in
// proportion beyond it), and the others share the rest by weight. Side by
// side, or before its content height is known, a pinned Module keeps its
// weight share. When every Module is pinned they split by weight, in order.
// -> [{ x, y, width, height }], one per weight
function moduleRects(width, height, weights, gap, pins) {
  var list = Array.isArray(weights) ? weights : []
  var pinList = Array.isArray(pins) ? pins : []
  var w = Math.max(0, Math.floor(Number(width) || 0))
  var h = Math.max(0, Math.floor(Number(height) || 0))
  var spacing = Math.max(0, Math.floor(Number(gap) || 0))
  var row = !stacksModules(w, h)
  var length = row ? w : h
  var shares = list.map(function(value) {
    var n = Number(value)
    return typeof value === "number" && isFinite(n) && n > 0 ? n : 1
  })

  var free = []
  var pinned = []
  for (var p = 0; p < shares.length; p++) {
    var entry = pinList[p]
    if (entry === undefined || entry === null || entry === false) free.push(p)
    else pinned.push(p)
  }
  if (free.length === 0) {
    free = pinned
    pinned = []
  }
  var order = free.concat(pinned)

  // Stacked, pinned Modules with a content height are fixed, capped together.
  var fixed = shares.map(function() { return -1 })
  var asked = 0
  if (!row) {
    for (var q = 0; q < pinned.length; q++) {
      var content = pinList[pinned[q]]
      if (typeof content === "number" && isFinite(content) && content > 0) {
        fixed[pinned[q]] = Math.ceil(content)
        asked += fixed[pinned[q]]
      }
    }
  }
  var cap = Math.floor(length * MAX_PIN_SHARE)
  var fixedTotal = 0
  for (var f = 0; f < fixed.length; f++) {
    if (fixed[f] < 0) continue
    if (asked > cap) fixed[f] = Math.floor(fixed[f] * cap / asked)
    fixedTotal += fixed[f]
  }

  var total = 0
  var lastFree = -1
  for (var o = 0; o < order.length; o++) {
    if (fixed[order[o]] >= 0) continue
    total += shares[order[o]]
    lastFree = order[o]
  }
  var available = Math.max(0, length - spacing * Math.max(0, shares.length - 1) - fixedTotal)
  var out = new Array(shares.length)
  var used = 0
  var at = 0
  for (var k = 0; k < order.length; k++) {
    var i = order[k]
    var start = Math.min(length, at)
    var size
    if (fixed[i] >= 0) {
      size = fixed[i]
    } else if (i === lastFree) {
      size = available - used
    } else {
      size = Math.floor(available * shares[i] / total)
      used += size
    }
    size = Math.max(0, Math.min(length - start, size))
    out[i] = row ? { x: start, y: 0, width: size, height: h } : { x: 0, y: start, width: w, height: size }
    at = start + size + spacing
  }
  return out
}

// A hairline in the middle of each gap between neighbouring Modules, in the
// order moduleRects placed them (a pinned Module may come first in Config).
// -> [{ x, y, width, height }], one fewer than the rectangles
function moduleDividers(width, height, rects, gap) {
  var source = rects && rects.length !== undefined ? rects : []
  var w = Math.max(0, Math.floor(Number(width) || 0))
  var h = Math.max(0, Math.floor(Number(height) || 0))
  var half = Math.ceil(Math.max(0, Math.floor(Number(gap) || 0)) / 2)
  var row = !stacksModules(w, h)
  var placed = []
  for (var i = 0; i < source.length; i++) {
    if (source[i] !== null && typeof source[i] === "object") placed.push(source[i])
  }
  placed.sort(function(a, b) { return row ? a.x - b.x : a.y - b.y })
  var out = []
  for (var n = 1; n < placed.length; n++) {
    out.push(row ? { x: placed[n].x - half, y: 0, width: 1, height: h }
      : { x: 0, y: placed[n].y - half, width: w, height: 1 })
  }
  return out
}

if (typeof module !== "undefined") {
  module.exports = {
    screenName: screenName,
    displayScreens: displayScreens,
    DESC_PREFIX: DESC_PREFIX,
    isDescName: isDescName,
    descSelector: descSelector,
    describesMonitor: describesMonitor,
    displayOutputs: displayOutputs,
    outputFor: outputFor,
    conflictFor: conflictFor,
    normalizeBarPosition: normalizeBarPosition,
    barInset: barInset,
    contentRect: contentRect,
    columnsFor: columnsFor,
    cardPlacement: cardPlacement,
    clampScroll: clampScroll,
    keepScroll: keepScroll,
    MAX_PIN_SHARE: MAX_PIN_SHARE,
    stacksModules: stacksModules,
    moduleRects: moduleRects,
    moduleDividers: moduleDividers,
    keepRowScroll: keepRowScroll
  }
}
