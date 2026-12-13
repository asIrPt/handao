import { generateMap, render, shortestPath, T } from './mapgen.js'

const W = 31
const H = 21

// 除墙与坑外，所有格子都必须与起点连通（箱子可打碎、推箱可推、门可开）
function checkConnectivity(map) {
  const { tiles, start, goal } = map
  const passable = (i) => tiles[i] !== T.WALL && tiles[i] !== T.PIT
  const seen = new Uint8Array(tiles.length)
  const q = [start]
  seen[start] = 1
  let reached = 1
  while (q.length) {
    const i = q.pop()
    const x = i % W
    const y = (i / W) | 0
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue
      const ni = ny * W + nx
      if (seen[ni] || !passable(ni)) continue
      seen[ni] = 1
      reached++
      q.push(ni)
    }
  }
  let total = 0
  for (let i = 0; i < tiles.length; i++) if (passable(i)) total++
  return { goalReached: !!seen[goal], isolated: total - reached }
}

const cases = [
  { name: '默认参数', opts: {} },
  { name: 'rooms 8 / boxes .07 / pits .03', opts: { rooms: 8, boxes: 0.07, pits: 0.03 } },
]

let failed = false
for (const c of cases) {
  let threw = 0
  let noPath = 0
  let disconnected = 0
  for (let i = 0; i < 200; i++) {
    let m
    try {
      m = generateMap(W, H, { ...c.opts, seed: i })
    } catch {
      threw++
      continue
    }
    if (!shortestPath(m.tiles, m.w, m.h, m.start, m.goal).length) noPath++
    if (checkConnectivity(m).isolated > 0) disconnected++
  }
  console.log(`[${c.name}] 200 张：生成异常 ${threw}，起点到终点不通 ${noPath}，存在孤立区域 ${disconnected}`)
  if (threw || noPath || disconnected) failed = true
}

console.log(failed ? 'RESULT FAIL' : 'RESULT PASS')

console.log('\nrooms 8 / boxes .07 / pits .03, seed 7 示例：')
console.log(render(generateMap(W, H, { rooms: 8, boxes: 0.07, pits: 0.03, seed: 7 })))

process.exit(failed ? 1 : 0)
