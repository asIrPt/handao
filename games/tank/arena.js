/* 团竞模式地图：文本格式 + 解析 + 基础战场适配
 *
 * 首版团竞按「完全静态障碍」实现：箱子打不碎、推箱与机关开关都不参与，
 * 门要么不开（当墙），要么在地图里直接不给 d。
 *
 * 地图用纯文本画，一行一行写，字符含义见 LEGEND：
 *   #  墙        挡人、挡子弹
 *   .  空地      可走、可通视
 *   o  箱子      挡人、挡子弹（团竞里可设为不可破坏）
 *   +  掩体      可走、但挡子弹与视线（半高掩体，方便拉枪线）
 *   p  坑        掉下去即死（Bot 会绕开）
 *   d  门        默认敞开，可被关卡逻辑关闭
 *   A  A 队出生点（同时是空地）
 *   B  B 队出生点（同时是空地）
 *
 * 出生点建议每队放 ≥ 队伍人数的个数（5v5 就放 5 个 A 和 5 个 B），
 * 团竞会优先挑没被队友占用的出生点；不够时才会叠在同一个点上。
 *
 * 用法：
 *   import { parseArena, createArenaWorld } from './arena.js'
 *   const arena = parseArena(MAP_TEXT)
 *   const world = createArenaWorld(arena)   // 直接喂给 bot.js
 */

export const TILE_SIZE = 32

export const TILE_KIND = {
  FLOOR: 0,
  WALL: 1,
  BOX: 2,
  COVER: 3,
  PIT: 4,
  DOOR: 5,
}

const CHAR_TO_KIND = {
  '#': TILE_KIND.WALL,
  '.': TILE_KIND.FLOOR,
  o: TILE_KIND.BOX,
  '+': TILE_KIND.COVER,
  p: TILE_KIND.PIT,
  d: TILE_KIND.DOOR,
  A: TILE_KIND.FLOOR,
  B: TILE_KIND.FLOOR,
}

// 挡人（不能开进去）
const SOLID_FOR_UNIT = new Set([TILE_KIND.WALL, TILE_KIND.BOX])
// 挡子弹与视线
const OPAQUE = new Set([TILE_KIND.WALL, TILE_KIND.BOX, TILE_KIND.COVER])

export function parseArena(text) {
  const rows = String(text)
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
  if (!rows.length) throw new Error('地图为空')
  const w = Math.max(...rows.map((r) => r.length))
  const h = rows.length
  const tiles = new Array(w * h).fill(TILE_KIND.WALL)
  const spawnA = []
  const spawnB = []
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ch = rows[y][x] || '#'
      const kind = CHAR_TO_KIND[ch]
      if (kind === undefined) throw new Error(`未知地图字符「${ch}」(${x},${y})`)
      tiles[y * w + x] = kind
      if (ch === 'A') spawnA.push({ tx: x, ty: y })
      if (ch === 'B') spawnB.push({ tx: x, ty: y })
    }
  }
  if (!spawnA.length || !spawnB.length) throw new Error('地图至少要有一个 A 出生点和一个 B 出生点')
  return { w, h, tiles, spawnA, spawnB }
}

// 把地图包装成 bot.js 需要的 world；units / weaponOf / onFire 由团竞模式自己填
export function createArenaWorld(arena, opts = {}) {
  const tile = opts.TILE || TILE_SIZE
  const { w, h, tiles } = arena
  const kindAt = (tx, ty) => {
    if (tx < 0 || ty < 0 || tx >= w || ty >= h) return TILE_KIND.WALL
    return tiles[ty * w + tx]
  }
  const world = {
    TILE: tile,
    w,
    h,
    now: 0,
    units: [],
    closedDoors: new Set(),
    kindAt,
    walkable(tx, ty) {
      const k = kindAt(tx, ty)
      if (SOLID_FOR_UNIT.has(k)) return false
      if (k === TILE_KIND.PIT) return false
      if (k === TILE_KIND.DOOR) return !world.closedDoors.has(ty * w + tx)
      return true
    },
    inPit(x, y) {
      return kindAt(Math.floor(x / tile), Math.floor(y / tile)) === TILE_KIND.PIT
    },
    opaqueTile(tx, ty) {
      const k = kindAt(tx, ty)
      if (k === TILE_KIND.DOOR) return world.closedDoors.has(ty * w + tx)
      return OPAQUE.has(k)
    },
    // 视线采样：每 1/3 格打一枪探测器，够快也够准
    canSee(x1, y1, x2, y2) {
      const dist = Math.hypot(x2 - x1, y2 - y1)
      const steps = Math.max(1, Math.ceil(dist / (tile / 3)))
      for (let s = 1; s < steps; s++) {
        const px = x1 + ((x2 - x1) * s) / steps
        const py = y1 + ((y2 - y1) * s) / steps
        if (world.opaqueTile(Math.floor(px / tile), Math.floor(py / tile))) return false
      }
      return true
    },
    weaponOf() {
      return { rangePx: tile * 7, charge: false, chargeTime: 0.7, chargeRangePx: tile * 7 }
    },
  }
  return world
}

// 一块 21×13 的对称小场子，带掩体与坑，用来做 bot 自测和手感预览
export const SAMPLE_ARENA = `
#####################
#A.....#.......#....#
#..+....#..+..#..+..#
#.......#.....#.....#
#..o....d.....o.....#
#....p.......p......#
#...................#
#....p.......p......#
#..o....d.....o.....#
#.......#.....#.....#
#..+....#..+..#..+..#
#B.....#.......#....#
#####################
`

// 田字场（团竞测试用）：20×20
//   · 外圈环路 + 中间十字，所有道路都是 2 格宽
//   · 四个角是 6×6 实心方块（纯墙，挡人挡子弹）
//   · 出生点竖排在两侧路上：每队 6 个，中间横路以上 3 个（第 3/5/7 行）、
//     以下 3 个（第 12/14/16 行），A 队在左路、B 队在右路，互成 180° 旋转
export const FIELD_ARENA = `
####################
#..................#
#..................#
#A.######..######.B#
#..######..######..#
#A.######..######.B#
#..######..######..#
#A.######..######.B#
#..######..######..#
#..................#
#..................#
#..######..######..#
#A.######..######.B#
#..######..######..#
#A.######..######.B#
#..######..######..#
#A.######..######.B#
#..................#
#..................#
####################
`
