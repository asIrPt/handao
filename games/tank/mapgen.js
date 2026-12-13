// 随机地图生成器（坦克式玩法用）
//
// 做法：先随机铺房间，再把房间按顺序连走廊，最后跑一遍连通性检查。
// 不通就重新生成 —— 比"生成完再修"简单得多，而且保证起点到终点一定有路。
//
// 格子含义：
//   0 空地   1 墙   2 可打破的箱子   3 坑   4 开关   5 门
//
// 用法：
//   const { tiles, start, goal } = generateMap(31, 21, { rooms: 7, boxes: 0.06, pits: 0.02 })

export const T = {
  FLOOR: 0, WALL: 1, BOX: 2, PIT: 3, SWITCH: 4, DOOR: 5, CRATE: 6,
  MEDKIT: 7, DASH: 8, CANNON: 9, CRATE_ITEM: 10, BOMB: 11, CROSS_BOMB: 12,
  GRAVITY: 13, AMMO: 14, LASER: 15,
}
export const ITEM_TYPES = [
  T.MEDKIT, T.DASH, T.CANNON, T.CRATE_ITEM, T.BOMB,
  T.CROSS_BOMB, T.GRAVITY, T.AMMO, T.LASER,
]

// 可复现的伪随机：给同一个种子就生成同一张图（调试用得上）
export function makeRng(seed = Date.now()) {
  let s = seed >>> 0
  return function rng() {
    s ^= s << 13; s >>>= 0
    s ^= s >> 17
    s ^= s << 5; s >>>= 0
    return s / 4294967296
  }
}

const randInt = (rng, a, b) => a + Math.floor(rng() * (b - a + 1))

/** 在 w×h 的格子里挑出一堆互不重叠的矩形房间 */
function placeRooms(rng, w, h, count, minSize, maxSize) {
  const rooms = []
  let tries = 0
  while (rooms.length < count && tries < count * 40) {
    tries++
    const rw = randInt(rng, minSize, maxSize)
    const rh = randInt(rng, minSize, maxSize)
    // 留一圈边，别贴墙
    const x = randInt(rng, 1, w - rw - 2)
    const y = randInt(rng, 1, h - rh - 2)
    const box = { x, y, w: rw, h: rh }

    const overlaps = rooms.some((r) =>
      box.x < r.x + r.w + 1 && box.x + box.w + 1 > r.x &&
      box.y < r.y + r.h + 1 && box.y + box.h + 1 > r.y)
    if (overlaps) continue
    rooms.push(box)
  }
  return rooms
}

/** 把两个房间的中心用一条 L 形走廊连起来 */
function carveCorridor(tiles, w, a, b, rng) {
  const ax = Math.floor(a.x + a.w / 2)
  const ay = Math.floor(a.y + a.h / 2)
  const bx = Math.floor(b.x + b.w / 2)
  const by = Math.floor(b.y + b.h / 2)

  const carveH = (x1, x2, y) => {
    for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) tiles[y * w + x] = T.FLOOR
  }
  const carveV = (y1, y2, x) => {
    for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) tiles[y * w + x] = T.FLOOR
  }

  // 一半横着先走，一半竖着先走，地图看着不那么规整
  if (rng() < 0.5) { carveH(ax, bx, ay); carveV(ay, by, bx) }
  else { carveV(ay, by, ax); carveH(ax, bx, by) }
}

/** 从起点能走到的所有格子（坑和门当成不能走） */
function reachable(tiles, w, h, from) {
  const seen = new Uint8Array(w * h)
  const q = [from]
  seen[from] = 1
  const walkable = (i) => tiles[i] === T.FLOOR || tiles[i] === T.SWITCH || tiles[i] >= T.MEDKIT
  while (q.length) {
    const i = q.pop()
    const x = i % w
    const y = (i - x) / w
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
      const ni = ny * w + nx
      if (seen[ni] || !walkable(ni)) continue
      seen[ni] = 1
      q.push(ni)
    }
  }
  return seen
}

// 除墙与坑外，所有格子都必须与起点连通；箱子可打碎、推箱可推、门可开，都按可通行算
function allTilesConnected(tiles, w, h, start) {
  const passable = (i) => tiles[i] !== T.WALL && tiles[i] !== T.PIT
  const seen = new Uint8Array(tiles.length)
  const q = [start]
  seen[start] = 1
  let reached = 1
  let total = 0
  for (let i = 0; i < tiles.length; i++) if (passable(i)) total++
  while (q.length) {
    const i = q.pop()
    const x = i % w
    const y = (i - x) / w
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
      const ni = ny * w + nx
      if (seen[ni] || !passable(ni)) continue
      seen[ni] = 1
      reached++
      q.push(ni)
    }
  }
  return reached === total
}

