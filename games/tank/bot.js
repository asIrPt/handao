/* 团竞模式 Bot：A* 寻路 + 视野记忆 + 预判射击 + 掩体/换弹决策
 *
 * 首版范围（已与设计确认）：
 *   · 不使用任何道具（没有拾取、没有闪现/炸弹/医疗箱）
 *   · 场景是完全静态障碍：箱子不可打碎、推箱与机关开关都不碰
 *   · 只做「走位 + 瞄准 + 开火 + 找掩体 + 换弹」，坑和墙靠绕开处理
 * 以后要加道具/破坏时，从 world 接口扩字段即可，不需要改这里的输入输出。
 *
 * 这个模块不依赖游戏本体，也不碰 DOM，只通过 world 接口读写战场，
 * 方便团竞模式（以及以后的 PvE）复用，也方便脱离游戏做数值测试。
 *
 * ── world 接口（由团竞模式实现）──
 *   TILE                       每格像素（例如 32）
 *   w, h                       地图格数
 *   now                        当前时间（秒，单调递增）
 *   walkable(tx, ty)           该格能否开进去（墙 / 坑 → false）
 *   canSee(x1, y1, x2, y2)     两点是否通视（挡子弹的墙/箱/关门 → false）
 *   units                      [{ id, team, x, y, angle, turret, hp, maxHp, radius, alive, reloading }]
 *   weaponOf(unit)             { rangePx, charge, chargeTime, chargeRangePx, interval }
 *   onFire(unit, intent)       每帧回调：让外部按 intent 开火（含蓄力节奏）
 *
 * ── bot.intent（每帧由 update 写入，外部照着执行）──
 *   move   1 前进 / -1 后退 / 0 停
 *   face   车体朝向（弧度）
 *   aim    炮筒朝向（弧度）
 *   fire   是否按住开火键（蓄力武器按住=蓄力，松手=发射）
 */

export const BOT_PRESETS = {
  // reaction：发现敌人后的瞄准延迟；aimError：初始瞄准误差（弧度）；lead：提前量系数
  easy: { reaction: 0.6, aimError: 0.2, lead: 0.4, decision: 0.55, strafe: 0.15, aimTurn: 5, coverHp: 0.3 },
  normal: { reaction: 0.38, aimError: 0.11, lead: 0.7, decision: 0.4, strafe: 0.45, aimTurn: 7, coverHp: 0.35 },
  hard: { reaction: 0.22, aimError: 0.055, lead: 0.92, decision: 0.26, strafe: 0.75, aimTurn: 9.5, coverHp: 0.4 },
  ace: { reaction: 0.13, aimError: 0.025, lead: 1, decision: 0.18, strafe: 1, aimTurn: 12, coverHp: 0.45 },
}

const BULLET_SPEED = 620
const REPATH_INTERVAL = 0.55
const PATH_REACH = 10 // 离节点这么近就算到达（像素）

function angDiff(a, b) {
  let d = b - a
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}
function approachAngle(from, to, maxStep) {
  const d = angDiff(from, to)
  if (Math.abs(d) <= maxStep) return to
  return from + Math.sign(d) * maxStep
}
function tileOf(world, x, y) {
  return { tx: Math.floor(x / world.TILE), ty: Math.floor(y / world.TILE) }
}

// 从 a 到 b 的直线是否整条都可走（坑 / 墙 / 箱子都会挡住，用于拉直线时避坑）
function lineWalkable(world, x1, y1, x2, y2) {
  const dist = Math.hypot(x2 - x1, y2 - y1)
  const steps = Math.max(1, Math.ceil(dist / (world.TILE / 3)))
  for (let s = 1; s <= steps; s++) {
    const px = x1 + ((x2 - x1) * s) / steps
    const py = y1 + ((y2 - y1) * s) / steps
    if (!world.walkable(Math.floor(px / world.TILE), Math.floor(py / world.TILE))) return false
  }
  return true
}

// 朝某方向开一小段是否安全
function canMoveTo(u, world, angle, dist) {
  return lineWalkable(world, u.x, u.y, u.x + Math.cos(angle) * dist, u.y + Math.sin(angle) * dist)
}

