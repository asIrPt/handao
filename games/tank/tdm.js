/* 团竞模式（Team Deathmatch）对战层
 *
 * 设计边界（已与设计确认）：
 *   · 道具全员禁用（不刷、不捡、不用），只比枪法与走位
 *   · 场景完全静态：箱子打不碎、推箱与机关开关不参与；坑按“不可通行”处理
 *   · 结构按 5v5 写：teamSize 可配，目前先用 1v1 测试
 *
 * 用法：
 *   import { parseArena } from './arena.js'
 *   import { createTdm } from './tdm.js'
 *   const tdm = createTdm({ arena: parseArena(mapText), teamSize: 1 })
 *   tdm.setPlayerIntent({ move: 1, face: 0, aim: 0, fire: true })  // 每帧
 *   tdm.update(dt)
 *   const s = tdm.getState()
 *
 * 复活的对手 / 队友全部由 bot.js 驱动，玩家单位只听 setPlayerIntent。
 */

import { createBot } from './bot.js'
import { createArenaWorld } from './arena.js'

const TILE = 32
const CHARGE_TIME = 0.7
export const TDM_CHARGE_TIME = CHARGE_TIME
const CHARGE_MOVE_MUL = 0.55 // 蓄力时移速打折（与主游戏一致）
const BASE_SPEED = 140
// 转向 / 加减速全部对齐主游戏（game.js 的 BODY_TURN_RATE=12、MOVE_ACCEL_RATE=8、MOVE_DECEL_RATE=12）
// 转向用的是“按比例逼近”而不是恒定角速度，小修正立刻到位、大转向也不会拖沓
const BODY_TURN = 12
const TURRET_TURN = 18
const MOVE_ACCEL = 8
const MOVE_DECEL = 12
const BULLET_SPEED = 620
const UNIT_RADIUS = 12

// 与主游戏 WEAPONS 保持一致的数值（团竞暂时单独一份，方便独立调平衡）
export const TDM_WEAPONS = [
  { id: '30mm', name: '30mm 炮', damage: 10, mag: 13, interval: 0.12, range: 6, reload: 1.2, move: 1.05 },
  { id: '40mm', name: '40mm 炮', damage: 12, mag: 12, interval: 0.16, range: 6.5, reload: 1.4, move: 1 },
  { id: '50mm', name: '50mm 炮', damage: 15, mag: 12, interval: 0.2, range: 7, reload: 1.5, move: 0.97 },
  { id: '90mm', name: '90mm 炮', damage: 20, mag: 8, interval: 0.24, range: 7.5, reload: 1.7, move: 0.94 },
  {
    id: '120he',
    name: '120mm 高爆炮',
    damage: 30,
    mag: 5,
    interval: 0.5,
    range: 9,
    reload: 2,
    move: 0.9,
    charge: true,
    chargeRange: 12,
    splash: 0.8,
  },
  {
    id: '120ap',
    name: '120mm 穿甲弹',
    damage: 45,
    mag: 5,
    interval: 0.5,
    range: 9,
    reload: 2.2,
    move: 0.88,
    charge: true,
    chargeRange: 12,
  },
]