export function generateMap(w = 31, h = 21, opts = {}) {
  const {
    rooms: roomCount = 7,
    minRoom = 4,
    maxRoom = 8,
    boxes = 0.06,
    pits = 0.02,
    doors = 1,
    crates = 4,
    items = 2,
    seed,
  } = opts

  for (let attempt = 0; attempt < 30; attempt++) {
    const rng = makeRng(seed === undefined ? undefined : seed + attempt)
    const tiles = new Uint8Array(w * h).fill(T.WALL)
    const rs = placeRooms(rng, w, h, roomCount, minRoom, maxRoom)
    if (rs.length < 3) continue

    for (const r of rs) {
      for (let y = r.y; y < r.y + r.h; y++) {
        for (let x = r.x; x < r.x + r.w; x++) tiles[y * w + x] = T.FLOOR
      }
    }
    for (let i = 1; i < rs.length; i++) carveCorridor(tiles, w, rs[i - 1], rs[i], rng)

    const start = Math.floor(rs[0].y + rs[0].h / 2) * w + Math.floor(rs[0].x + rs[0].w / 2)
    const lastRoom = rs[rs.length - 1]
    const goal = Math.floor(lastRoom.y + lastRoom.h / 2) * w + Math.floor(lastRoom.x + lastRoom.w / 2)

    // 机关：箱子、坑，只放在房间里，不放在走廊上，免得把路堵死
    const inRooms = []
    for (const r of rs.slice(1, -1)) {
      for (let y = r.y; y < r.y + r.h; y++) {
        for (let x = r.x; x < r.x + r.w; x++) inRooms.push(y * w + x)
      }
    }
    for (const i of inRooms) {
      if (i === start || i === goal) continue
      if (rng() < boxes) tiles[i] = T.BOX
      else if (rng() < pits) tiles[i] = T.PIT
    }

    // 推箱：优先放在四周都有空地的房间内部，避免生成在角落推不动
    const crateSlots = []
    const pushableSlots = []
    const isFloor = (x, y) =>
      x >= 0 && y >= 0 && x < w && y < h && tiles[y * w + x] === T.FLOOR
    for (const r of rs) {
      for (let y = r.y; y < r.y + r.h; y++) {
        for (let x = r.x; x < r.x + r.w; x++) {
          const i = y * w + x
          if (i === start || i === goal) continue
          if (tiles[i] !== T.FLOOR) continue
          const up = isFloor(x, y - 1)
          const down = isFloor(x, y + 1)
          const left = isFloor(x - 1, y)
          const right = isFloor(x + 1, y)
          if (up && down && left && right) crateSlots.push(i)
          else if ((up && down) || (left && right)) pushableSlots.push(i)
        }
      }
    }
    // 先放开阔位置，再放至少能推动一格的位置，推不动的角落不放
    const cratePool = crateSlots.concat(pushableSlots)
    for (let n = 0; n < crates && cratePool.length; n++) {
      const k = Math.floor(rng() * cratePool.length)
      tiles[cratePool[k]] = T.CRATE
      cratePool.splice(k, 1)
    }

    // 场上道具：随机刷在房间地面，玩家走过去拾取
    const itemSlots = []
    for (const r of rs) {
      for (let y = r.y; y < r.y + r.h; y++) {
        for (let x = r.x; x < r.x + r.w; x++) {
          const i = y * w + x
          if (i === start || i === goal) continue
          if (tiles[i] !== T.FLOOR) continue
          itemSlots.push(i)
        }
      }
    }
    for (let n = 0; n < items && itemSlots.length; n++) {
      const k = Math.floor(rng() * itemSlots.length)
      const slot = itemSlots.splice(k, 1)[0]
      const type = ITEM_TYPES[Math.floor(rng() * ITEM_TYPES.length)]
      tiles[slot] = type
    }

    // 连通性：箱子算能打碎（暂时当墙），只要起点能摸到终点就算成
    const seen = reachable(tiles, w, h, start)
    let ok = seen[goal] === 1

    // 不通就退一步：把所有箱子铲掉再试一次
    if (!ok) {
      for (let i = 0; i < tiles.length; i++) if (tiles[i] === T.BOX) tiles[i] = T.FLOOR
      ok = reachable(tiles, w, h, start)[goal] === 1
    }
    if (!ok) continue       // 还不行就整张重来

    // 最后铺门：门必须放在「通道」里（房间外的走廊格），优先选两侧都是墙的窄口
    if (doors > 0) {
      const path = shortestPath(tiles, w, h, start, goal)
      const inRoom = (x, y) =>
        rs.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
      const wallAt = (x, y) =>
        x < 0 || y < 0 || x >= w || y >= h || tiles[y * w + x] === T.WALL

      // 沿最短路径收集走廊格（不属于任何房间的地面）
      const corridor = []
      for (let k = 0; k < path.length; k++) {
        const i = path[k]
        const x = i % w
        const y = (i / w) | 0
        if (inRoom(x, y) || tiles[i] !== T.FLOOR) continue
        // 窄口：左右都是墙或上下都是墙，放门才有真正的阻挡感
        const choke = (wallAt(x - 1, y) && wallAt(x + 1, y)) ||
          (wallAt(x, y - 1) && wallAt(x, y + 1))
        corridor.push({ i, k, choke })
      }

      if (corridor.length) {
        const pool = corridor.some((c) => c.choke)
          ? corridor.filter((c) => c.choke)
          : corridor
        // 尽量放在路径中后段（约 60% 处）
        const target = Math.floor(path.length * 0.6)
        pool.sort((a, b) => Math.abs(a.k - target) - Math.abs(b.k - target))
        const door = pool[0]
        tiles[door.i] = T.DOOR

        // 开关放在门靠起点一侧的地面上，确保玩家先经过开关
        const swPool = path
          .slice(0, door.k)
          .filter((i) => tiles[i] === T.FLOOR)
        if (swPool.length) {
          tiles[swPool[Math.floor(swPool.length * 0.7)]] = T.SWITCH
        }
      }
    }

    // 收尾：门/开关可能挤占推箱的空间，把已经推不动的推箱移走
    const floorAt = (x, y) =>
      x >= 0 && y >= 0 && x < w && y < h && tiles[y * w + x] === T.FLOOR
    const standAt = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return false
      const t = tiles[y * w + x]
      return t === T.FLOOR || t === T.SWITCH || t >= T.MEDKIT
    }
    for (let i = 0; i < tiles.length; i++) {
      if (tiles[i] !== T.CRATE) continue
      const x = i % w
      const y = (i / w) | 0
      const pushable =
        (standAt(x - 1, y) && floorAt(x + 1, y)) ||
        (standAt(x + 1, y) && floorAt(x - 1, y)) ||
        (standAt(x, y - 1) && floorAt(x, y + 1)) ||
        (standAt(x, y + 1) && floorAt(x, y - 1))
      if (!pushable) tiles[i] = T.FLOOR
    }

    // 出现进不去的孤立区域就重试，避免只保证起点到终点连通
    if (!allTilesConnected(tiles, w, h, start)) continue

    return { w, h, tiles, start, goal, rooms: rs }
  }
  throw new Error(`地图生成失败：${w}x${h} ${JSON.stringify(opts)}`)
}