// 车体转向有惯性，实际行进方向会滞后于目标朝向，
// 所以正前方远近视情况，转弯时再用短距离扇面兜一下横向漂移。
// 注意：扇面别用大角度 + 远距离，否则贴着墙出生（离墙只有半格）会永远判定"不安全"而不动。
function moveSafe(u, world, face, dist = world.TILE * 0.9) {
  // 正前方近、远都要通
  if (!canMoveTo(u, world, face, world.TILE * 0.3)) return false
  if (!canMoveTo(u, world, face, dist)) return false
  // 车头已经基本对准时，按正前方算就够了
  if (Math.abs(angDiff(u.angle ?? face, face)) < 0.08) return true
  // 还在转向：转向会带一点横向漂移，用近处扇面兜住
  for (const off of [0.3, -0.3]) {
    if (!canMoveTo(u, world, face + off, world.TILE * 0.3)) return false
  }
  return true
}

// 朝向差太多时先原地转，别斜着往前冲
function headingGuard(u, face, move, limit = 0.55) {
  if (Math.abs(angDiff(u.angle ?? face, face)) > limit) return { move: 0, face }
  return { move, face }
}

// ---------- A*：8 方向，禁止贴角穿墙 ----------
function aStar(world, sx, sy, gx, gy, maxNodes = 4000) {
  if (sx === gx && sy === gy) return [{ tx: gx, ty: gy }]
  if (!world.walkable(gx, gy)) return null
  const key = (x, y) => y * world.w + x
  const open = [{ tx: sx, ty: sy, g: 0, f: 0 }]
  const gScore = new Map([[key(sx, sy), 0]])
  const came = new Map()
  const closed = new Set()
  const h = (x, y) => Math.hypot(x - gx, y - gy)
  let visited = 0

  while (open.length && visited < maxNodes) {
    let bi = 0
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i
    const cur = open.splice(bi, 1)[0]
    const ck = key(cur.tx, cur.ty)
    if (closed.has(ck)) continue
    closed.add(ck)
    visited++
    if (cur.tx === gx && cur.ty === gy) {
      const path = [{ tx: gx, ty: gy }]
      let k = ck
      while (came.has(k)) {
        const p = came.get(k)
        path.push({ tx: p.tx, ty: p.ty })
        k = key(p.tx, p.ty)
      }
      path.reverse()
      return path
    }
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue
        const nx = cur.tx + dx
        const ny = cur.ty + dy
        if (nx < 0 || ny < 0 || nx >= world.w || ny >= world.h) continue
        if (!world.walkable(nx, ny)) continue
        // 斜向不能贴着墙角挤过去
        if (dx && dy && (!world.walkable(cur.tx + dx, cur.ty) || !world.walkable(cur.tx, cur.ty + dy))) continue
        const nk = key(nx, ny)
        if (closed.has(nk)) continue
        const step = dx && dy ? 1.4142 : 1
        const ng = cur.g + step
        if (ng >= (gScore.get(nk) ?? Infinity)) continue
        gScore.set(nk, ng)
        came.set(nk, { tx: cur.tx, ty: cur.ty })
        open.push({ tx: nx, ty: ny, g: ng, f: ng + h(nx, ny) })
      }
    }
  }
  return null
}

// 路径抽稀：能直连的中间点全部丢掉，走起来不那么“格子感”
function smoothPath(world, path, startX, startY) {
  if (!path || path.length <= 2) return path
  const out = []
  let cx = startX
  let cy = startY
  let i = 0
  while (i < path.length) {
    let j = path.length - 1
    let picked = -1
    for (; j > i; j--) {
      const p = path[j]
      const px = (p.tx + 0.5) * world.TILE
      const py = (p.ty + 0.5) * world.TILE
      if (world.canSee(cx, cy, px, py) && lineWalkable(world, cx, cy, px, py)) {
        picked = j
        break
      }
    }
    if (picked < 0) picked = i
    const p = path[picked]
    out.push(p)
    cx = (p.tx + 0.5) * world.TILE
    cy = (p.ty + 0.5) * world.TILE
    i = picked + 1
  }
  return out
}