export const TDM_DEFAULTS = {
  teamSize: 1, // 5v5 时改成 5
  scoreLimit: 20, // 先到多少杀结束
  timeLimit: 300, // 秒
  respawnDelay: 3,
  spawnInvuln: 1.5,
  // 每个 bot 开局掷一次难度（整局固定，复活也不变）；填具体档位则全员固定
  botSkill: 'random',
  playerWeapon: 0,
  botWeapon: 3,
  playerTeam: 'A',
  hpMax: 100,
  // bot 武器：每次出生 / 每次复活都随机换一把；设为 false 则固定用 botWeapon
  randomBotWeapons: true,
  // bot 跑得比玩家稍慢一点：不然它一直风筝，玩家永远追不上
  botSpeedScale: 0.96,
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
// bot 难度抽签池：easy 2 / normal 3 / hard 3 / ace 2，ace 不至于满地跑
export const BOT_SKILL_POOL = [
  'easy', 'easy',
  'normal', 'normal', 'normal',
  'hard', 'hard', 'hard',
  'ace', 'ace',
]
// 敌方顶替玩家位置的那个 bot 用这档抽签（至少 hard），避免玩家挂机还打平
export const BOT_SKILL_STRONG = ['hard', 'hard', 'ace']
function angDiff(a, b) {
  let d = b - a
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

export function createTdm(opts = {}) {
  const arena = opts.arena
  if (!arena) throw new Error('createTdm 需要 arena（用 parseArena 解析地图）')
  const config = { ...TDM_DEFAULTS, ...opts }
  const weapons = opts.weapons || TDM_WEAPONS
  const world = createArenaWorld(arena, { TILE })

  const match = {
    config,
    world,
    weapons,
    time: 0,
    over: false,
    winner: null,
    score: { A: 0, B: 0 },
    units: [],
    bullets: [],
    events: [],
    playerIntent: null,
    player: null,
  }

  world.weaponOf = (u) => {
    const w = weapons[u.weaponIndex] || weapons[0]
    return {
      rangePx: w.range * TILE,
      charge: !!w.charge,
      chargeTime: CHARGE_TIME,
      chargeRangePx: (w.chargeRange || w.range) * TILE,
      interval: w.interval,
    }
  }

  // 复活点候选池：刷点外扩 1 格的可走格，等于「沿着刷点所在的那条路铺开」。
  // 地图自带的 6 个刷点是固定位置，复活要能上下散开，才不会叠在一小块里。
  function buildSpawnPool(team) {
    const own = (team === 'A' ? arena.spawnA : arena.spawnB) || []
    const foe = (team === 'A' ? arena.spawnB : arena.spawnA) || []
    const centerOf = (list) => {
      const sx = list.reduce((s, p) => s + (p.tx + 0.5) * TILE, 0) / Math.max(1, list.length)
      const sy = list.reduce((s, p) => s + (p.ty + 0.5) * TILE, 0) / Math.max(1, list.length)
      return { x: sx, y: sy }
    }
    const ownC = centerOf(own)
    const foeC = centerOf(foe)
    let minTx = Infinity
    let maxTx = -Infinity
    let minTy = Infinity
    let maxTy = -Infinity
    for (const p of own) {
      minTx = Math.min(minTx, p.tx - 1)
      maxTx = Math.max(maxTx, p.tx + 1)
      minTy = Math.min(minTy, p.ty - 1)
      maxTy = Math.max(maxTy, p.ty + 1)
    }
    const pool = []
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (!world.walkable(tx, ty)) continue
        const x = (tx + 0.5) * TILE
        const y = (ty + 0.5) * TILE
        const dOwn = Math.hypot(x - ownC.x, y - ownC.y)
        // 只取自家半场
        if (dOwn >= Math.hypot(x - foeC.x, y - foeC.y)) continue
        pool.push({ x, y, dOwn })
      }
    }
    if (pool.length >= 4) return pool
    // 地图太窄时退回地图上原本的出生点
    return own.map((p) => ({ x: (p.tx + 0.5) * TILE, y: (p.ty + 0.5) * TILE, dOwn: 0 }))
  }
  const spawnPools = { A: buildSpawnPool('A'), B: buildSpawnPool('B') }

  // 复活点：离敌人越远越好、离活着的队友越远越好（避免叠在一起），
  // 不在敌人视线范围内，再加一点随机抖动，别每把都复刻同一个点
  function pickSpawn(team, exclude) {
    const pool = spawnPools[team] || []
    let best = pool[0] || { x: TILE * 1.5, y: TILE * 1.5, dOwn: 0 }
    let bestScore = -Infinity
    for (const sp of pool) {
      let nearestEnemy = Infinity
      let nearestAlly = Infinity
      let seenBy = 0
      for (const u of match.units) {
        if (!u.alive || u === exclude) continue
        const d = Math.hypot(u.x - sp.x, u.y - sp.y)
        if (u.team === team) {
          nearestAlly = Math.min(nearestAlly, d)
          continue
        }
        nearestEnemy = Math.min(nearestEnemy, d)
        if (d < TILE * 8 && world.canSee(sp.x, sp.y, u.x, u.y)) seenBy++
      }
      const enemyTerm = Number.isFinite(nearestEnemy) ? Math.min(nearestEnemy, TILE * 10) : TILE * 10
      const allyTerm = Number.isFinite(nearestAlly) ? Math.min(nearestAlly, TILE * 8) * 1.2 : TILE * 8
      const score =
        enemyTerm + allyTerm - seenBy * TILE * 5 - sp.dOwn * 0.25 + Math.random() * TILE * 1.2
      if (score > bestScore) {
        bestScore = score
        best = sp
      }
    }
    return { x: best.x, y: best.y }
  }

  // bot 的难度：默认每个 bot 开局掷一次（整局固定，复活也不变）；
  // 配置里写了具体档位（如 'hard'）就全员一致
  function rollBotSkill(pool = BOT_SKILL_POOL) {
    const fixed = config.botSkill
    if (fixed && fixed !== 'random') return fixed
    return pool[Math.floor(Math.random() * pool.length)]
  }

  // bot 用哪把枪：默认每次随机（出生 / 每次复活都重掷），也可以固定成 botWeapon
  function botWeaponIndex() {
    if (config.randomBotWeapons === false) return clamp(config.botWeapon | 0, 0, weapons.length - 1)
    return Math.floor(Math.random() * weapons.length)
  }

  function makeUnit(id, team, isPlayer, weaponIndex, botSkillName) {
    const idx = clamp(weaponIndex | 0, 0, weapons.length - 1)
    const w = weapons[idx]
    const sp = pickSpawn(team)
    return {
      id,
      team,
      isPlayer: !!isPlayer,
      name: isPlayer ? '你' : `Bot ${id}`,
      x: sp.x,
      y: sp.y,
      angle: team === 'A' ? 0 : Math.PI,
      turret: team === 'A' ? 0 : Math.PI,
      speed: 0,
      hp: config.hpMax,
      maxHp: config.hpMax,
      radius: UNIT_RADIUS,
      alive: true,
      respawnAt: 0,
      // 开局也给一段无敌时间：双方对称，顺便留给玩家换枪的窗口
      invulnUntil: config.spawnInvuln,
      weaponIndex: idx,
      ammo: w.mag,
      reloading: false,
      reloadUntil: 0,
      fireCd: 0,
      chargeT: 0,
      charging: false,
      wasFire: false,
      kills: 0,
      deaths: 0,
      damage: 0,
      shots: 0,
      hits: 0,
      vx: 0,
      vy: 0,
      bot: isPlayer ? null : createBot({ id, team, skill: botSkillName || rollBotSkill() }),
    }
  }

  // 建队：先放玩家（A 队 1 号位），其余用 bot 填满；bot 的武器每局随机
  const size = Math.max(1, config.teamSize | 0)
  // bot 难度：两队的同号位共用一个随机档位（保证随机但不会一边倒），
  // 敌方 1 号位（玩家顶掉的那个位置）再单独掷一次 —— 人少的那边就得靠玩家补
  const pairSkill = []
  for (let i = 0; i < size; i++) pairSkill.push(rollBotSkill())
  for (let i = 0; i < size; i++) {
    const isPlayer = i === 0
    const skill = isPlayer ? null : pairSkill[i]
    match.units.push(
      makeUnit(`A${i + 1}`, 'A', isPlayer, isPlayer ? config.playerWeapon : botWeaponIndex(), skill)
    )
  }
  for (let i = 0; i < size; i++) {
    // 敌方 1 号位顶替玩家那个位置，用强一点的抽签池：玩家挂机时他那队自然吃亏
    const skill = i === 0 ? rollBotSkill(BOT_SKILL_STRONG) : pairSkill[i]
    match.units.push(makeUnit(`B${i + 1}`, 'B', false, botWeaponIndex(), skill))
  }
  match.player = match.units.find((u) => u.isPlayer) || null
  // bot.js 通过 world.units / world.now 读战场，直接共用同一份单位数组
  world.units = match.units

  function pushEvent(type, data) {
    match.events.push({ type, at: match.time, ...data })
  }

  // 圆 vs 格子：任何不可走格都算阻挡（坑也挡，避免误掉）
  function blocked(x, y, r) {
    const minTx = Math.floor((x - r) / TILE)
    const maxTx = Math.floor((x + r) / TILE)
    const minTy = Math.floor((y - r) / TILE)
    const maxTy = Math.floor((y + r) / TILE)
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (!world.walkable(tx, ty)) return true
      }
    }
    return false
  }

  function moveAxis(u, dx, dy) {
    const nx = u.x + dx
    const ny = u.y + dy
    if (dx && !blocked(nx, u.y, u.radius)) u.x = nx
    if (dy && !blocked(u.x, ny, u.radius)) u.y = ny
  }

  function startReload(u) {
    const w = weapons[u.weaponIndex]
    if (u.reloading || u.ammo >= w.mag) return
    u.reloading = true
    u.reloadUntil = match.time + w.reload
  }

  function shoot(u, rangePx) {
    const w = weapons[u.weaponIndex]
    if (u.reloading || u.fireCd > 0) return false
    if (u.ammo <= 0) {
      startReload(u)
      return false
    }
    // 炮口位置可被外部覆盖（例如玩家穿了“蚊子 / 穿甲弹”皮肤，炮管更长）
    const muzzle = config.muzzleOf ? config.muzzleOf(u) : 23
    match.bullets.push({
      x: u.x + Math.cos(u.turret) * muzzle,
      y: u.y + Math.sin(u.turret) * muzzle,
      vx: Math.cos(u.turret) * BULLET_SPEED,
      vy: Math.sin(u.turret) * BULLET_SPEED,
      traveled: 0,
      maxRange: rangePx,
      damage: w.damage,
      splash: w.splash ? w.splash * TILE : 0,
      team: u.team,
      ownerId: u.id,
    })
    u.ammo--
    u.shots++
    u.fireCd = w.interval
    if (u.ammo === 0) startReload(u)
    return true
  }

  function kill(target, attacker) {
    target.alive = false
    target.deaths++
    target.respawnAt = match.time + config.respawnDelay
    target.hp = 0
    target.speed = 0
    target.charging = false
    target.chargeT = 0
    if (attacker && attacker.team !== target.team) {
      attacker.kills++
      match.score[attacker.team]++
      pushEvent('kill', { killer: attacker.id, victim: target.id, team: attacker.team })
      if (match.score[attacker.team] >= config.scoreLimit) finish(attacker.team)
    } else {
      pushEvent('death', { victim: target.id })
    }
  }

  function damageUnit(target, amount, attacker) {
    if (!target.alive || match.time < target.invulnUntil) return
    target.hp -= amount
    if (attacker) attacker.damage += amount
    if (target.hp <= 0) kill(target, attacker)
  }

  // 能不能换枪：阵亡待复活期间、或者复活无敌期间才行
  function canSwitchWeapon(u) {
    if (!u) return false
    if (!u.alive) return true
    return match.time < u.invulnUntil
  }

  function finish(winner) {
    if (match.over) return
    match.over = true
    match.winner = winner
    pushEvent('over', { winner })
  }

  function respawn(u) {
    const sp = pickSpawn(u.team, u)
    // bot 每次复活都重新掷一把枪
    if (!u.isPlayer) u.weaponIndex = botWeaponIndex()
    const w = weapons[u.weaponIndex]
    u.x = sp.x
    u.y = sp.y
    u.angle = u.team === 'A' ? 0 : Math.PI
    u.turret = u.angle
    u.speed = 0
    u.hp = u.maxHp
    u.alive = true
    u.ammo = w.mag
    u.reloading = false
    u.reloadUntil = 0
    u.fireCd = 0
    u.chargeT = 0
    u.charging = false
    u.wasFire = false
    u.invulnUntil = match.time + config.spawnInvuln
    // bot 的寻路 / 目标记忆是上一命的，复活后要清掉，否则会去追旧位置
    if (u.bot) {
      u.bot.path = null
      u.bot.pathIndex = 0
      u.bot.goalTile = null
      u.bot.targetId = null
      u.bot.lastKnown = null
      u.bot.charging = false
      u.bot.chargeT = 0
      u.bot.stuckAcc = 0
      u.bot.aimSettle = 0
    }
    pushEvent('respawn', { unit: u.id, team: u.team })
  }

  function applyIntent(u, intent, dt) {
    const w = weapons[u.weaponIndex]
    const fireHeld = !!intent.fire
    const moveDir = clamp(intent.move | 0, -1, 1)

    // 车体朝目标方向按比例逼近（小修正立刻到位，八方向切换也不会闪）；
    // 炮塔默认同样按比例，玩家由输入层算好角度后 snapAim 一步到位
    const face = intent.face ?? u.angle
    u.angle += angDiff(u.angle, face) * Math.min(1, BODY_TURN * dt)
    const aim = intent.aim ?? face
    if (intent.snapAim) u.turret = aim
    else u.turret += angDiff(u.turret, aim) * Math.min(1, TURRET_TURN * dt)

    // 加减速（对齐主游戏：rate × 车速 × dt，蓄力时移速打折，触屏摇杆可按幅度调节油门）
    const chargeSlow = w.charge && fireHeld ? CHARGE_MOVE_MUL : 1
    const throttle = intent.throttle === undefined ? 1 : clamp(intent.throttle, 0, 1)
    // bot 稍微慢一点，避免它永远风筝、玩家追不上
    const scale = u.isPlayer ? 1 : config.botSpeedScale ?? 1
    const baseSpeed = BASE_SPEED * (w.move || 1) * scale
    const targetSpeed = moveDir * baseSpeed * chargeSlow * throttle
    const rate = Math.abs(targetSpeed) > Math.abs(u.speed) ? MOVE_ACCEL : MOVE_DECEL
    const step = rate * baseSpeed * dt
    u.speed += clamp(targetSpeed - u.speed, -step, step)
    if (Math.abs(u.speed) > 1) {
      const dist = u.speed * dt
      // 玩家按 WASD 时直接沿输入方向走（八个方向，不甩尾）；其余情况（bot / 松手滑行）沿车头
      const hasDir = intent.dirX !== undefined && (intent.dirX !== 0 || intent.dirY !== 0)
      const hx = hasDir ? intent.dirX : Math.cos(u.angle)
      const hy = hasDir ? intent.dirY : Math.sin(u.angle)
      moveAxis(u, hx * dist, hy * dist)
    }

    // 换弹结算
    if (u.reloading && match.time >= u.reloadUntil) {
      u.reloading = false
      u.ammo = w.mag
    }
    if (u.fireCd > 0) u.fireCd = Math.max(0, u.fireCd - dt)

    // 开火 / 蓄力
    if (w.charge) {
      const basePx = w.range * TILE
      const maxPx = (w.chargeRange || w.range) * TILE
      if (fireHeld) {
        u.chargeT = Math.min(CHARGE_TIME, u.chargeT + dt)
        u.charging = true
      } else if (u.charging) {
        const k = u.chargeT / CHARGE_TIME
        shoot(u, basePx + (maxPx - basePx) * k)
        u.charging = false
        u.chargeT = 0
      }
    } else if (fireHeld) {
      shoot(u, w.range * TILE)
    }
    u.wasFire = fireHeld
  }

  function updateBullets(dt) {
    for (let i = match.bullets.length - 1; i >= 0; i--) {
      const b = match.bullets[i]
      const speed = Math.hypot(b.vx, b.vy) || BULLET_SPEED
      const dist = speed * dt
      const steps = Math.max(1, Math.ceil(dist / 8))
      let gone = false
      for (let s = 0; s < steps && !gone; s++) {
        b.x += (b.vx * dt) / steps
        b.y += (b.vy * dt) / steps
        b.traveled += dist / steps
        if (b.traveled > b.maxRange) {
          gone = true
          break
        }
        if (world.opaqueTile(Math.floor(b.x / TILE), Math.floor(b.y / TILE))) {
          gone = true
          break
        }
        for (const u of match.units) {
          if (!u.alive || u.team === b.team) continue
          if (Math.hypot(b.x - u.x, b.y - u.y) > u.radius + 3) continue
          const owner = match.units.find((x) => x.id === b.ownerId)
          if (owner) owner.hits++
          damageUnit(u, b.damage, owner)
          if (b.splash) {
            for (const other of match.units) {
              if (!other.alive || other === u || other.team === b.team) continue
              if (Math.hypot(other.x - b.x, other.y - b.y) <= b.splash + other.radius) {
                damageUnit(other, Math.round(b.damage * 0.6), owner)
              }
            }
          }
          gone = true
          break
        }
      }
      if (gone) match.bullets.splice(i, 1)
    }
  }

  function update(dt) {
    if (match.over) return
    match.time += dt
    world.now = match.time
    if (match.time >= config.timeLimit) {
      const a = match.score.A
      const b = match.score.B
      finish(a === b ? null : a > b ? 'A' : 'B')
      return
    }

    for (const u of match.units) {
      if (!u.alive) {
        if (match.time >= u.respawnAt) respawn(u)
        continue
      }
      let intent
      if (u.isPlayer) {
        intent = match.playerIntent || { move: 0, face: u.angle, aim: u.turret, fire: false }
      } else {
        intent = u.bot.update(dt, world)
      }
      applyIntent(u, intent, dt)
      // 速度给 bot 做提前量用，放在移动结算之后才是这一帧的真实速度
      u.vx = Math.cos(u.angle) * u.speed
      u.vy = Math.sin(u.angle) * u.speed
    }

    updateBullets(dt)
  }

  return {
    config,
    world,
    get time() {
      return match.time
    },
    get timeLeft() {
      return Math.max(0, config.timeLimit - match.time)
    },
    get over() {
      return match.over
    },
    get winner() {
      return match.winner
    },
    get score() {
      return { ...match.score }
    },
    get units() {
      return match.units
    },
    get bullets() {
      return match.bullets
    },
    get player() {
      return match.player
    },
    setPlayerIntent(intent) {
      match.playerIntent = intent
    },
    // 手动换弹：不传参数就是玩家自己
    reload(unitOrId) {
      const u =
        typeof unitOrId === 'string'
          ? match.units.find((x) => x.id === unitOrId)
          : unitOrId || match.player
      if (u && u.alive) startReload(u)
    },
    // 能不能换枪（阵亡待复活 / 复活无敌期间）
    canSwitchWeapon(unitOrId) {
      const u =
        typeof unitOrId === 'string'
          ? match.units.find((x) => x.id === unitOrId)
          : unitOrId || match.player
      return canSwitchWeapon(u)
    },
    // 换枪：只有阵亡待复活 / 复活无敌期间才能换，避免战斗中频繁切枪
    setWeapon(index, unitOrId) {
      const u =
        typeof unitOrId === 'string'
          ? match.units.find((x) => x.id === unitOrId)
          : unitOrId || match.player
      if (!u) return false
      if (!canSwitchWeapon(u)) return false
      const idx = clamp(index | 0, 0, weapons.length - 1)
      if (u.weaponIndex === idx) return false
      const w = weapons[idx]
      u.weaponIndex = idx
      u.ammo = w.mag
      u.reloading = false
      u.reloadUntil = 0
      // 保留剩余开火间隔，避免靠切枪把射速间隔清零
      u.chargeT = 0
      u.charging = false
      if (u.bot) {
        u.bot.charging = false
        u.bot.chargeT = 0
      }
      pushEvent('weapon', { unit: u.id, weapon: w.name })
      return true
    },
    // 事件队列：击杀 / 复活 / 结束，给击杀提示和结算用
    drainEvents() {
      const out = match.events.slice()
      match.events.length = 0
      return out
    },
    getState() {
      return {
        time: match.time,
        timeLeft: Math.max(0, config.timeLimit - match.time),
        over: match.over,
        winner: match.winner,
        score: { ...match.score },
        scoreLimit: config.scoreLimit,
        units: match.units.map((u) => ({
          id: u.id,
          team: u.team,
          name: u.name,
          isPlayer: u.isPlayer,
          x: u.x,
          y: u.y,
          angle: u.angle,
          turret: u.turret,
          hp: u.hp,
          maxHp: u.maxHp,
          alive: u.alive,
          invuln: match.time < u.invulnUntil,
          respawnIn: u.alive ? 0 : Math.max(0, u.respawnAt - match.time),
          weapon: weapons[u.weaponIndex].name,
          weaponIndex: u.weaponIndex,
          mag: weapons[u.weaponIndex].mag,
          ammo: u.ammo,
          reloading: u.reloading,
          chargeT: u.chargeT,
          kills: u.kills,
          deaths: u.deaths,
          damage: Math.round(u.damage),
          accuracy: u.shots ? Math.round((u.hits / u.shots) * 100) : 0,
        })),
        bullets: match.bullets.length,
      }
    },
    update,
  }
}