/** BFS 最短路，返回格子下标数组 */
export function shortestPath(tiles, w, h, from, to) {
  const prev = new Int32Array(w * h).fill(-1)
  const seen = new Uint8Array(w * h)
  const q = [from]
  seen[from] = 1
  const walk = (i) => tiles[i] !== T.WALL && tiles[i] !== T.PIT && tiles[i] !== T.CRATE
  while (q.length) {
    const i = q.shift()
    if (i === to) break
    const x = i % w
    const y = (i - x) / w
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
      const ni = ny * w + nx
      if (seen[ni] || !walk(ni)) continue
      seen[ni] = 1
      prev[ni] = i
      q.push(ni)
    }
  }
  if (!seen[to]) return []
  const path = []
  for (let i = to; i !== -1; i = prev[i]) path.push(i)
  return path.reverse()
}

/** 画成字符，调试用 */
export function render(map) {
  const CH = {
    0: '.', 1: '#', 2: 'B', 3: 'O', 4: 'S', 5: 'D', 6: 'C',
    7: '+', 8: 'd', 9: 'n', 10: 'c', 11: 'b', 12: 'x', 13: 'G', 14: 'a', 15: 'L',
  }
  const rows = []
  for (let y = 0; y < map.h; y++) {
    let row = ''
    for (let x = 0; x < map.w; x++) {
      const i = y * map.w + x
      row += i === map.start ? '@' : i === map.goal ? 'X' : CH[map.tiles[i]]
    }
    rows.push(row)
  }
  return rows.join('\n')
}