export function createBot(opts = {}) {
  const skill = BOT_PRESETS[opts.skill] || BOT_PRESETS.normal
  const bot = {
    id: opts.id ?? 'bot',
    team: opts.team ?? 'B',
    skill,
    intent: { move: 0, face: 0, aim: 0, fire: false },
    state: 'hunt',
    targetId: null,
    lastSeenAt: -99,
    lastKnown: null,
    path: null,
    pathIndex: 0,
    pathAt: -99,
    goalTile: null,
    decisionAt: -99,
    reactionUntil: 0,
    aimAngle: 0,
    aimSettle: 0,
    strafeDir: 1,
    strafeUntil: 0,
    chargeT: 0,
    charging: false,
    stuckAcc: 0,
    lastX: 0,
    lastY: 0,
    repathJitter: 0,
  }

  bot.unitOf = (world) => world.units.find((v) => v.id === bot.id) || null

  // 选目标：通视优先，其次看距离与残血
  function pickTarget(u, world) {
    let best = null
    let bestScore = Infinity
    for (const e of world.units) {
      if (!e.alive || e.team === u.team) continue
      const d = Math.hypot(e.x - u.x, e.y - u.y)
      if (d > world.TILE * 14) continue
      const visible = world.canSee(u.x, u.y, e.x, e.y)
      if (!visible && bot.lastKnown === null) continue
      // 看不见的敌人只有“刚刚见过”的才算线索
      if (!visible && bot.targetId !== e.id) continue
      const score = d * (0.55 + 0.45 * (e.hp / Math.max(1, e.maxHp))) - (visible ? 0 : world.TILE * 3)
      if (score < bestScore) {
        bestScore = score
        best = e
      }
    }
    return best
  }

  // 找一块“从威胁点看不到”的落脚格，用于换弹/残血后撤
  function findCover(u, world, threat) {
    const { tx, ty } = tileOf(world, u.x, u.y)
    let best = null
    let bestDist = Infinity
    for (let r = 1; r <= 4; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue
          const nx = tx + dx
          const ny = ty + dy
          if (nx < 0 || ny < 0 || nx >= world.w || ny >= world.h) continue
          if (!world.walkable(nx, ny)) continue
          const px = (nx + 0.5) * world.TILE
          const py = (ny + 0.5) * world.TILE
          if (threat && world.canSee(threat.x, threat.y, px, py)) continue
          const d = Math.hypot(px - u.x, py - u.y)
          if (d < bestDist) {
            bestDist = d
            best = { tx: nx, ty: ny }
          }
        }
      }
    }
    return best
  }

  function setGoal(u, world, tile) {
    if (!tile) {
      bot.path = null
      return
    }
    const same = bot.goalTile && bot.goalTile.tx === tile.tx && bot.goalTile.ty === tile.ty
    // 同目标但路径放太久也会过期（车子已经走偏，旧路径的首个节点可能已经绕到身后）
    const fresh = bot.path && bot.path.length && world.now - bot.pathAt < 1.5
    if (same && fresh) return
    const from = tileOf(world, u.x, u.y)
    const raw = aStar(world, from.tx, from.ty, tile.tx, tile.ty)
    if (!raw) {
      bot.path = null
      return
    }
    bot.path = smoothPath(world, raw, u.x, u.y)
    bot.pathIndex = 0
    bot.goalTile = tile
    bot.pathAt = world.now
  }

  // 路径已经走完（或者压根没有路）
  function arrived() {
    return !bot.path || bot.pathIndex >= bot.path.length
  }

  // 搜索点：在全图范围随机抓一个够远的可走格（锚点附近加权），
  // 用来在没有目标时主动扫图。不能只围着锚点取点，
  // 否则锚点（地图中心 / 上次位置）以外的角落永远不会被搜到。
  function pickRoamTile(u, world, anchor) {
    const here = tileOf(world, u.x, u.y)
    // 从没见过敌人时按象限扫：优先去离自己最远的那个象限，避免在同一片来回打转
    let x0 = 1
    let x1 = world.w - 2
    let y0 = 1
    let y1 = world.h - 2
    if (!bot.lastKnown) {
      const mx = Math.floor(world.w / 2)
      const my = Math.floor(world.h / 2)
      const farX = here.tx < mx
      const farY = here.ty < my
      if (farX) x0 = mx
      else x1 = mx - 1
      if (farY) y0 = my
      else y1 = my - 1
      x0 = Math.max(1, x0)
      y0 = Math.max(1, y0)
      x1 = Math.min(world.w - 2, x1)
      y1 = Math.min(world.h - 2, y1)
    }
    let best = null
    let bestScore = -Infinity
    for (let i = 0; i < 24; i++) {
      const tx = x0 + Math.floor(Math.random() * Math.max(1, x1 - x0 + 1))
      const ty = y0 + Math.floor(Math.random() * Math.max(1, y1 - y0 + 1))
      if (!world.walkable(tx, ty)) continue
      const d = Math.hypot(tx - here.tx, ty - here.ty)
      if (d < 3) continue // 太近了，等于没搜
      // 别又跑回上一个搜索点
      if (bot.goalTile && Math.hypot(tx - bot.goalTile.tx, ty - bot.goalTile.ty) < 3) continue
      const nearAnchor = Math.hypot(tx - anchor.tx, ty - anchor.ty) <= 6 ? 3 : 0
      const score = d + nearAnchor + Math.random() * 3
      if (score > bestScore) {
        bestScore = score
        best = { tx, ty }
      }
    }
    return best
  }

  function followPath(u, world) {
    if (!bot.path || bot.pathIndex >= bot.path.length) return { move: 0, face: u.turret }
    const node = bot.path[bot.pathIndex]
    const px = (node.tx + 0.5) * world.TILE
    const py = (node.ty + 0.5) * world.TILE
    const d = Math.hypot(px - u.x, py - u.y)
    if (d < PATH_REACH) {
      bot.pathIndex++
      if (bot.pathIndex >= bot.path.length) return { move: 0, face: u.turret }
      return followPath(u, world)
    }
    const face = Math.atan2(py - u.y, px - u.x)
    // 车体还没转到位时先原地转，避免“斜着”蹭进旁边的坑
    if (!moveSafe(u, world, face, Math.min(world.TILE * 0.9, Math.max(world.TILE * 0.35, d)))) {
      return { move: 0, face }
    }
    return headingGuard(u, face, 1)
  }

  // 交战时的横向拉扯：左右横移，避免站着挨打
  function strafeMove(u, world, target) {
    const now = world.now
    if (now >= bot.strafeUntil) {
      bot.strafeUntil = now + 0.7 + Math.random() * 0.8
      bot.strafeDir = Math.random() < 0.5 ? -1 : 1
    }
    const base = Math.atan2(target.y - u.y, target.x - u.x)
    const side = base + (Math.PI / 2) * bot.strafeDir
    if (!moveSafe(u, world, side)) {
      bot.strafeDir *= -1
      return { move: 0, face: u.turret }
    }
    return headingGuard(u, side, 1)
  }

  bot.update = (dt, world) => {
    const u = bot.unitOf(world)
    const intent = bot.intent
    if (!u || !u.alive) {
      intent.move = 0
      intent.fire = false
      return intent
    }
    if (!bot.aimAngle) bot.aimAngle = u.turret || 0
    const now = world.now
    const w = world.weaponOf(u)
    const rangePx = w.rangePx

    const target = pickTarget(u, world)
    if (target) {
      bot.targetId = target.id
      if (world.canSee(u.x, u.y, target.x, target.y)) {
        bot.lastSeenAt = now
        bot.lastKnown = { x: target.x, y: target.y }
        bot.aimSettle = Math.min(1, bot.aimSettle + dt / Math.max(0.08, skill.reaction))
      } else {
        bot.aimSettle = Math.max(0, bot.aimSettle - dt * 0.8)
      }
    } else {
      bot.aimSettle = Math.max(0, bot.aimSettle - dt * 0.8)
    }

    // ---- 决策（低频）----
    if (now - bot.decisionAt >= skill.decision) {
      bot.decisionAt = now
      const hpRatio = u.hp / Math.max(1, u.maxHp)
      const lowHp = hpRatio <= skill.coverHp
      // 只有真在换弹才躲起来。残血不退场：团竞没有回血，一退就再也不会回来打
      // （残血的影响改成"拉开距离"，见下面的 kite 距离）
      if (u.reloading) {
        bot.state = 'reload'
        const cover = findCover(u, world, bot.lastKnown)
        if (cover) setGoal(u, world, cover)
      } else if (target) {
        const d = Math.hypot(target.x - u.x, target.y - u.y)
        const visible = world.canSee(u.x, u.y, target.x, target.y)
        if (!visible) {
          bot.state = 'hunt'
          const t = tileOf(world, bot.lastKnown?.x ?? target.x, bot.lastKnown?.y ?? target.y)
          // 已经摸到上次看到他的位置还是没人，就换下一个搜索点，别站着等
          if (arrived()) {
            const spot = pickRoamTile(u, world, t)
            if (spot) setGoal(u, world, spot)
          } else {
            setGoal(u, world, t)
          }
        } else if (d > rangePx * 0.85) {
          bot.state = 'approach'
          setGoal(u, world, tileOf(world, target.x, target.y))
        } else if (d < rangePx * (lowHp ? 0.6 : 0.3)) {
          bot.state = 'kite'
          bot.path = null
          bot.goalTile = null
        } else {
          bot.state = 'engage'
          bot.path = null
          bot.goalTile = null
        }
      } else {
        // 没目标：往最后已知位置 / 全图择优搜索。已经有一条路在走就别改目标，
        // 否则每帧都把目标拉回地图中心，会永远在中场打转
        bot.state = 'hunt'
        const anchor = bot.lastKnown
          ? tileOf(world, bot.lastKnown.x, bot.lastKnown.y)
          : { tx: Math.floor(world.w / 2), ty: Math.floor(world.h / 2) }
        if (arrived()) {
          const spot = pickRoamTile(u, world, anchor)
          if (spot) setGoal(u, world, spot)
        }
      }
      if (bot.state === 'hunt' && now - bot.pathAt > REPATH_INTERVAL && target) {
        setGoal(u, world, tileOf(world, target.x, target.y))
      }
    }

    // ---- 移动 ----
    let mv = { move: 0, face: u.turret }
    if (bot.state === 'hunt' || bot.state === 'approach' || bot.state === 'reload') {
      mv = followPath(u, world)
      if (bot.state === 'reload' && !bot.path) mv = { move: 0, face: u.turret }
    } else if ((bot.state === 'engage' || bot.state === 'kite') && target) {
      if (bot.state === 'kite') {
        const away = Math.atan2(u.y - target.y, u.x - target.x)
        mv = moveSafe(u, world, away) ? headingGuard(u, away, 1) : { move: 0, face: u.turret }
      } else {
        mv = Math.random() < skill.strafe ? strafeMove(u, world, target) : { move: 0, face: u.turret }
      }
    }

    // 卡住自愈：该走却没动（move 被判定不安全而清零，或者想走却被挡住）就换目标点并随机侧移
    if (now - bot.strafeUntil > 1e9) bot.strafeUntil = now
    const moved = Math.hypot(u.x - bot.lastX, u.y - bot.lastY)
    bot.lastX = u.x
    bot.lastY = u.y
    const wantsMove = !!bot.path && (bot.state === 'hunt' || bot.state === 'approach' || bot.state === 'reload')
    const idle = (wantsMove && !mv.move) || (mv.move && moved < 0.05)
    bot.stuckAcc = idle ? bot.stuckAcc + dt : 0
    if (bot.stuckAcc > 0.9) {
      bot.stuckAcc = 0
      bot.path = null
      bot.goalTile = null
      bot.pathAt = -99
      // 让下一帧重新决策，否则会一直沿用那条走不通的旧路线
      bot.decisionAt = -99
      bot.repathJitter = (Math.random() - 0.5) * Math.PI
      // 侧移方向也要先确认不会开到坑里
      let face = u.angle + bot.repathJitter
      if (!moveSafe(u, world, face)) face = u.angle - Math.PI / 2
      if (!moveSafe(u, world, face)) face = u.angle + Math.PI
      mv = moveSafe(u, world, face) ? headingGuard(u, face, 1) : { move: 0, face: u.turret }
    }

    // ---- 瞄准与开火 ----
    let aimTarget = null
    if (target) {
      const dist = Math.hypot(target.x - u.x, target.y - u.y)
      // 预判：按子弹飞行时间 × lead 提前量打
      const tHit = (dist / BULLET_SPEED) * skill.lead
      aimTarget = supportFirePoint(u, target, tHit, w)
    } else if (bot.lastKnown) {
      aimTarget = { x: bot.lastKnown.x, y: bot.lastKnown.y }
    }

    let desiredAim = u.turret
    if (aimTarget) {
      const dx = aimTarget.x - u.x
      const dy = aimTarget.y - u.y
      // 误差随“刚发现敌人”逐渐收敛，但低档位永远留一点手抖，避免锁头感
      const err = skill.aimError * (0.3 + 0.7 * (1 - bot.aimSettle))
      const wobble = Math.sin(now * 3.1 + bot.id.length) * err
      desiredAim = Math.atan2(dy, dx) + wobble
    }
    bot.aimAngle = approachAngle(bot.aimAngle, desiredAim, skill.aimTurn * dt)
    intent.aim = bot.aimAngle
    intent.face = mv.face
    intent.move = mv.move

    // 开火：通视 + 已进入射程 + 炮口基本对准；蓄力武器自己掌握蓄/放节奏
    let fire = false
    if (target) {
      const dist = Math.hypot(target.x - u.x, target.y - u.y)
      const maxRange = w.charge ? (w.chargeRangePx || rangePx) : rangePx
      const aligned = Math.abs(angDiff(intent.aim, Math.atan2(aimTarget.y - u.y, aimTarget.x - u.x))) < 0.09 + 0.02 * (dist / world.TILE)
      const visible = world.canSee(u.x, u.y, target.x, target.y)
      if (w.charge) {
        // 已经蓄力就别因为炮口轻微飘开而松手，蓄满才放
        if (bot.charging) {
          if (!visible) {
            bot.charging = false
            bot.chargeT = 0
          } else {
            bot.chargeT += dt
            if (bot.chargeT >= (w.chargeTime || 0.7)) {
              fire = false // 松手发射
              bot.charging = false
              bot.chargeT = 0
            } else {
              fire = true
            }
          }
        } else if (visible && dist <= maxRange && aligned && now >= bot.reactionUntil) {
          bot.charging = true
          bot.chargeT = 0
          fire = true
        }
      } else if (visible && dist <= maxRange && aligned && now >= bot.reactionUntil) {
        fire = true
      }
    } else {
      bot.charging = false
      bot.chargeT = 0
    }
    intent.fire = fire
    if (world.onFire) world.onFire(u, intent)
    return intent
  }

  return bot
}

// 预判落点：目标速度未知时用两帧位移估算，外部可给 target.vx/vy
function supportFirePoint(u, target, tHit, w) {
  const vx = Number.isFinite(target.vx) ? target.vx : 0
  const vy = Number.isFinite(target.vy) ? target.vy : 0
  const px = target.x + vx * tHit
  const py = target.y + vy * tHit
  const maxRange = w.charge ? w.chargeRangePx || w.rangePx : w.rangePx
  const d = Math.hypot(px - u.x, py - u.y)
  if (d <= maxRange) return { x: px, y: py }
  const k = maxRange / d
  return { x: u.x + (px - u.x) * k, y: u.y + (py - u.y) * k }
}
