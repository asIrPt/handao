import { generateMap, T, ITEM_TYPES } from './mapgen.js'

const TILE = 32
const MAP_W = 31
const MAP_H = 21
// 坑不再是障碍：开进去会掉下去死亡
const SOLID = new Set([T.WALL, T.BOX, T.DOOR, T.CRATE])

const BULLET_SPEED = 620
const FIRE_INTERVAL = 0.16
const BASE_MAG = 5
const BASE_MAX_HP = 3
const BASE_RANGE_TILES = 7
const BASE_SPEED = 140
const RELOAD_TIME = 1.5
const TRANSITION_TIME = 2
const TRANSITION_FADE_IN = 0.6
const TRANSITION_FADE_OUT = 0.7
const ENEMY_HP = 3
const BOSS_HP = 10
const MELEE_SPEED = 92
const RANGED_SPEED = 64
const RANGED_RANGE = TILE * 4
const BOSS_ALERT_RANGE = TILE * 6
const BLINK_DISTANCE = TILE * 3
const ITEM_NAMES = {
  [T.MEDKIT]: '医疗箱',
  [T.DASH]: '闪现',
  [T.CANNON]: '重炮',
  [T.CRATE_ITEM]: '推箱',
  [T.BOMB]: '炸弹',
  [T.CROSS_BOMB]: '十炸弹',
  [T.GRAVITY]: '引力场',
  [T.AMMO]: '弹夹',
  [T.LASER]: '激光',
}
const ITEM_STYLE = {
  [T.MEDKIT]: { bg: '#e8fff2', fg: '#e05555', glyph: '医' },
  [T.DASH]: { bg: '#1f5d78', fg: '#8fe3ff', glyph: '闪' },
  [T.CANNON]: { bg: '#7a4a1f', fg: '#ffcf8a', glyph: '炮' },
  [T.CRATE_ITEM]: { bg: '#46566b', fg: '#cfe0f5', glyph: '箱' },
  [T.BOMB]: { bg: '#3a2a2a', fg: '#ff9a6a', glyph: '炸' },
  [T.CROSS_BOMB]: { bg: '#44222a', fg: '#ff6a6a', glyph: '十' },
  [T.GRAVITY]: { bg: '#3a2a5a', fg: '#c9a6ff', glyph: '引' },
  [T.AMMO]: { bg: '#5a4a1f', fg: '#ffe28a', glyph: '弹' },
  [T.LASER]: { bg: '#5a1f2a', fg: '#ff8a9a', glyph: '光' },
}

// ---------- 音效（Web Audio 实时合成，无需外部音频文件） ----------
let audioCtx = null
let noiseBuf = null

// 首次用户操作时初始化 / 恢复音频上下文
function initAudio() {
  if (!audioCtx) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return
      audioCtx = new AC()
      const len = Math.floor(audioCtx.sampleRate * 0.7)
      noiseBuf = audioCtx.createBuffer(1, len, audioCtx.sampleRate)
      const data = noiseBuf.getChannelData(0)
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1
    } catch {
      audioCtx = null
    }
    return
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
}

// 单个音调：频率可滑动
function sfxTone(type, from, to, dur, vol, delay = 0) {
  if (!audioCtx) return
  const t0 = audioCtx.currentTime + delay
  const osc = audioCtx.createOscillator()
  const g = audioCtx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(Math.max(20, from), t0)
  if (to !== from) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur)
  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.006)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
  osc.connect(g).connect(audioCtx.destination)
  osc.start(t0)
  osc.stop(t0 + dur + 0.03)
}

// 噪声：用于爆炸、滑动、闪现等
function sfxNoise(dur, vol, from, to, delay = 0) {
  if (!audioCtx || !noiseBuf) return
  const t0 = audioCtx.currentTime + delay
  const src = audioCtx.createBufferSource()
  src.buffer = noiseBuf
  const f = audioCtx.createBiquadFilter()
  f.type = 'lowpass'
  f.frequency.setValueAtTime(Math.max(20, from), t0)
  f.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur)
  const g = audioCtx.createGain()
  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.005)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
  src.connect(f).connect(g).connect(audioCtx.destination)
  src.start(t0)
  src.stop(t0 + dur + 0.03)
}

// 统一音效入口
function sfx(name) {
  if (!audioCtx) return
  switch (name) {
    case 'shoot':
      sfxTone('square', 720, 260, 0.07, 0.09)
      sfxNoise(0.05, 0.05, 2600, 800)
      break
    case 'hit':
      sfxTone('square', 1400, 700, 0.05, 0.08)
      break
    case 'hurt':
      sfxTone('sawtooth', 260, 70, 0.28, 0.22)
      sfxNoise(0.18, 0.12, 900, 200)
      break
    case 'push':
      sfxNoise(0.14, 0.12, 240, 90)
      sfxTone('sine', 120, 70, 0.12, 0.08)
      break
    case 'medkit':
      sfxTone('sine', 660, 990, 0.12, 0.12)
      sfxTone('sine', 990, 1320, 0.18, 0.1, 0.1)
      break
    case 'blink':
      sfxTone('sine', 380, 1500, 0.16, 0.2)
      sfxTone('square', 1400, 320, 0.12, 0.09, 0.02)
      sfxNoise(0.22, 0.14, 4200, 600)
      break
    case 'cannon':
      sfxNoise(0.32, 0.3, 1200, 120)
      sfxTone('sine', 160, 45, 0.3, 0.25)
      break
    case 'crate':
      sfxNoise(0.12, 0.14, 500, 150)
      sfxTone('sine', 220, 120, 0.1, 0.1)
      break
    case 'bomb':
      sfxNoise(0.6, 0.5, 1600, 50)
      sfxTone('sine', 130, 30, 0.5, 0.45)
      sfxTone('sawtooth', 80, 30, 0.35, 0.2, 0.02)
      break
    case 'gravity':
      sfxTone('sawtooth', 200, 900, 0.3, 0.1)
      sfxNoise(0.3, 0.08, 400, 2000)
      break
    case 'ammo':
      sfxTone('square', 520, 780, 0.07, 0.1)
      sfxTone('square', 780, 1100, 0.09, 0.08, 0.08)
      break
    case 'laser':
      sfxTone('sawtooth', 1600, 240, 0.3, 0.16)
      sfxNoise(0.25, 0.1, 5000, 900)
      break
    case 'impact':
      sfxTone('square', 900, 500, 0.04, 0.06)
      break
    case 'impactBox':
      sfxNoise(0.1, 0.14, 900, 200)
      sfxTone('sine', 180, 100, 0.08, 0.08)
      break
    case 'heavyHit':
      sfxNoise(0.25, 0.25, 1000, 100)
      sfxTone('sine', 140, 50, 0.22, 0.18)
      break
    case 'kill':
      sfxNoise(0.18, 0.18, 1200, 150)
      sfxTone('square', 500, 120, 0.16, 0.1)
      break
    case 'death':
      sfxTone('sawtooth', 300, 40, 0.9, 0.3)
      sfxNoise(0.7, 0.25, 1200, 60)
      break
    case 'pickup':
      sfxTone('sine', 780, 1180, 0.09, 0.12)
      sfxTone('sine', 1180, 1480, 0.09, 0.1, 0.07)
      break
    case 'discard':
      sfxNoise(0.18, 0.1, 1500, 300)
      sfxTone('sine', 600, 200, 0.14, 0.07)
      break
    case 'door':
      sfxNoise(0.3, 0.16, 300, 900)
      sfxTone('sawtooth', 110, 220, 0.3, 0.1)
      break
    case 'level':
      sfxTone('sine', 523, 523, 0.12, 0.12)
      sfxTone('sine', 659, 659, 0.12, 0.12, 0.1)
      sfxTone('sine', 784, 784, 0.2, 0.12, 0.2)
      break
    case 'enemyshot':
      sfxTone('square', 420, 180, 0.08, 0.05)
      break
    case 'bosscharge':
      sfxTone('sawtooth', 120, 900, 0.75, 0.09)
      break
    case 'bosslaser':
      sfxTone('sawtooth', 900, 120, 0.5, 0.22)
      sfxNoise(0.4, 0.18, 3000, 300)
      break
    case 'reload':
      sfxNoise(0.05, 0.1, 1200, 600)
      sfxTone('square', 300, 260, 0.05, 0.06)
      break
    case 'reloadDone':
      sfxTone('square', 320, 520, 0.08, 0.08)
      sfxNoise(0.06, 0.08, 1500, 700, 0.04)
      break
    case 'empty':
      sfxTone('square', 200, 140, 0.05, 0.08)
      break
    case 'ui':
      sfxTone('sine', 620, 760, 0.06, 0.07)
      break
    case 'clink':
      sfxTone('triangle', 1700, 1250, 0.12, 0.13)
      sfxTone('sine', 2500, 1900, 0.2, 0.08, 0.01)
      break
    case 'part':
      sfxTone('sine', 620, 940, 0.18, 0.12)
      sfxTone('sine', 940, 1240, 0.2, 0.11, 0.16)
      sfxTone('sine', 1240, 1560, 0.3, 0.09, 0.34)
      break
    case 'trophy':
      sfxTone('sine', 523, 523, 0.18, 0.12)
      sfxTone('sine', 659, 659, 0.18, 0.12, 0.14)
      sfxTone('sine', 784, 784, 0.2, 0.12, 0.28)
      sfxTone('sine', 1047, 1047, 0.55, 0.13, 0.44)
      sfxTone('triangle', 1568, 1568, 0.5, 0.06, 0.5)
      break
  }
}

const canvas = document.getElementById('game')
const ctx = canvas.getContext('2d')
canvas.width = MAP_W * TILE
canvas.height = MAP_H * TILE

const seedEl = document.getElementById('seed')
const levelEl = document.getElementById('level')
const runRecordEl = document.getElementById('run-record')
const bestRecordEl = document.getElementById('best-record')
const hpEl = document.getElementById('hp')
const ammoEl = document.getElementById('ammo')
const deathScreenEl = document.getElementById('death-screen')
const deathLevelEl = document.getElementById('death-level')
const restartBtn = document.getElementById('restart')
const pauseScreenEl = document.getElementById('pause-screen')
const resumeBtn = document.getElementById('resume')
const restartRunBtn = document.getElementById('restart-run')
const menuFromDeathBtn = document.getElementById('menu-from-death')
const menuFromPauseBtn = document.getElementById('menu-from-pause')
const pcSlotEls = [
  document.getElementById('pc-slot-e'),
  document.getElementById('pc-slot-d'),
  document.getElementById('pc-slot-c'),
]
const pcSlotNameEls = [
  document.getElementById('pc-slot-e-name'),
  document.getElementById('pc-slot-d-name'),
  document.getElementById('pc-slot-c-name'),
]
const mobileHpEl = document.getElementById('m-hp')
const mobileAmmoEl = document.getElementById('m-ammo')
const timeEl = document.getElementById('time')
const pcHpEl = document.getElementById('pc-hp')
const pcAmmoEl = document.getElementById('pc-ammo')
const pcTimeEl = document.getElementById('pc-time')
const mobileTimeEl = document.getElementById('m-time')
const mobileLevelEl = document.getElementById('m-level')
const mobileRunRecordEl = document.getElementById('m-run-record')
const mobileBestRecordEl = document.getElementById('m-best-record')
const mobileSlotEls = [
  document.getElementById('m-slot-e'),
  document.getElementById('m-slot-d'),
  document.getElementById('m-slot-c'),
]
const joystickEl = document.getElementById('joystick')
const joystickKnobEl = document.getElementById('joystick-knob')
const aimStickEl = document.getElementById('aim-stick')
const aimKnobEl = document.getElementById('aim-knob')
const reloadBtn = document.getElementById('reload-btn')
const pauseBtn = document.getElementById('pause-btn')
const skillHintEl = document.getElementById('skill-hint')
const touchMove = { active: false, x: 0, y: 0, used: false, aim: 0 }
// 右摇杆：控制炮筒朝向并持续开火
const touchAim = { active: false, x: 0, y: 0, angle: 0, used: false }
const keys = new Set()
const mouse = { x: 0, y: 0 }

const BEST_KEY = 'tank_best_level'
function loadBest() {
  try {
    const v = Number(localStorage.getItem(BEST_KEY))
    return Number.isFinite(v) && v >= 1 ? Math.floor(v) : 1
  } catch {
    return 1
  }
}
function saveBest(v) {
  try {
    localStorage.setItem(BEST_KEY, String(v))
  } catch {
    /* 隐私模式等场景忽略 */
  }
}

// 最高纪录对应的最短到达用时、累计游玩总时间
const BEST_TIME_KEY = 'tank_best_time'
const PLAY_TIME_KEY = 'tank_play_time'

function loadBestTime() {
  try {
    const v = Number(localStorage.getItem(BEST_TIME_KEY))
    return Number.isFinite(v) && v > 0 ? v : null
  } catch {
    return null
  }
}
function saveBestTime(v) {
  try {
    localStorage.setItem(BEST_TIME_KEY, String(v))
  } catch {
    /* 忽略 */
  }
}
function loadPlayTime() {
  try {
    const v = Number(localStorage.getItem(PLAY_TIME_KEY))
    return Number.isFinite(v) && v > 0 ? v : 0
  } catch {
    return 0
  }
}
function savePlayTime() {
  try {
    localStorage.setItem(PLAY_TIME_KEY, String(Math.floor(totalPlayTime)))
  } catch {
    /* 忽略 */
  }
}

// ---------- 坦克皮肤（64 色） ----------
const SKIN_TOTAL = 64
const SKIN_KEY = 'tank_skins'
const SKIN_SELECT_KEY = 'tank_skin'
// 用 HSL 均匀生成 64 种颜色
const TANK_COLORS = (() => {
  const arr = []
  for (let i = 0; i < SKIN_TOTAL; i++) {
    const h = Math.round((i * 360) / SKIN_TOTAL)
    const s = 55 + (i % 3) * 12
    const l = 44 + (i % 2) * 10
    arr.push({ h, s, l })
  }
  return arr
})()

let tankSkin = 0
let unlockedSkins = new Set()

function loadSkins() {
  try {
    const raw = localStorage.getItem(SKIN_KEY)
    if (raw) {
      const arr = JSON.parse(raw)
      if (Array.isArray(arr)) {
        for (const v of arr) {
          if (Number.isInteger(v) && v >= 0 && v < SKIN_TOTAL) unlockedSkins.add(v)
        }
      }
    }
  } catch {
    /* 忽略 */
  }
  unlockedSkins.add(0)
  try {
    const cur = Number(localStorage.getItem(SKIN_SELECT_KEY))
    if (Number.isInteger(cur) && unlockedSkins.has(cur)) tankSkin = cur
  } catch {
    /* 忽略 */
  }
}

function saveSkins() {
  try {
    localStorage.setItem(SKIN_KEY, JSON.stringify([...unlockedSkins]))
  } catch {
    /* 忽略 */
  }
}

function saveSkin() {
  try {
    localStorage.setItem(SKIN_SELECT_KEY, String(tankSkin))
  } catch {
    /* 忽略 */
  }
}

// 由色号推导车体四层颜色
function tankPalette(idx = tankSkin) {
  const c = TANK_COLORS[idx % SKIN_TOTAL]
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  return {
    body: `hsl(${c.h}, ${c.s}%, ${c.l}%)`,
    turret: `hsl(${c.h}, ${clamp(c.s + 12, 0, 95)}%, ${clamp(c.l + 18, 0, 82)}%)`,
    barrel: `hsl(${c.h}, ${c.s}%, ${clamp(c.l - 12, 12, 60)}%)`,
    stroke: `hsl(${c.h}, ${clamp(c.s, 20, 70)}%, ${clamp(c.l - 24, 10, 40)}%)`,
  }
}

loadSkins()

// ---------- 改装系统（配件 / 升级 / 成就奖杯） ----------
const PARTS_KEY = 'tank_parts'
const UPGRADE_KEY = 'tank_upgrades'
const TROPHY_KEY = 'tank_trophies'
const PART_TRACKS = ['range', 'mag', 'speed', 'hp']
const PART_NAMES = { range: '射程', mag: '弹夹', speed: '移速', hp: '血量' }
const UPGRADE_MAX = 10

let parts = { range: 0, mag: 0, speed: 0, hp: 0 }
let upgrades = { range: 0, mag: 0, speed: 0, hp: 0 }
let trophies = 0

function loadProgress() {
  try {
    const p = JSON.parse(localStorage.getItem(PARTS_KEY) || 'null')
    if (p && typeof p === 'object') {
      for (const k of PART_TRACKS) {
        if (Number.isInteger(p[k]) && p[k] >= 0) parts[k] = p[k]
      }
    }
  } catch {
    /* 忽略 */
  }
  try {
    const u = JSON.parse(localStorage.getItem(UPGRADE_KEY) || 'null')
    if (u && typeof u === 'object') {
      for (const k of PART_TRACKS) {
        if (Number.isInteger(u[k]) && u[k] >= 0) upgrades[k] = Math.min(UPGRADE_MAX, u[k])
      }
    }
  } catch {
    /* 忽略 */
  }
  try {
    const t = Number(localStorage.getItem(TROPHY_KEY))
    if (Number.isInteger(t) && t > 0) trophies = t
  } catch {
    /* 忽略 */
  }
}

function saveProgress() {
  try {
    localStorage.setItem(PARTS_KEY, JSON.stringify(parts))
    localStorage.setItem(UPGRADE_KEY, JSON.stringify(upgrades))
    localStorage.setItem(TROPHY_KEY, String(trophies))
  } catch {
    /* 忽略 */
  }
}

// 升级后的实际数值
function magSize() {
  return BASE_MAG + upgrades.mag
}
function maxHp() {
  return BASE_MAX_HP + upgrades.hp
}
function playerRange() {
  return TILE * (BASE_RANGE_TILES + upgrades.range * 0.5)
}
function playerSpeed() {
  return BASE_SPEED * (1 + upgrades.speed * 0.06)
}

loadProgress()

let map = null
let player = null
let seed = 0
let level = 1
let runRecord = 1
let bestLevel = loadBest()
let bestTime = loadBestTime()
let totalPlayTime = loadPlayTime()
let playSaveAcc = 0
let doorOpen = false
let startPos = { x: 0, y: 0 }
let goalPos = { x: 0, y: 0 }
let switches = []

let bullets = []
let particles = []
let firing = false
let fireCd = 0
let muzzleFlash = 0
let ammo = BASE_MAG
let reloading = false
let reloadTimer = 0
let transition = 0
let transitionAdvanced = false
let paused = false
let dead = false
let started = false // 主界面点了「开始游戏」才进入游戏
let levelTime = 0 // 本关用时（秒）
let totalTime = 0 // 本局总用时（秒）
let timerHudTick = -1

let inventory = [null, null, null]
// 手机端：已选中等待瞄准释放的技能格（-1 表示没有）
let armedSlot = -1
// 需要方向的道具：点按后进入瞄准，松手释放
const DIRECTIONAL_ITEMS = new Set([T.DASH, T.CANNON, T.CRATE_ITEM, T.LASER])
let bombs = []
let explosions = []
let laserBeam = null
let infiniteAmmoTimer = 0
let slowTimer = 0

let enemies = []
let enemyBullets = []
let hp = BASE_MAX_HP
let invuln = 0
let playerHitFlash = 0
let diedThisFrame = false

// ---------- 关卡 ----------

function tileCenter(i) {
  return {
    x: ((i % map.w) + 0.5) * TILE,
    y: Math.floor(i / map.w) * TILE + TILE / 2,
  }
}

// 从起点 BFS，判断能否走到 target（openDoors 决定门是否可通过）
function canReach(target, openDoors) {
  const seen = new Uint8Array(map.w * map.h)
  const q = [map.start]
  seen[map.start] = 1
  const walkable = (i) => {
    const t = map.tiles[i]
    if (t === T.WALL || t === T.BOX || t === T.PIT || t === T.CRATE) return false
    if (t === T.DOOR) return openDoors
    return true
  }
  while (q.length) {
    const i = q.pop()
    if (i === target) return true
    const x = i % map.w
    const y = (i / map.w) | 0
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue
      const ni = ny * map.w + nx
      if (seen[ni] || !walkable(ni)) continue
      seen[ni] = 1
      q.push(ni)
    }
  }
  return false
}

// 门必须能被开关打开、终点必须走得到，否则换种子重生成
function generatePlayable(startSeed) {
  let fallback = null
  for (let i = 0; i < 200; i++) {
    const candidate = generateMap(MAP_W, MAP_H, { seed: startSeed + i })
    if (!candidate) continue
    fallback = candidate
    map = candidate

    if (!canReach(map.goal, true)) continue
    const doorTiles = []
    const switchTiles = []
    for (let j = 0; j < map.tiles.length; j++) {
      if (map.tiles[j] === T.DOOR) doorTiles.push(j)
      if (map.tiles[j] === T.SWITCH) switchTiles.push(j)
    }
    if (doorTiles.length) {
      if (!switchTiles.some((j) => canReach(j, false))) continue
    }
    seed = startSeed + i
    return candidate
  }
  // 极端兜底：直接用最后一张图并默认开门
  map = fallback
  seed = startSeed + 199
  if (map) doorOpen = true
  return fallback
}

function newLevel(nextSeed = (Math.random() * 1e9) | 0) {
  seed = nextSeed
  doorOpen = false
  generatePlayable(seed)

  startPos = tileCenter(map.start)
  goalPos = tileCenter(map.goal)
  switches = []
  for (let i = 0; i < map.tiles.length; i++) {
    if (map.tiles[i] === T.SWITCH) switches.push(tileCenter(i))
  }

  player = { x: startPos.x, y: startPos.y, angle: 0, turret: 0, speed: playerSpeed(), radius: 11 }
  touchAim.used = false
  touchAim.active = false
  armedSlot = -1
  bullets = []
  particles = []
  fireCd = 0
  muzzleFlash = 0
  ammo = magSize()
  reloading = false
  reloadTimer = 0
  dead = false
  if (deathScreenEl) deathScreenEl.classList.add('hidden')

  // 生命值跨关保留，只有重开一局才回满
  invuln = 0
  playerHitFlash = 0
  enemyBullets = []
  diedThisFrame = false
  bombs = []
  explosions = []
  laserBeam = null
  infiniteAmmoTimer = 0
  slowTimer = 0
  levelTime = 0
  timerHudTick = -1
  spawnEnemies()

  // 鼠标还没动过时，默认朝右瞄准
  mouse.x = startPos.x + 90
  mouse.y = startPos.y
  if (seedEl) seedEl.textContent = String(seed)
  updateHud()
}

function updateHud() {
  if (levelEl) levelEl.textContent = `第 ${level} 关`
  if (seedEl) seedEl.textContent = String(seed)
  if (runRecordEl) runRecordEl.textContent = String(runRecord)
  if (bestRecordEl) bestRecordEl.textContent = String(bestLevel)
  // 手机端关卡记录
  if (mobileLevelEl) mobileLevelEl.textContent = `第 ${level} 关`
  if (mobileRunRecordEl) mobileRunRecordEl.textContent = String(runRecord)
  if (mobileBestRecordEl) mobileBestRecordEl.textContent = String(bestLevel)
  const hearts = (() => {
    const n = Math.max(0, Math.min(hp, maxHp()))
    return '♥'.repeat(n) + '♡'.repeat(maxHp() - n)
  })()
  if (hpEl) hpEl.textContent = hearts
  if (mobileHpEl) mobileHpEl.textContent = hearts
  if (pcHpEl) pcHpEl.textContent = hearts

  let ammoText
  if (infiniteAmmoTimer > 0) ammoText = `∞ ${infiniteAmmoTimer.toFixed(1)}s`
  else if (reloading) ammoText = `换弹中 ${Math.max(0, reloadTimer).toFixed(1)}s`
  else ammoText = `${ammo} / ${magSize()}`
  if (ammoEl) ammoEl.textContent = ammoText
  if (mobileAmmoEl) mobileAmmoEl.textContent = ammoText
  if (pcAmmoEl) pcAmmoEl.textContent = ammoText

  for (let i = 0; i < 3; i++) {
    const pEl = pcSlotNameEls[i]
    if (pEl) pEl.textContent = inventory[i] ? ITEM_NAMES[inventory[i]] : '空'
    const pBtn = pcSlotEls[i]
    if (pBtn) {
      pBtn.style.borderColor = inventory[i] ? ITEM_STYLE[inventory[i]].fg : 'rgba(255,255,255,0.18)'
    }
    const mEl = mobileSlotEls[i]
    if (mEl) {
      mEl.textContent = inventory[i] ? ITEM_STYLE[inventory[i]].glyph : '空'
      mEl.style.borderColor = inventory[i] ? ITEM_STYLE[inventory[i]].fg : 'rgba(255,255,255,0.18)'
      if (armedSlot === i) mEl.classList.add('armed')
      else mEl.classList.remove('armed')
    }
  }
  updateSkillHint()
}

// 手机端瞄准提示：选中方向类技能时显示
function updateSkillHint() {
  if (!skillHintEl) return
  const item = armedSlot >= 0 ? inventory[armedSlot] : null
  if (!item) {
    skillHintEl.classList.add('hidden')
    return
  }
  skillHintEl.textContent = `${ITEM_NAMES[item]}：拖动右摇杆瞄准，松手释放`
  skillHintEl.classList.remove('hidden')
}

// 时间格式化：不足 1 分钟显示 12.3s，超过显示 1:05.2
function formatTime(sec) {
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  return m > 0 ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${s.toFixed(1)}s`
}

// 计时器 HUD：每 0.1 秒才刷新一次，避免每帧写 DOM
function updateTimerHud() {
  const tick = Math.floor(levelTime * 10)
  if (tick === timerHudTick) return
  timerHudTick = tick
  if (timeEl) timeEl.textContent = `${formatTime(levelTime)} · 总 ${formatTime(totalTime)}`
  if (mobileTimeEl) mobileTimeEl.textContent = `⏱ ${formatTime(levelTime)}`
  if (pcTimeEl) pcTimeEl.textContent = formatTime(levelTime)
}

// 换弹：1.5 秒，期间不能射击；打空后自动触发
function startReload() {
  if (reloading || ammo >= magSize()) return
  reloading = true
  reloadTimer = RELOAD_TIME
  sfx('reload')
  updateHud()
}

// 掉进坑里/生命归零：先弹死亡界面，由玩家选择重来
function die() {
  if (dead) return
  if (level > bestLevel) {
    bestLevel = level
    saveBest(bestLevel)
  }
  dead = true
  firing = false
  armedSlot = -1
  sfx('death')
  keys.clear()
  diedThisFrame = true
  if (deathLevelEl) deathLevelEl.textContent = `到达第 ${level} 关`
  if (deathScreenEl) deathScreenEl.classList.remove('hidden')
  updateHud()
}

// 死亡界面/暂停菜单点「重来」：回到第 1 关重新开始
function restartRun() {
  sfx('ui')
  level = 1
  runRecord = 1
  dead = false
  paused = false
  totalTime = 0
  hp = maxHp()
  armedSlot = -1
  inventory = [null, null, null]
  if (deathScreenEl) deathScreenEl.classList.add('hidden')
  if (pauseScreenEl) pauseScreenEl.classList.add('hidden')
  newLevel()
}

// 死亡界面/暂停菜单点「主菜单」：重置本局并回到主界面
function backToMenu() {
  started = false
  level = 1
  runRecord = 1
  dead = false
  paused = false
  firing = false
  keys.clear()
  totalTime = 0
  hp = maxHp()
  armedSlot = -1
  inventory = [null, null, null]
  if (deathScreenEl) deathScreenEl.classList.add('hidden')
  if (pauseScreenEl) pauseScreenEl.classList.add('hidden')
  if (helpScreenEl) helpScreenEl.classList.add('hidden')
  if (menuScreenEl) menuScreenEl.classList.remove('hidden')
  updateMenuStats()
  updateMenuColor()
  spawnToys()
  newLevel()
  sfx('ui')
}

// ---------- 道具 ----------

function playerTileIndex() {
  const tx = Math.floor(player.x / TILE)
  const ty = Math.floor(player.y / TILE)
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return -1
  return ty * map.w + tx
}

// 走到道具上：按 E→D→C 顺序放进第一个空格；满了就留在原地
function pickupItem() {
  const i = playerTileIndex()
  if (i < 0) return
  const t = map.tiles[i]
  if (!ITEM_NAMES[t]) return
  const slot = inventory.indexOf(null)
  if (slot < 0) return
  inventory[slot] = t
  map.tiles[i] = T.FLOOR
  burst(player.x, player.y, ITEM_STYLE[t].fg, 8)
  sfx('pickup')
  updateHud()
}

function damageEnemy(e, amount) {
  e.hp -= amount
  sfx('hit')
  e.hitFlash = 0.15
  if (e.hp > 0) return
  burst(e.x, e.y, '#ffb0b0', e.type === 'boss' ? 30 : 14)
  sfx('kill')
  onEnemyKilled(e)
  const idx = enemies.indexOf(e)
  if (idx >= 0) enemies.splice(idx, 1)
}

// 十进制表示里是否有 3 位以上的顺子（123、321 等）
function isStraightSeed(n) {
  const s = String(n)
  let cur = 1
  let dir = 0
  for (let i = 1; i < s.length; i++) {
    const d = s.charCodeAt(i) - s.charCodeAt(i - 1)
    if (d === 1 || d === -1) {
      if (d === dir) cur++
      else {
        dir = d
        cur = 2
      }
    } else {
      dir = 0
      cur = 1
    }
    if (cur >= 3) return true
  }
  return false
}

// 种子号里是否含连续 666 / 888
function seedHasTriple(n) {
  const s = String(n)
  return s.includes('666') || s.includes('888')
}

// 击杀 BOSS：随机掉落一个道具 + 有概率解锁新颜色
function onEnemyKilled(e) {
  if (e.type !== 'boss') return
  // 坦克颜色：25% 概率
  if (Math.random() < 0.25) unlockRandomSkin()
  // 顺子种子：必掉一个随机配件
  if (isStraightSeed(seed)) grantRandomPart()
  // 种子含 666 / 888：获得成就奖杯
  if (seedHasTriple(seed)) awardTrophy()
  const tx = Math.floor(e.x / TILE)
  const ty = Math.floor(e.y / TILE)
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return
  const i = ty * map.w + tx
  if (map.tiles[i] !== T.FLOOR) return
  map.tiles[i] = ITEM_TYPES[Math.floor(Math.random() * ITEM_TYPES.length)]
}

// 闪现：沿瞄准方向瞬移最多 3 格，可穿过墙、箱子、推箱和坑（落点必须是地面）
// 关着的机关门不能穿；找不到落点则返回 false，不消耗道具
function blinkForward(a = player.angle) {
  const steps = 36
  const stx = Math.floor(player.x / TILE)
  const sty = Math.floor(player.y / TILE)
  let landX = null
  let landY = null
  for (let s = 1; s <= steps; s++) {
    const x = player.x + Math.cos(a) * ((BLINK_DISTANCE * s) / steps)
    const y = player.y + Math.sin(a) * ((BLINK_DISTANCE * s) / steps)
    const tx = Math.floor(x / TILE)
    const ty = Math.floor(y / TILE)
    if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) break
    // 必须真正移动一格以上，避免原地触发白白消耗
    if (tx === stx && ty === sty) continue
    const t = map.tiles[ty * map.w + tx]
    // 机关门是解谜要素，不能穿过去
    if (t === T.DOOR && !doorOpen) break
    if (t === T.WALL || t === T.BOX || t === T.CRATE || t === T.PIT) continue
    landX = (tx + 0.5) * TILE
    landY = (ty + 0.5) * TILE
  }
  if (landX === null) return false
  player.x = landX
  player.y = landY
  burst(player.x, player.y, '#8fe3ff', 12)
  sfx('blink')
  return true
}

function fireHeavy(a = player.turret) {
  sfx('cannon')
  bullets.push({
    x: player.x + Math.cos(a) * 23,
    y: player.y + Math.sin(a) * 23,
    vx: Math.cos(a) * 720,
    vy: Math.sin(a) * 720,
    traveled: 0,
    heavy: true,
  })
  muzzleFlash = 0.06
}

// 在面前一格放置推箱：空地和坑都行（填坑），返回是否放置成功
function placeCrateItem(a = player.angle) {
  const fx = player.x + Math.cos(a) * TILE
  const fy = player.y + Math.sin(a) * TILE
  const tx = Math.floor(fx / TILE)
  const ty = Math.floor(fy / TILE)
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return false
  const i = ty * map.w + tx
  // 面前是坑就直接填上，不再白白消耗道具
  if (map.tiles[i] !== T.FLOOR && map.tiles[i] !== T.PIT) return false
  map.tiles[i] = T.CRATE
  burst(fx, fy, '#cfe0f5', 8)
  sfx('crate')
  return true
}

function placeBomb(cross) {
  const tx = Math.floor(player.x / TILE)
  const ty = Math.floor(player.y / TILE)
  bombs.push({
    x: (tx + 0.5) * TILE,
    y: (ty + 0.5) * TILE,
    cx: tx,
    cy: ty,
    cross,
    timer: 2,
    maxTimer: 2,
  })
}

// 炸弹爆炸覆盖的格子
function bombCells(cx, cy, cross) {
  const set = new Set()
  if (cross) {
    for (let d = 0; d <= 3; d++) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = cx + dx * d
        const y = cy + dy * d
        if (x < 0 || y < 0 || x >= map.w || y >= map.h) continue
        set.add(y * map.w + x)
      }
    }
  } else {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx
        const y = cy + dy
        if (x < 0 || y < 0 || x >= map.w || y >= map.h) continue
        set.add(y * map.w + x)
      }
    }
  }
  return [...set]
}

function explodeBomb(b) {
  const area = bombCells(b.cx, b.cy, b.cross)
  const set = new Set(area)
  for (const i of set) {
    if (map.tiles[i] === T.BOX) map.tiles[i] = T.FLOOR
  }
  for (const e of [...enemies]) {
    const ei = Math.floor(e.y / TILE) * map.w + Math.floor(e.x / TILE)
    if (set.has(ei)) damageEnemy(e, 5)
  }
  // 3x3 炸弹在中心留下一个坑
  if (!b.cross) {
    const ci = b.cy * map.w + b.cx
    if (map.tiles[ci] === T.FLOOR) map.tiles[ci] = T.PIT
  }
  explosions.push({
    x: b.x,
    y: b.y,
    cross: b.cross,
    cells: area,
    timer: 0.45,
    maxTimer: 0.45,
  })
  burst(b.x, b.y, '#ffb066', 26)
  sfx('bomb')
}

// 引力场：把 3x3 内的推箱收进手里（每个占一个空格）
function gravityField() {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const tx = Math.floor(player.x / TILE) + dx
      const ty = Math.floor(player.y / TILE) + dy
      if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) continue
      const i = ty * map.w + tx
      if (map.tiles[i] !== T.CRATE) continue
      const slot = inventory.indexOf(null)
      if (slot < 0) return
      inventory[slot] = T.CRATE_ITEM
      map.tiles[i] = T.FLOOR
      burst((tx + 0.5) * TILE, (ty + 0.5) * TILE, '#c9a6ff', 8)
    }
  }
  sfx('gravity')
  updateHud()
}

// 激光：瞬间贯穿全图，穿墙命中路径上的所有敌人
function fireLaser(a = player.turret) {
  sfx('laser')
  laserBeam = { angle: a, timer: 0.35 }
  for (const e of [...enemies]) {
    const dx = e.x - player.x
    const dy = e.y - player.y
    const proj = dx * Math.cos(a) + dy * Math.sin(a)
    if (proj <= 0) continue
    const perp = Math.abs(-dx * Math.sin(a) + dy * Math.cos(a))
    if (perp <= e.radius + 10) damageEnemy(e, 5)
  }
  slowTimer = 2
}

// 使用 E/D/C 对应格子里的道具
function useItem(slot) {
  const t = inventory[slot]
  if (!t) return
  if (t === T.MEDKIT) {
    if (hp >= maxHp()) return
    hp = maxHp()
    burst(player.x, player.y, '#7dffb0', 10)
    sfx('medkit')
    inventory[slot] = null
    updateHud()
    return
  }
  // 闪现：找不到落点时不消耗
  if (t === T.DASH) {
    if (!blinkForward(player.angle)) return
    inventory[slot] = null
    updateHud()
    return
  }
  // 推箱道具：面前放不了（墙/箱子/越界）时不消耗，避免白白浪费
  if (t === T.CRATE_ITEM) {
    if (!placeCrateItem()) return
    inventory[slot] = null
    updateHud()
    return
  }

  inventory[slot] = null
  updateHud()

  if (t === T.CANNON) fireHeavy()
  else if (t === T.BOMB) placeBomb(false)
  else if (t === T.CROSS_BOMB) placeBomb(true)
  else if (t === T.GRAVITY) gravityField()
  else if (t === T.AMMO) {
    infiniteAmmoTimer = 5
    sfx('ammo')
  } else if (t === T.LASER) fireLaser()
}

// ---------- 输入 ----------

// 暂停菜单：L 打开/关闭
function togglePause() {
  if (!started || dead || transition > 0) return
  paused = !paused
  firing = false
  keys.clear()
  sfx('ui')
  if (pauseScreenEl) {
    if (paused) pauseScreenEl.classList.remove('hidden')
    else pauseScreenEl.classList.add('hidden')
  }
}

function resumeGame() {
  paused = false
  sfx('ui')
  if (pauseScreenEl) pauseScreenEl.classList.add('hidden')
}

if (restartBtn) restartBtn.addEventListener('click', restartRun)
if (resumeBtn) resumeBtn.addEventListener('click', resumeGame)
if (restartRunBtn) restartRunBtn.addEventListener('click', restartRun)
if (menuFromDeathBtn) menuFromDeathBtn.addEventListener('click', backToMenu)
if (menuFromPauseBtn) menuFromPauseBtn.addEventListener('click', backToMenu)

// 端游：点击地图下方的道具格也能使用
for (let i = 0; i < pcSlotEls.length; i++) {
  const btn = pcSlotEls[i]
  if (!btn) continue
  btn.addEventListener('click', () => {
    if (!canControl()) return
    useItem(i)
  })
}

addEventListener('keydown', (e) => {
  if (!started) return
  if (dead || transition > 0) return
  if (e.code === 'KeyL' && !e.repeat) {
    togglePause()
    return
  }
  if (paused) return
  if (e.code === 'KeyW' || e.code === 'KeyS') {
    keys.add(e.code)
    e.preventDefault()
  }
  if (e.code === 'KeyR' && !e.repeat) startReload()
  if (e.code === 'KeyE' && !e.repeat) useItem(0)
  if (e.code === 'KeyD' && !e.repeat) useItem(1)
  if (e.code === 'KeyC' && !e.repeat) useItem(2)
})
addEventListener('keyup', (e) => keys.delete(e.code))
addEventListener('blur', () => {
  keys.clear()
  firing = false
})
// 离开页面时保留累计游玩时间
addEventListener('pagehide', savePlayTime)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') savePlayTime()
})

function setMouseFromEvent(e) {
  const r = canvas.getBoundingClientRect()
  mouse.x = (e.clientX - r.left) * (canvas.width / r.width)
  mouse.y = (e.clientY - r.top) * (canvas.height / r.height)
}

canvas.addEventListener('mousemove', setMouseFromEvent)
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return
  if (!canControl()) return
  setMouseFromEvent(e)
  firing = true
  e.preventDefault()
})
canvas.addEventListener('mouseleave', () => {
  firing = false
})
addEventListener('mouseup', () => {
  firing = false
})

// ---------- 手机端触控 ----------

// 用户第一次操作时启动音频（浏览器要求手势后才能出声）
addEventListener('pointerdown', initAudio)
addEventListener('keydown', initAudio)

function canControl() {
  return started && !dead && !paused && transition <= 0
}

// 触控按钮的轻微震动反馈
function buzz() {
  try {
    if (navigator.vibrate) navigator.vibrate(8)
  } catch {
    /* 忽略 */
  }
}

if (joystickEl) {
  let stickPointer = null
  const knob = joystickKnobEl
  const setStick = (e) => {
    const rect = joystickEl.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const max = rect.width / 2 - 8
    let dx = e.clientX - cx
    let dy = e.clientY - cy
    const len = Math.hypot(dx, dy)
    if (len > max && len > 0) {
      dx = (dx / len) * max
      dy = (dy / len) * max
    }
    touchMove.active = true
    touchMove.used = true
    touchMove.x = dx / max
    touchMove.y = dy / max
    if (len > 4) touchMove.aim = Math.atan2(dy, dx)
    if (knob) knob.style.transform = `translate(${dx}px, ${dy}px)`
  }
  const resetStick = () => {
    stickPointer = null
    touchMove.active = false
    touchMove.x = 0
    touchMove.y = 0
    if (knob) knob.style.transform = 'translate(0px, 0px)'
  }
  joystickEl.addEventListener('pointerdown', (e) => {
    if (!canControl()) return
    stickPointer = e.pointerId
    try {
      joystickEl.setPointerCapture(e.pointerId)
    } catch {
      /* 忽略 */
    }
    setStick(e)
    e.preventDefault()
  })
  joystickEl.addEventListener('pointermove', (e) => {
    if (stickPointer === e.pointerId) setStick(e)
  })
  joystickEl.addEventListener('pointerup', resetStick)
  joystickEl.addEventListener('pointercancel', resetStick)
  joystickEl.addEventListener('lostpointercapture', resetStick)
}

// 右摇杆：按住即开火，拖动控制炮筒方向，松手停止并保持最后朝向
// 若已选中方向类技能，则拖动瞄准、松手释放技能
if (aimStickEl) {
  let aimPointer = null
  const knob = aimKnobEl
  const setAim = (e) => {
    const rect = aimStickEl.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const max = rect.width / 2 - 10
    let dx = e.clientX - cx
    let dy = e.clientY - cy
    const len = Math.hypot(dx, dy)
    if (len > max && len > 0) {
      dx = (dx / len) * max
      dy = (dy / len) * max
    }
    touchAim.active = true
    touchAim.x = dx / max
    touchAim.y = dy / max
    if (len > 8) {
      touchAim.angle = Math.atan2(dy, dx)
      touchAim.used = true
    }
    if (knob) knob.style.transform = `translate(${dx}px, ${dy}px)`
  }
  // 松手释放已选中的技能
  const releaseSkill = () => {
    const slot = armedSlot
    if (slot < 0) return
    const item = inventory[slot]
    if (!item) {
      armedSlot = -1
      updateHud()
      return
    }
    const ang = touchAim.used ? touchAim.angle : player.turret
    player.turret = ang
    if (item === T.DASH) {
      // 闪现：找不到落点就不消耗，保持瞄准状态
      if (!blinkForward(ang)) return
    } else if (item === T.CANNON) fireHeavy(ang)
    else if (item === T.LASER) fireLaser(ang)
    else if (item === T.CRATE_ITEM) {
      // 面前放不了就不消耗，保持瞄准状态
      if (!placeCrateItem(ang)) return
    }
    inventory[slot] = null
    armedSlot = -1
    buzz()
    updateHud()
  }
  const finishAim = (fire) => {
    const shouldFire = fire && canControl()
    aimPointer = null
    touchAim.active = false
    touchAim.x = 0
    touchAim.y = 0
    firing = false
    if (knob) knob.style.transform = 'translate(0px, 0px)'
    if (!shouldFire) return
    if (armedSlot >= 0) {
      // 有选中技能：松手释放技能
      releaseSkill()
    } else {
      // 普通射击：松手打出一发，方向为最后瞄准方向
      player.turret = touchAim.used ? touchAim.angle : player.turret
      tryShootOnce()
    }
  }
  aimStickEl.addEventListener('pointerdown', (e) => {
    if (!canControl()) return
    aimPointer = e.pointerId
    try {
      aimStickEl.setPointerCapture(e.pointerId)
    } catch {
      /* 忽略 */
    }
    setAim(e)
    // 按住只瞄准，不自动开火
    firing = false
    buzz()
    e.preventDefault()
  })
  aimStickEl.addEventListener('pointermove', (e) => {
    if (aimPointer === e.pointerId) setAim(e)
  })
  aimStickEl.addEventListener('pointerup', () => finishAim(true))
  aimStickEl.addEventListener('pointercancel', () => finishAim(false))
  aimStickEl.addEventListener('lostpointercapture', () => finishAim(false))
}
// 换弹 / 道具改为 pointerdown：摇杆按住时也能同时触发
if (reloadBtn) {
  reloadBtn.addEventListener('pointerdown', (e) => {
    if (!canControl()) return
    startReload()
    buzz()
    e.preventDefault()
  })
}
// 手机端暂停键：等同 PC 端 L 键（继续游戏 / 重来）
if (pauseBtn) {
  pauseBtn.addEventListener('pointerdown', (e) => {
    if (dead || transition > 0) return
    buzz()
    togglePause()
    e.preventDefault()
  })
}
for (let i = 0; i < mobileSlotEls.length; i++) {
  const btn = mobileSlotEls[i]
  if (!btn) continue
  // 区分「点按使用」和「左滑丢弃」：记录起点和时间
  let startX = 0, startY = 0, startT = 0, swiped = false
  btn.addEventListener('pointerdown', (e) => {
    startX = e.clientX
    startY = e.clientY
    startT = performance.now()
    swiped = false
  })
  btn.addEventListener('pointermove', (e) => {
    if (!startT) return
    const dx = e.clientX - startX
    const dy = e.clientY - startY
    // 左滑阈值：横向 -18px 且纵向位移不超过横向
    if (!swiped && dx < -18 && Math.abs(dy) < Math.abs(dx)) {
      swiped = true
      if (inventory[i]) {
        inventory[i] = null
        if (armedSlot === i) armedSlot = -1
        burst(player.x, player.y, '#9fb0c2', 6)
        sfx('discard')
        updateHud()
        buzz()
      }
    }
  })
  btn.addEventListener('pointerup', (e) => {
    const dt = performance.now() - startT
    startT = 0
    if (swiped) { e.preventDefault(); return }
    // 短按（< 400ms）才算操作
    if (dt > 400) return
    if (!canControl()) return
    const item = inventory[i]
    if (!item) { e.preventDefault(); return }
    buzz()
    if (DIRECTIONAL_ITEMS.has(item)) {
      // 方向类技能：选中 / 取消选中，等待右摇杆瞄准后松手释放
      armedSlot = armedSlot === i ? -1 : i
      sfx('ui')
      updateHud()
    } else {
      useItem(i)
    }
    e.preventDefault()
  })
}

// ---------- 碰撞 ----------

function hitsSolid(cx, cy, r) {
  const x0 = Math.floor((cx - r) / TILE)
  const x1 = Math.floor((cx + r) / TILE)
  const y0 = Math.floor((cy - r) / TILE)
  const y1 = Math.floor((cy + r) / TILE)

  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return true
      const tile = map.tiles[ty * map.w + tx]
      if (!SOLID.has(tile)) continue
      if (tile === T.DOOR && doorOpen) continue

      // 圆和格子的最近点距离
      const nx = Math.max(tx * TILE, Math.min(cx, (tx + 1) * TILE))
      const ny = Math.max(ty * TILE, Math.min(cy, (ty + 1) * TILE))
      const dx = cx - nx
      const dy = cy - ny
      if (dx * dx + dy * dy < r * r) return true
    }
  }
  return false
}

// 圆是否压到推箱，返回推箱所在格子
function crateAt(cx, cy, r) {
  const x0 = Math.floor((cx - r) / TILE)
  const x1 = Math.floor((cx + r) / TILE)
  const y0 = Math.floor((cy - r) / TILE)
  const y1 = Math.floor((cy + r) / TILE)

  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) continue
      if (map.tiles[ty * map.w + tx] !== T.CRATE) continue
      const nx = Math.max(tx * TILE, Math.min(cx, (tx + 1) * TILE))
      const ny = Math.max(ty * TILE, Math.min(cy, (ty + 1) * TILE))
      const dx = cx - nx
      const dy = cy - ny
      if (dx * dx + dy * dy < r * r) return ty * map.w + tx
    }
  }
  return -1
}

// 把推箱沿 (sx, sy) 方向推一格：推进坑里就把坑填平
function pushCrate(idx, sx, sy) {
  if (!sx && !sy) return false
  const cx = idx % map.w
  const cy = (idx / map.w) | 0
  const tx = cx + sx
  const ty = cy + sy
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return false

  const ti = ty * map.w + tx
  if (ti === map.goal) return false
  const t = map.tiles[ti]

  if (t === T.PIT) {
    // 推箱掉进坑里，把坑填平
    map.tiles[ti] = T.FLOOR
    map.tiles[idx] = T.FLOOR
    burst(tx * TILE + TILE / 2, ty * TILE + TILE / 2, '#8b6a3f', 12)
    sfx('push')
    return true
  }
  // 机关开关不阻挡推箱
  if (t !== T.FLOOR && t !== T.SWITCH) return false

  map.tiles[ti] = T.CRATE
  map.tiles[idx] = T.FLOOR
  sfx('push')
  return true
}

// 分轴移动：撞到推箱时先尝试推它
function moveAxis(dx, dy) {
  if (!dx && !dy) return
  const nx = player.x + dx
  const ny = player.y + dy
  const crate = crateAt(nx, ny, player.radius)
  if (crate >= 0 && !pushCrate(crate, Math.sign(dx), Math.sign(dy))) return
  if (!hitsSolid(nx, ny, player.radius)) {
    player.x = nx
    player.y = ny
  }
}

function inPit() {
  const tx = Math.floor(player.x / TILE)
  const ty = Math.floor(player.y / TILE)
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return false
  return map.tiles[ty * map.w + tx] === T.PIT
}

// ---------- 射击 ----------

function shoot() {
  const a = player.turret
  bullets.push({
    x: player.x + Math.cos(a) * 23,
    y: player.y + Math.sin(a) * 23,
    vx: Math.cos(a) * BULLET_SPEED,
    vy: Math.sin(a) * BULLET_SPEED,
    traveled: 0,
  })
  muzzleFlash = 0.06
  sfx('shoot')
}

// 发射一发（含弹夹与自动换弹处理），返回是否成功射出
function tryShootOnce() {
  const canShoot = infiniteAmmoTimer > 0 || (!reloading && ammo > 0)
  if (!canShoot) {
    if (!reloading && ammo === 0) {
      sfx('empty')
      startReload()
    }
    return false
  }
  shoot()
  fireCd = FIRE_INTERVAL
  if (infiniteAmmoTimer > 0) {
    updateHud()
  } else {
    ammo--
    if (ammo === 0) startReload()
    else updateHud()
  }
  return true
}

// 子弹命中的格子：返回类型和下标，空/坑不挡子弹
function bulletHit(x, y) {
  const tx = Math.floor(x / TILE)
  const ty = Math.floor(y / TILE)
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return { type: 'edge' }
  const i = ty * map.w + tx
  const t = map.tiles[i]
  if (t === T.WALL) return { type: 'wall', i }
  if (t === T.BOX) return { type: 'box', i }
  if (t === T.CRATE) return { type: 'crate', i }
  if (t === T.DOOR && !doorOpen) return { type: 'door', i }
  return null
}

function burst(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2
    const sp = 40 + Math.random() * 120
    const life = 0.25 + Math.random() * 0.25
    particles.push({
      x,
      y,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      life,
      maxLife: life,
      color,
      size: 1.5 + Math.random() * 2,
    })
  }
}

function updateBullets(dt) {
  for (let k = bullets.length - 1; k >= 0; k--) {
    const b = bullets[k]
    const speed = Math.hypot(b.vx, b.vy) || BULLET_SPEED
    const dist = speed * dt
    const steps = Math.max(1, Math.ceil(dist / 8))
    let gone = false

    for (let s = 0; s < steps; s++) {
      const stepLen = dist / steps
      b.x += (b.vx * dt) / steps
      b.y += (b.vy * dt) / steps
      if (!b.heavy) {
        b.traveled += stepLen
        if (b.traveled > playerRange()) {
          gone = true
          break
        }
      }
      const hit = bulletHit(b.x, b.y)
      if (!hit) {
        const foe = enemies.find((e) => Math.hypot(b.x - e.x, b.y - e.y) < e.radius + 3)
        if (foe) {
          damageEnemy(foe, b.heavy ? 5 : 1)
          burst(b.x, b.y, foe.type === 'boss' ? '#e06a9a' : '#e07a7a', 6)
          gone = true
          break
        }
        continue
      }

      // 重炮：直接摧毁门、推箱、墙和可打碎的箱子
      if (b.heavy) {
        if (hit.i !== undefined) {
          map.tiles[hit.i] = T.FLOOR
          burst(b.x, b.y, '#ffcf8a', 12)
          sfx('heavyHit')
        }
        gone = true
        break
      }

      if (hit.type === 'box') {
        map.tiles[hit.i] = T.FLOOR
        burst(b.x, b.y, '#c08a4a', 10)
        sfx('impactBox')
      } else if (hit.type === 'wall' || hit.type === 'door' || hit.type === 'crate') {
        burst(b.x, b.y, '#9aa8bb', 5)
        sfx('impact')
      }
      gone = true
      break
    }
    if (gone) bullets.splice(k, 1)
  }
}

function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i]
    p.life -= dt
    if (p.life <= 0) {
      particles.splice(i, 1)
      continue
    }
    p.x += p.vx * dt
    p.y += p.vy * dt
    p.vx *= 1 - 4 * dt
    p.vy *= 1 - 4 * dt
  }
}

// ---------- 敌人 ----------

function tileCenterOf(i) {
  return {
    x: ((i % map.w) + 0.5) * TILE,
    y: ((i / map.w | 0) + 0.5) * TILE,
  }
}

function makeEnemy(type, i, roomData) {
  const { x, y } = tileCenterOf(i)
  const base = {
    x,
    y,
    room: roomData ? roomData.room : null,
    roomTiles: roomData ? roomData.tiles : [],
    wanderCd: Math.random() * 1.2,
    wx: null,
    wy: null,
  }
  if (type === 'boss') {
    return {
      ...base, type, radius: 22, hp: BOSS_HP, maxHp: BOSS_HP, speed: 0,
      hitFlash: 0, alert: false, laserState: 'idle', laserTimer: 0, laserAngle: 0,
      fireCd: 1.2, pitCd: 2.5,
    }
  }
  if (type === 'ranged') {
    return {
      ...base, type, radius: 12, hp: ENEMY_HP, maxHp: ENEMY_HP, speed: RANGED_SPEED,
      hitFlash: 0, fireCd: 0.8 + Math.random(),
    }
  }
  return {
    ...base, type: 'melee', radius: 12, hp: ENEMY_HP, maxHp: ENEMY_HP, speed: MELEE_SPEED,
    hitFlash: 0,
  }
}

function collectRoomTiles(room) {
  const out = []
  for (let y = room.y; y < room.y + room.h; y++) {
    for (let x = room.x; x < room.x + room.w; x++) {
      const i = y * map.w + x
      if (map.tiles[i] === T.FLOOR) out.push(i)
    }
  }
  return out
}

function spawnEnemies() {
  enemies = []
  enemyBullets = []

  const isBossLevel = level % 5 === 0
  const sx = map.start % map.w
  const sy = (map.start / map.w) | 0

  // 每个房间单独收集地板格：小怪只会在自己出生的房间里活动
  const roomList = map.rooms && map.rooms.length
    ? map.rooms
    : [{ x: 0, y: 0, w: map.w, h: map.h }]

  // 玩家出生所在的房间不刷新怪物
  const startRoom = roomList.find(
    (room) => sx >= room.x && sx < room.x + room.w && sy >= room.y && sy < room.y + room.h
  )
  const safeRooms = roomList.filter((room) => room !== startRoom)
  // 只有一个房间（如兜底地图）时不做排除，避免完全没有敌人
  const roomData = (safeRooms.length ? safeRooms : roomList)
    .map((room) => {
      const tiles = collectRoomTiles(room).filter((i) => {
        if (i === map.start || i === map.goal) return false
        const x = i % map.w
        const y = (i / map.w) | 0
        if (Math.hypot(x - sx, y - sy) < 4) return false
        return canReach(i, true)
      })
      return { room, tiles }
    })
    .filter((r) => r.tiles.length)

  const used = new Set()
  const spawnInRoom = (type) => {
    const options = roomData
      .map((d) => ({ d, free: d.tiles.filter((i) => !used.has(i)) }))
      .filter((o) => o.free.length)
    if (!options.length) return
    const pick = options[Math.floor(Math.random() * options.length)]
    const i = pick.free[Math.floor(Math.random() * pick.free.length)]
    used.add(i)
    enemies.push(makeEnemy(type, i, pick.d))
  }

  let meleeCount = Math.min(1 + Math.floor(level / 2), 4)
  let rangedCount = level >= 2 ? Math.min(Math.floor(level / 2), 3) : 0
  if (isBossLevel) {
    meleeCount = 2
    rangedCount = 1
  }

  for (let n = 0; n < meleeCount; n++) spawnInRoom('melee')
  for (let n = 0; n < rangedCount; n++) spawnInRoom('ranged')

  if (isBossLevel) {
    // BOSS 放在离起点最远、可达的地板格（本身不移动）
    let best = -1
    let bestD = -1
    let bestRoom = null
    for (const d of roomData) {
      for (const i of d.tiles) {
        if (used.has(i)) continue
        const dist = Math.hypot((i % map.w) - sx, ((i / map.w) | 0) - sy)
        if (dist > bestD) {
          bestD = dist
          best = i
          bestRoom = d
        }
      }
    }
    if (best >= 0) {
      used.add(best)
      enemies.push(makeEnemy('boss', best, bestRoom))
    }
  }
}

// 玩家是否在敌人出生的房间里
function playerInEnemyRoom(e) {
  if (!e.room) return true
  const x = Math.floor(player.x / TILE)
  const y = Math.floor(player.y / TILE)
  return x >= e.room.x && x < e.room.x + e.room.w &&
    y >= e.room.y && y < e.room.y + e.room.h
}

// 敌人不会走进墙、箱子、推箱、坑和关着的门
function enemyHitsSolid(cx, cy, r) {
  const x0 = Math.floor((cx - r) / TILE)
  const x1 = Math.floor((cx + r) / TILE)
  const y0 = Math.floor((cy - r) / TILE)
  const y1 = Math.floor((cy + r) / TILE)

  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return true
      const tile = map.tiles[ty * map.w + tx]
      const solid = tile === T.WALL || tile === T.BOX || tile === T.CRATE || tile === T.PIT ||
        (tile === T.DOOR && !doorOpen)
      if (!solid) continue
      const nx = Math.max(tx * TILE, Math.min(cx, (tx + 1) * TILE))
      const ny = Math.max(ty * TILE, Math.min(cy, (ty + 1) * TILE))
      const dx = cx - nx
      const dy = cy - ny
      if (dx * dx + dy * dy < r * r) return true
    }
  }
  return false
}

function moveEnemyAxis(e, dx, dy) {
  const r = e.radius
  let nx = e.x + dx
  let ny = e.y + dy
  // 活动范围限制在出生房间内
  if (e.room) {
    nx = Math.max(e.room.x * TILE + r, Math.min((e.room.x + e.room.w) * TILE - r, nx))
    ny = Math.max(e.room.y * TILE + r, Math.min((e.room.y + e.room.h) * TILE - r, ny))
  }
  if (!enemyHitsSolid(nx, ny, r)) {
    e.x = nx
    e.y = ny
  }
}

function moveEnemyToward(e, tx, ty, speed, dt) {
  const dx = tx - e.x
  const dy = ty - e.y
  const len = Math.hypot(dx, dy)
  if (len < 2) return
  const step = Math.min(speed * dt, len)
  moveEnemyAxis(e, (dx / len) * step, 0)
  moveEnemyAxis(e, 0, (dy / len) * step)
}

// 玩家不在房间里时，在房间内随机游荡
function wanderStep(e, dt) {
  e.wanderCd -= dt
  if (e.wanderCd <= 0 || e.wx === null) {
    e.wanderCd = 1.2 + Math.random() * 1.8
    for (let n = 0; n < 8 && e.roomTiles.length; n++) {
      const i = e.roomTiles[Math.floor(Math.random() * e.roomTiles.length)]
      if (map.tiles[i] !== T.FLOOR) continue
      const c = tileCenterOf(i)
      e.wx = c.x
      e.wy = c.y
      break
    }
  }
  if (e.wx !== null) moveEnemyToward(e, e.wx, e.wy, e.speed * 0.45, dt)
}

function updateMelee(e, dt) {
  if (playerInEnemyRoom(e)) {
    moveEnemyToward(e, player.x, player.y, e.speed, dt)
  } else {
    wanderStep(e, dt)
  }
}

function updateRanged(e, dt) {
  const dist = Math.hypot(player.x - e.x, player.y - e.y)
  const los = hasLineOfSight(e.x, e.y, player.x, player.y)
  e.fireCd -= dt

  if (playerInEnemyRoom(e)) {
    if (dist > RANGED_RANGE || !los) moveEnemyToward(e, player.x, player.y, e.speed, dt)
  } else {
    wanderStep(e, dt)
  }

  if (dist <= RANGED_RANGE && los && e.fireCd <= 0) {
    e.fireCd = 1.6
    fireEnemyBullet(e)
  }
}

function hasLineOfSight(x1, y1, x2, y2) {
  const dist = Math.hypot(x2 - x1, y2 - y1)
  const steps = Math.ceil(dist / 8)
  for (let s = 1; s < steps; s++) {
    const t = s / steps
    const x = x1 + (x2 - x1) * t
    const y = y1 + (y2 - y1) * t
    const tx = Math.floor(x / TILE)
    const ty = Math.floor(y / TILE)
    if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return false
    const tile = map.tiles[ty * map.w + tx]
    if (tile === T.WALL || tile === T.BOX || tile === T.CRATE) return false
    if (tile === T.DOOR && !doorOpen) return false
  }
  return true
}

function fireEnemyBullet(e) {
  sfx('enemyshot')
  const a = Math.atan2(player.y - e.y, player.x - e.x)
  enemyBullets.push({
    x: e.x + Math.cos(a) * 14,
    y: e.y + Math.sin(a) * 14,
    vx: Math.cos(a) * 260,
    vy: Math.sin(a) * 260,
  })
}

function updateEnemyBullets(dt) {
  for (let k = enemyBullets.length - 1; k >= 0; k--) {
    const b = enemyBullets[k]
    const dist = 260 * dt
    const steps = Math.max(1, Math.ceil(dist / 8))
    let dead = false

    for (let s = 0; s < steps; s++) {
      b.x += (b.vx * dt) / steps
      b.y += (b.vy * dt) / steps

      const tx = Math.floor(b.x / TILE)
      const ty = Math.floor(b.y / TILE)
      if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) {
        dead = true
        break
      }
      const tile = map.tiles[ty * map.w + tx]
      if (tile === T.WALL || tile === T.BOX || tile === T.CRATE || (tile === T.DOOR && !doorOpen)) {
        burst(b.x, b.y, '#b98bd8', 4)
        dead = true
        break
      }
      if (Math.hypot(b.x - player.x, b.y - player.y) < player.radius + 3) {
        damagePlayer(1)
        dead = true
        break
      }
    }
    if (dead) enemyBullets.splice(k, 1)
    if (diedThisFrame) return
  }
}

function damagePlayer(n = 1) {
  if (invuln > 0 || diedThisFrame) return
  hp -= n
  sfx('hurt')
  invuln = 0.8
  playerHitFlash = 0.35
  burst(player.x, player.y, '#ff6b6b', 8)
  updateHud()
  if (hp <= 0) die()
}

// BOSS 激光判定：无视墙壁，只看是否在光束线上
function laserHitCheck(e) {
  const dx = player.x - e.x
  const dy = player.y - e.y
  const proj = dx * Math.cos(e.laserAngle) + dy * Math.sin(e.laserAngle)
  if (proj <= 0) return
  const perp = Math.abs(-dx * Math.sin(e.laserAngle) + dy * Math.cos(e.laserAngle))
  if (perp < player.radius + 6) damagePlayer(1)
}

function spawnBossPits(n) {
  const candidates = []
  for (let i = 0; i < map.tiles.length; i++) {
    if (map.tiles[i] !== T.FLOOR) continue
    if (i === map.start || i === map.goal) continue
    const c = tileCenterOf(i)
    if (Math.hypot(c.x - player.x, c.y - player.y) < TILE * 2) continue
    if (enemies.some((e) => Math.hypot(c.x - e.x, c.y - e.y) < TILE * 1.2)) continue
    candidates.push(i)
  }

  for (let k = 0; k < n && candidates.length; k++) {
    const at = Math.floor(Math.random() * candidates.length)
    const i = candidates.splice(at, 1)[0]
    map.tiles[i] = T.PIT
    // 别把通往终点的路彻底封死
    if (!canReach(map.goal, doorOpen)) {
      map.tiles[i] = T.FLOOR
    } else {
      const c = tileCenterOf(i)
      burst(c.x, c.y, '#5a4a3a', 10)
    }
  }
}

function updateBoss(e, dt) {
  const dx = player.x - e.x
  const dy = player.y - e.y
  const dist = Math.hypot(dx, dy)

  if (!e.alert) {
    if (dist <= BOSS_ALERT_RANGE) {
      e.alert = true
      e.fireCd = 1.2
      e.pitCd = 2.5
    }
    return
  }

  if (e.laserState === 'idle') {
    e.fireCd -= dt
    if (e.fireCd <= 0) {
      e.laserState = 'charge'
      e.laserTimer = 0.8
      sfx('bosscharge')
      // 激光落位：蓄力开始时就锁定方向，之后不再跟踪
      e.laserAngle = Math.atan2(dy, dx)
    }
  } else if (e.laserState === 'charge') {
    e.laserTimer -= dt
    if (e.laserTimer <= 0) {
      e.laserState = 'fire'
      e.laserTimer = 0.25
      sfx('bosslaser')
      laserHitCheck(e)
    }
  } else {
    e.laserTimer -= dt
    if (e.laserTimer <= 0) {
      e.laserState = 'idle'
      e.fireCd = 2.2
    }
  }

  e.pitCd -= dt
  if (e.pitCd <= 0) {
    e.pitCd = 3.5
    spawnBossPits(2)
  }
}

function updateEnemies(dt) {
  for (const e of enemies) {
    e.hitFlash = Math.max(0, e.hitFlash - dt)

    if (e.type === 'melee') {
      updateMelee(e, dt)
    } else if (e.type === 'ranged') {
      updateRanged(e, dt)
    } else {
      updateBoss(e, dt)
      if (diedThisFrame) return
    }
  }

  // 近战怪与玩家重叠超过一半：直接死亡
  for (const e of enemies) {
    if (e.type !== 'melee') continue
    const d = Math.hypot(e.x - player.x, e.y - player.y)
    const overlap = (player.radius + e.radius - d) / (2 * Math.min(player.radius, e.radius))
    if (overlap > 0.5) {
      die()
      return
    }
  }
}

// ---------- 更新 ----------

// 过关过场：先渐黑、停一下，再渐显进入下一关
function startTransition() {
  transition = TRANSITION_TIME
  transitionAdvanced = false
  paused = false
  sfx('level')
  if (pauseScreenEl) pauseScreenEl.classList.add('hidden')
  firing = false
  bullets = []
  enemyBullets = []
}

function update(dt) {
  diedThisFrame = false

  // 主界面期间不推进游戏逻辑
  if (!started) return

  if (transition > 0) {
    transition -= dt
    // 黑屏到一半时先生成下一关，剩下的时间用来渐显
    if (!transitionAdvanced && transition <= TRANSITION_FADE_OUT) {
      transitionAdvanced = true
      level++
      runRecord = Math.max(runRecord, level)
      if (level > bestLevel) {
        bestLevel = level
        bestTime = totalTime
        saveBest(bestLevel)
        saveBestTime(bestTime)
      } else if (level === bestLevel && (bestTime === null || totalTime < bestTime)) {
        // 同样是最高纪录，用时更短则刷新
        bestTime = totalTime
        saveBestTime(bestTime)
      }
      newLevel()
    }
    if (transition <= 0) {
      transition = 0
      transitionAdvanced = false
    }
    return
  }

  if (dead || paused) return

  // 计时器：只在正常游玩时累加
  levelTime += dt
  totalTime += dt
  totalPlayTime += dt
  playSaveAcc += dt
  if (playSaveAcc >= 5) {
    playSaveAcc = 0
    savePlayTime()
  }
  updateTimerHud()

  invuln = Math.max(0, invuln - dt)
  playerHitFlash = Math.max(0, playerHitFlash - dt)

  // 道具持续效果
  if (infiniteAmmoTimer > 0) {
    infiniteAmmoTimer = Math.max(0, infiniteAmmoTimer - dt)
    updateHud()
  }
  if (slowTimer > 0) slowTimer = Math.max(0, slowTimer - dt)
  for (let k = bombs.length - 1; k >= 0; k--) {
    bombs[k].timer -= dt
    if (bombs[k].timer <= 0) {
      explodeBomb(bombs[k])
      bombs.splice(k, 1)
    }
  }
  for (let k = explosions.length - 1; k >= 0; k--) {
    explosions[k].timer -= dt
    if (explosions[k].timer <= 0) explosions.splice(k, 1)
  }
  if (laserBeam) {
    laserBeam.timer -= dt
    if (laserBeam.timer <= 0) laserBeam = null
  }

  // 手机摇杆直接控制瞄准，松手保持最后朝向；桌面端继续用鼠标
  const stickMag = Math.hypot(touchMove.x, touchMove.y)
  const useStick = touchMove.active && stickMag > 0.12
  if (touchMove.used) {
    player.angle = touchMove.aim
  } else {
    const target = Math.atan2(mouse.y - player.y, mouse.x - player.x)
    let diff = (target - player.angle + Math.PI) % (Math.PI * 2)
    if (diff < 0) diff += Math.PI * 2
    diff -= Math.PI
    player.angle += diff * Math.min(1, 12 * dt)
  }

  // 炮筒方向：右摇杆独立控制；还没用过时跟随车体
  player.turret = touchAim.used ? touchAim.angle : player.angle

  const dir = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0)
  if (useStick && stickMag > 0.1) {
    const speed = player.speed * (slowTimer > 0 ? 0.2 : 1) * Math.min(1, stickMag)
    const step = speed * dt
    moveAxis(Math.cos(player.angle) * step, 0)
    moveAxis(0, Math.sin(player.angle) * step)
  } else if (dir) {
    const speed = player.speed * (slowTimer > 0 ? 0.2 : 1)
    const step = speed * dir * dt
    // 分轴移动，贴墙时可以沿墙滑动；撞到推箱会尝试推动
    moveAxis(Math.cos(player.angle) * step, 0)
    moveAxis(0, Math.sin(player.angle) * step)
  }

  pickupItem()

  // 车体中心掉进坑里：死亡，进度清零
  if (inPit()) {
    die()
    return
  }

  // 换弹：1.5 秒读条，读条期间不能射击
  if (reloading) {
    reloadTimer -= dt
    if (reloadTimer <= 0) {
      reloading = false
      ammo = magSize()
      sfx('reloadDone')
      updateHud()
    } else {
      updateHud()
    }
  }

  // 射击：弹夹打空后自动换弹；弹夹道具期间无限子弹
  fireCd -= dt
  muzzleFlash = Math.max(0, muzzleFlash - dt)
  if (firing && fireCd <= 0) tryShootOnce()

  updateBullets(dt)
  updateEnemyBullets(dt)
  updateParticles(dt)
  if (diedThisFrame) return

  updateEnemies(dt)
  if (diedThisFrame) return

  // 碰到机关开关：打开本关所有的门
  if (!doorOpen) {
    for (const s of switches) {
      if (Math.hypot(player.x - s.x, player.y - s.y) < TILE * 0.5) {
        doorOpen = true
        sfx('door')
        break
      }
    }
  }

  // 走进终点：2 秒黑屏过场，然后自动进入下一关
  if (Math.hypot(player.x - goalPos.x, player.y - goalPos.y) < TILE * 0.45) {
    startTransition()
  }
}

// ---------- 绘制 ----------

function pathRoundRect(x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function drawTile(t, x, y, time) {
  const px = x * TILE
  const py = y * TILE

  if (t === T.WALL) {
    ctx.fillStyle = '#3f4959'
    ctx.fillRect(px, py, TILE, TILE)
    ctx.strokeStyle = '#333c49'
    ctx.lineWidth = 2
    ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2)
    return
  }

  // 地面底色
  ctx.fillStyle = (x + y) % 2 ? '#252c37' : '#232a34'
  ctx.fillRect(px, py, TILE, TILE)

  if (t === T.BOX) {
    const m = 4
    ctx.fillStyle = '#a8763f'
    ctx.fillRect(px + m, py + m, TILE - m * 2, TILE - m * 2)
    ctx.strokeStyle = '#7b5226'
    ctx.lineWidth = 2
    ctx.strokeRect(px + m + 1, py + m + 1, TILE - m * 2 - 2, TILE - m * 2 - 2)
    ctx.strokeStyle = '#8a5f2d'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(px + m + 5, py + m + 5)
    ctx.lineTo(px + TILE - m - 5, py + TILE - m - 5)
    ctx.moveTo(px + TILE - m - 5, py + m + 5)
    ctx.lineTo(px + m + 5, py + TILE - m - 5)
    ctx.stroke()
  } else if (t === T.CRATE) {
    const m = 4
    ctx.fillStyle = '#6e7f96'
    ctx.fillRect(px + m, py + m, TILE - m * 2, TILE - m * 2)
    ctx.strokeStyle = '#46566b'
    ctx.lineWidth = 2
    ctx.strokeRect(px + m + 1, py + m + 1, TILE - m * 2 - 2, TILE - m * 2 - 2)
    ctx.strokeStyle = '#8497ad'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(px + m + 3, py + TILE / 2 - 4)
    ctx.lineTo(px + TILE - m - 3, py + TILE / 2 - 4)
    ctx.moveTo(px + m + 3, py + TILE / 2 + 4)
    ctx.lineTo(px + TILE - m - 3, py + TILE / 2 + 4)
    ctx.stroke()
  } else if (ITEM_STYLE[t]) {
    const def = ITEM_STYLE[t]
    const m = 5
    ctx.fillStyle = def.bg
    ctx.fillRect(px + m, py + m, TILE - m * 2, TILE - m * 2)
    ctx.strokeStyle = def.fg
    ctx.lineWidth = 1.5
    ctx.strokeRect(px + m + 1, py + m + 1, TILE - m * 2 - 2, TILE - m * 2 - 2)
    ctx.fillStyle = def.fg
    ctx.font = 'bold 13px "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(def.glyph, px + TILE / 2, py + TILE / 2 + 1)
  } else if (t === T.PIT) {
    ctx.fillStyle = '#10131a'
    ctx.beginPath()
    ctx.arc(px + TILE / 2, py + TILE / 2, 11, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#080a0e'
    ctx.lineWidth = 2
    ctx.stroke()
  } else if (t === T.SWITCH) {
    const pulse = 0.5 + 0.5 * Math.sin(time / 300)
    ctx.beginPath()
    ctx.arc(px + TILE / 2, py + TILE / 2, 10, 0, Math.PI * 2)
    ctx.fillStyle = doorOpen ? '#1e6b46' : '#1d5f63'
    ctx.fill()
    ctx.strokeStyle = doorOpen
      ? 'rgba(120, 240, 150, 0.9)'
      : `rgba(67, 214, 201, ${0.55 + 0.45 * pulse})`
    ctx.lineWidth = 2
    ctx.stroke()
  } else if (t === T.DOOR) {
    if (doorOpen) {
      // 开着的门：只留左右两根门柱
      ctx.fillStyle = '#3a4453'
      ctx.fillRect(px, py + 2, 5, TILE - 4)
      ctx.fillRect(px + TILE - 5, py + 2, 5, TILE - 4)
      ctx.strokeStyle = 'rgba(67, 214, 201, 0.45)'
      ctx.lineWidth = 1.5
      ctx.strokeRect(px + 1.5, py + 1.5, TILE - 3, TILE - 3)
      return
    }
    const m = 2
    ctx.fillStyle = '#b8514b'
    ctx.fillRect(px + m, py + m, TILE - m * 2, TILE - m * 2)
    ctx.strokeStyle = '#7e332f'
    ctx.lineWidth = 2
    ctx.strokeRect(px + m + 1, py + m + 1, TILE - m * 2 - 2, TILE - m * 2 - 2)
    ctx.beginPath()
    for (let i = 1; i <= 3; i++) {
      const lx = px + m + ((TILE - m * 2) / 4) * i
      ctx.moveTo(lx, py + m + 4)
      ctx.lineTo(lx, py + TILE - m - 4)
    }
    ctx.stroke()
  }
}

function drawTank() {
  const p = player
  const pal = tankPalette()

  // 车体（跟随移动方向）
  ctx.save()
  ctx.translate(p.x, p.y)
  ctx.rotate(p.angle)

  // 履带
  ctx.fillStyle = '#2b3138'
  pathRoundRect(-14, -12, 28, 7, 3)
  ctx.fill()
  pathRoundRect(-14, 5, 28, 7, 3)
  ctx.fill()

  // 车体
  ctx.fillStyle = pal.body
  ctx.strokeStyle = pal.stroke
  ctx.lineWidth = 1.5
  pathRoundRect(-13, -8, 26, 16, 4)
  ctx.fill()
  ctx.stroke()
  ctx.restore()

  // 炮塔 + 炮管（独立朝向，跟随瞄准方向）
  ctx.save()
  ctx.translate(p.x, p.y)
  ctx.rotate(p.turret)

  // 炮管
  ctx.fillStyle = pal.barrel
  ctx.strokeStyle = pal.stroke
  ctx.lineWidth = 1.5
  pathRoundRect(6, -3, 17, 6, 2)
  ctx.fill()
  ctx.stroke()

  // 炮塔
  ctx.beginPath()
  ctx.arc(0, 0, 7, 0, Math.PI * 2)
  ctx.fillStyle = pal.turret
  ctx.fill()
  ctx.strokeStyle = pal.stroke
  ctx.lineWidth = 1.5
  ctx.stroke()

  // 开火闪光
  if (muzzleFlash > 0) {
    ctx.beginPath()
    ctx.arc(23, 0, 6, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(255, 220, 140, ${muzzleFlash / 0.06})`
    ctx.fill()
  }

  ctx.restore()
}

function drawShots() {
  for (const b of bullets) {
    ctx.strokeStyle = b.heavy ? 'rgba(255, 170, 90, 0.95)' : 'rgba(255, 210, 120, 0.85)'
    ctx.lineWidth = b.heavy ? 6 : 3
    ctx.beginPath()
    ctx.moveTo(b.x - b.vx * 0.014, b.y - b.vy * 0.014)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
    ctx.fillStyle = b.heavy ? '#ffd9a0' : '#ffe8ad'
    ctx.beginPath()
    ctx.arc(b.x, b.y, b.heavy ? 4.5 : 2.6, 0, Math.PI * 2)
    ctx.fill()
  }
  for (const p of particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.maxLife)
    ctx.fillStyle = p.color
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size)
  }
  ctx.globalAlpha = 1
}

function drawEnemyShots() {
  for (const b of enemyBullets) {
    ctx.strokeStyle = 'rgba(201, 140, 255, 0.9)'
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(b.x - b.vx * 0.012, b.y - b.vy * 0.012)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
    ctx.fillStyle = '#e2c4ff'
    ctx.beginPath()
    ctx.arc(b.x, b.y, 2.6, 0, Math.PI * 2)
    ctx.fill()
  }
}

// 待爆炸的炸弹
function drawBombs(time) {
  for (const b of bombs) {
    const pulse = 0.5 + 0.5 * Math.sin(time / 90)
    ctx.fillStyle = '#2a2020'
    ctx.beginPath()
    ctx.arc(b.x, b.y, 9 + pulse * 2, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = `rgba(255, 120, 90, ${0.55 + 0.45 * pulse})`
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = '#ffb08a'
    ctx.font = 'bold 11px "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(b.cross ? '十' : '炸', b.x, b.y + 1)
    ctx.fillStyle = '#ffd0b0'
    ctx.font = '10px Consolas, monospace'
    ctx.fillText(Math.max(0, b.timer).toFixed(1), b.x, b.y - 20)
  }
}

// 炸弹爆炸范围预览（3×3 橙色 / 十字 红色）
function drawBombRanges(time) {
  if (!bombs.length) return
  const pulse = 0.5 + 0.5 * Math.sin(time / 120)
  for (const b of bombs) {
    const cells = bombCells(b.cx, b.cy, b.cross)
    const color = b.cross ? '255, 90, 90' : '255, 180, 90'
    ctx.save()
    ctx.fillStyle = `rgba(${color}, ${0.1 + 0.08 * pulse})`
    ctx.strokeStyle = `rgba(${color}, ${0.45 + 0.25 * pulse})`
    ctx.lineWidth = 1.5
    for (const i of cells) {
      const x = (i % map.w) * TILE
      const y = ((i / map.w) | 0) * TILE
      ctx.fillRect(x + 1, y + 1, TILE - 2, TILE - 2)
      ctx.strokeRect(x + 1.5, y + 1.5, TILE - 3, TILE - 3)
    }
    ctx.restore()
  }
}

// 爆炸瞬间的覆盖效果
function drawExplosions() {
  for (const ex of explosions) {
    const t = Math.max(0, ex.timer / ex.maxTimer)
    const p = 1 - t
    const color = ex.cross ? '255, 80, 80' : '255, 160, 70'
    ctx.save()
    ctx.fillStyle = `rgba(${color}, ${0.55 * t})`
    for (const i of ex.cells) {
      const x = (i % map.w) * TILE
      const y = ((i / map.w) | 0) * TILE
      ctx.fillRect(x, y, TILE, TILE)
    }
    ctx.globalAlpha = t
    ctx.lineWidth = 3 * t + 1
    ctx.strokeStyle = ex.cross ? '#ff9090' : '#ffd19a'
    ctx.beginPath()
    ctx.arc(ex.x, ex.y, 8 + p * 46, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }
}

// 玩家激光（穿墙）
function drawLaserBeam() {
  if (!laserBeam) return
  const a = laserBeam.angle
  const ex = player.x + Math.cos(a) * 2200
  const ey = player.y + Math.sin(a) * 2200
  ctx.save()
  ctx.globalAlpha = Math.min(1, laserBeam.timer / 0.35)
  ctx.strokeStyle = 'rgba(255, 80, 110, 0.95)'
  ctx.lineWidth = 7
  ctx.beginPath()
  ctx.moveTo(player.x, player.y)
  ctx.lineTo(ex, ey)
  ctx.stroke()
  ctx.strokeStyle = 'rgba(255, 220, 235, 1)'
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.restore()
}

function drawEnemies(time) {
  for (const e of enemies) {
    ctx.save()
    ctx.translate(e.x, e.y)

    if (e.type === 'melee') {
      // 近战：旋转的红色尖刺
      ctx.rotate(time / 700)
      ctx.fillStyle = e.hitFlash > 0 ? '#ffd9d9' : '#c95050'
      ctx.beginPath()
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI * 2 * i) / 6
        ctx.lineTo(Math.cos(a) * 13, Math.sin(a) * 13)
        ctx.lineTo(Math.cos(a + Math.PI / 6) * 8, Math.sin(a + Math.PI / 6) * 8)
      }
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = '#3b1515'
      ctx.beginPath()
      ctx.arc(0, 0, 4, 0, Math.PI * 2)
      ctx.fill()
    } else if (e.type === 'ranged') {
      // 远程：紫色炮台，炮管朝向玩家
      const a = Math.atan2(player.y - e.y, player.x - e.x)
      ctx.save()
      ctx.rotate(a)
      ctx.fillStyle = '#5b4a72'
      pathRoundRect(4, -3, 14, 6, 2)
      ctx.fill()
      ctx.restore()
      ctx.fillStyle = e.hitFlash > 0 ? '#ecd6ff' : '#9b6bd6'
      ctx.beginPath()
      ctx.arc(0, 0, 11, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#3a2a52'
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.fillStyle = '#f3e6ff'
      ctx.beginPath()
      ctx.arc(0, 0, 3.5, 0, Math.PI * 2)
      ctx.fill()
    } else {
      // BOSS
      const glow = e.alert ? 0.45 + 0.35 * Math.sin(time / 220) : 0.2
      ctx.fillStyle = `rgba(255, 90, 140, ${glow})`
      ctx.beginPath()
      ctx.arc(0, 0, 30, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = e.hitFlash > 0 ? '#f0c0d0' : '#7d2f46'
      ctx.beginPath()
      ctx.arc(0, 0, 22, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#d3577a'
      ctx.lineWidth = 2.5
      ctx.stroke()
      ctx.fillStyle = '#ff9cb8'
      ctx.beginPath()
      ctx.arc(0, 0, 8, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#2b0f18'
      ctx.beginPath()
      ctx.arc(0, 0, 3.5, 0, Math.PI * 2)
      ctx.fill()
    }

    ctx.restore()

    // 血条
    const w = e.type === 'boss' ? 46 : 24
    const h = 4
    const bx = e.x - w / 2
    const by = e.y - e.radius - 10
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)'
    ctx.fillRect(bx, by, w, h)
    ctx.fillStyle = e.type === 'boss' ? '#e05c86' : '#e37a7a'
    ctx.fillRect(bx, by, w * Math.max(0, e.hp / e.maxHp), h)
  }
}

// BOSS 激光：蓄力时画虚线，发射时是能穿墙的粗光束
function drawBossLaser(time) {
  for (const e of enemies) {
    if (e.type !== 'boss' || e.laserState === 'idle') continue
    const ex = e.x + Math.cos(e.laserAngle) * 2200
    const ey = e.y + Math.sin(e.laserAngle) * 2200

    ctx.save()
    if (e.laserState === 'charge') {
      ctx.setLineDash([10, 8])
      ctx.strokeStyle = `rgba(255, 90, 90, ${0.35 + 0.3 * Math.sin(time / 80)})`
      ctx.lineWidth = 2
    } else {
      ctx.strokeStyle = 'rgba(255, 80, 130, 0.85)'
      ctx.lineWidth = 12
    }
    ctx.beginPath()
    ctx.moveTo(e.x, e.y)
    ctx.lineTo(ex, ey)
    ctx.stroke()
    if (e.laserState === 'fire') {
      ctx.strokeStyle = 'rgba(255, 225, 235, 0.95)'
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.moveTo(e.x, e.y)
      ctx.lineTo(ex, ey)
      ctx.stroke()
    }
    ctx.restore()
  }
}

function drawHitFlash() {
  if (playerHitFlash <= 0) return
  ctx.fillStyle = `rgba(255, 60, 60, ${0.18 * (playerHitFlash / 0.35)})`
  ctx.fillRect(0, 0, canvas.width, canvas.height)
}

function draw(time) {
  ctx.fillStyle = '#1a1f27'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  for (let y = 0; y < map.h; y++) {
    for (let x = 0; x < map.w; x++) {
      drawTile(map.tiles[y * map.w + x], x, y, time)
    }
  }

  // 起点标记
  ctx.strokeStyle = 'rgba(120, 220, 140, 0.35)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(startPos.x, startPos.y, TILE * 0.4, 0, Math.PI * 2)
  ctx.stroke()

  // 终点脉冲标记
  const pulse = 0.5 + 0.5 * Math.sin(time / 320)
  ctx.strokeStyle = `rgba(255, 205, 90, ${0.35 + 0.35 * pulse})`
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(goalPos.x, goalPos.y, TILE * 0.42 + pulse * 2, 0, Math.PI * 2)
  ctx.stroke()

  drawBombRanges(time)
  drawShots()
  drawEnemyShots()
  drawBombs(time)
  drawEnemies(time)
  drawBossLaser(time)
  drawLaserBeam()
  drawExplosions()

  // 瞄准辅助线（长度不超过射程）；手机端跟随炮筒朝向
  let aimX
  let aimY
  if (touchMove.used || touchAim.used) {
    aimX = player.x + Math.cos(player.turret) * playerRange()
    aimY = player.y + Math.sin(player.turret) * playerRange()
  } else {
    const aimDx = mouse.x - player.x
    const aimDy = mouse.y - player.y
    const aimLen = Math.hypot(aimDx, aimDy)
    const shown = Math.min(aimLen, playerRange())
    aimX = aimLen > 0 ? player.x + (aimDx / aimLen) * shown : player.x
    aimY = aimLen > 0 ? player.y + (aimDy / aimLen) * shown : player.y
  }
  ctx.save()
  ctx.setLineDash([6, 8])
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(player.x, player.y)
  ctx.lineTo(aimX, aimY)
  ctx.stroke()
  ctx.restore()

  drawTank()
  drawHitFlash()

  // 过关渐变：渐黑 → 停留 → 渐显
  if (transition > 0) {
    const elapsed = TRANSITION_TIME - transition
    let alpha = 1
    if (elapsed < TRANSITION_FADE_IN) alpha = elapsed / TRANSITION_FADE_IN
    else if (transition < TRANSITION_FADE_OUT) alpha = transition / TRANSITION_FADE_OUT
    ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, Math.max(0, alpha))})`
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
}

// ---------- 主循环 ----------

let last = performance.now()
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05)
  last = now
  update(dt)
  updateTrophy(dt)
  draw(now)
  requestAnimationFrame(frame)
}

// ---------- 主界面 / 游戏说明 ----------

const menuScreenEl = document.getElementById('menu-screen')
const helpScreenEl = document.getElementById('help-screen')
const startBtn = document.getElementById('start-btn')
const helpBtn = document.getElementById('help-btn')
const helpBackBtn = document.getElementById('help-back')
const menuBestEl = document.getElementById('menu-best')
const menuBestTimeEl = document.getElementById('menu-best-time')
const menuTotalTimeEl = document.getElementById('menu-total-time')

// 把秒数格式化成 "N 秒 / N 分 N 秒 / N 时 N 分"
function formatDuration(sec) {
  const s = Math.floor(sec)
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分 ${s % 60} 秒`
  const h = Math.floor(m / 60)
  return `${h} 时 ${m % 60} 分`
}

function updateMenuStats() {
  if (menuBestEl) menuBestEl.textContent = String(bestLevel)
  if (menuBestTimeEl) menuBestTimeEl.textContent = bestTime === null ? '--' : formatTime(bestTime)
  if (menuTotalTimeEl) menuTotalTimeEl.textContent = formatDuration(totalPlayTime)
}

function startGame() {
  if (started) return
  initAudio()
  sfx('ui')
  started = true
  hp = maxHp()
  if (menuScreenEl) menuScreenEl.classList.add('hidden')
  if (helpScreenEl) helpScreenEl.classList.add('hidden')
}

if (startBtn) startBtn.addEventListener('click', startGame)
if (helpBtn) {
  helpBtn.addEventListener('click', () => {
    sfx('ui')
    if (helpScreenEl) helpScreenEl.classList.remove('hidden')
  })
}
if (helpBackBtn) {
  helpBackBtn.addEventListener('click', () => {
    sfx('ui')
    if (helpScreenEl) helpScreenEl.classList.add('hidden')
  })
}
if (menuBestEl) updateMenuStats()

// ---------- 皮肤：主界面换色 / BOSS 掉落 ----------
const swatchEl = document.getElementById('color-swatch')
const colorCountEl = document.getElementById('color-count')
const toastEl = document.getElementById('toast')
let toastTimer = 0

function updateMenuColor() {
  if (swatchEl) swatchEl.style.background = tankPalette().body
  if (colorCountEl) colorCountEl.textContent = `${unlockedSkins.size} / ${SKIN_TOTAL}`
}

function showToast(text) {
  if (!toastEl) return
  toastEl.textContent = text
  toastEl.classList.remove('hidden')
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600)
}

// 击败 BOSS：随机解锁一种还没有的颜色，并立即换上
function unlockRandomSkin() {
  const locked = []
  for (let i = 0; i < SKIN_TOTAL; i++) if (!unlockedSkins.has(i)) locked.push(i)
  if (!locked.length) return false
  const pick = locked[Math.floor(Math.random() * locked.length)]
  unlockedSkins.add(pick)
  tankSkin = pick
  saveSkins()
  saveSkin()
  updateMenuColor()
  showToast(`解锁新坦克颜色！(${unlockedSkins.size}/${SKIN_TOTAL})`)
  sfx('level')
  return true
}

// 主界面：在已解锁颜色之间循环切换
function cycleSkin() {
  const list = [...unlockedSkins].sort((a, b) => a - b)
  if (!list.length) return
  const idx = list.indexOf(tankSkin)
  tankSkin = list[(idx + 1) % list.length]
  saveSkin()
  updateMenuColor()
  sfx('ui')
}

if (swatchEl) swatchEl.addEventListener('click', cycleSkin)
updateMenuColor()

// ---------- 改装 UI / 配件奖励 ----------
const upgradeBtns = {
  range: document.getElementById('up-range'),
  mag: document.getElementById('up-mag'),
  speed: document.getElementById('up-speed'),
  hp: document.getElementById('up-hp'),
}
const upgradeLvEls = {
  range: document.getElementById('up-range-lv'),
  mag: document.getElementById('up-mag-lv'),
  speed: document.getElementById('up-speed-lv'),
  hp: document.getElementById('up-hp-lv'),
}
const upgradePartEls = {
  range: document.getElementById('up-range-parts'),
  mag: document.getElementById('up-mag-parts'),
  speed: document.getElementById('up-speed-parts'),
  hp: document.getElementById('up-hp-parts'),
}
const trophyEl = document.getElementById('menu-trophy')
const toyLayerEl = document.getElementById('trophy-layer')

// ---------- 主界面奖杯：每次进菜单从天上掉下来，可拖动 / 甩飞 ----------
const TROPHY_SIZE = 46
const MAX_TOYS = 12
const TROPHY_GRAVITY = 2200
let toys = []
let lastClinkAt = 0

function clink() {
  const now = performance.now()
  if (now - lastClinkAt < 60) return
  lastClinkAt = now
  sfx('clink')
}

function clearToys() {
  for (const t of toys) {
    if (t.el && t.el.remove) t.el.remove()
  }
  toys = []
}

function bindToy(t) {
  const el = t.el
  el.addEventListener('pointerdown', (e) => {
    t.dragging = true
    t.pointer = e.pointerId
    t.grabX = e.clientX - t.x
    t.grabY = e.clientY - t.y
    t.lastT = performance.now()
    t.lastVx = 0
    t.lastVy = 0
    t.vx = 0
    t.vy = 0
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* 忽略 */
    }
    el.classList.add('dragging')
    e.preventDefault()
  })
  el.addEventListener('pointermove', (e) => {
    if (!t.dragging || e.pointerId !== t.pointer) return
    const now = performance.now()
    const dt = Math.max(0.008, (now - t.lastT) / 1000)
    const nx = e.clientX - t.grabX
    const ny = e.clientY - t.grabY
    t.lastVx = (nx - t.x) / dt
    t.lastVy = (ny - t.y) / dt
    t.lastT = now
    t.x = nx
    t.y = ny
    t.rot += t.lastVx * dt * 0.25
    el.style.transform = `translate(${t.x}px, ${t.y}px) rotate(${t.rot}deg)`
  })
  const release = (e) => {
    if (!t.dragging) return
    if (e && e.pointerId !== t.pointer) return
    t.dragging = false
    t.pointer = null
    const cap = 1600
    t.vx = Math.max(-cap, Math.min(cap, t.lastVx))
    t.vy = Math.max(-cap, Math.min(cap, t.lastVy))
    t.vr = Math.max(-720, Math.min(720, t.lastVx * 0.3))
    el.classList.remove('dragging')
    if (Math.hypot(t.vx, t.vy) > 520) sfx('discard')
  }
  el.addEventListener('pointerup', release)
  el.addEventListener('pointercancel', release)
  el.addEventListener('lostpointercapture', release)
}

// 每次进入主菜单：清空后让所有奖杯（最多 12 个）从天而降
function spawnToys() {
  clearToys()
  if (!toyLayerEl) return
  const n = Math.min(trophies, MAX_TOYS)
  for (let i = 0; i < n; i++) {
    const el = document.createElement('div')
    el.className = 'trophy-toy'
    el.innerHTML = '<span>🏆</span>'
    if (i === 0 && trophies > 1) {
      const badge = document.createElement('span')
      badge.className = 'trophy-count'
      badge.textContent = `×${trophies}`
      el.appendChild(badge)
    }
    toyLayerEl.appendChild(el)
    const t = {
      el,
      x: 20 + Math.random() * Math.max(0, innerWidth - TROPHY_SIZE - 40),
      y: -TROPHY_SIZE - 40 - i * 46 - Math.random() * 140,
      vx: (Math.random() - 0.5) * 70,
      vy: 0,
      rot: (Math.random() - 0.5) * 40,
      vr: (Math.random() - 0.5) * 180,
      dragging: false,
      pointer: null,
      grabX: 0,
      grabY: 0,
      lastT: 0,
      lastVx: 0,
      lastVy: 0,
    }
    bindToy(t)
    el.style.transform = `translate(${t.x}px, ${t.y}px) rotate(${t.rot}deg)`
    toys.push(t)
  }
}

// 物理：重力下落 + 落地/撞墙弹跳（带清脆音效）
function updateTrophy(dt) {
  if (!toys.length) return
  if (menuScreenEl && menuScreenEl.classList.contains('hidden')) return
  const floorY = Math.max(6, innerHeight - TROPHY_SIZE - 6)
  const maxX = Math.max(6, innerWidth - TROPHY_SIZE - 6)
  for (const t of toys) {
    if (t.dragging) continue
    t.vy += TROPHY_GRAVITY * dt
    t.x += t.vx * dt
    t.y += t.vy * dt
    t.rot += t.vr * dt

    if (t.x < 6) {
      t.x = 6
      if (t.vx < 0) {
        if (Math.abs(t.vx) > 260) clink()
        t.vx = -t.vx * 0.45
      }
    } else if (t.x > maxX) {
      t.x = maxX
      if (t.vx > 0) {
        if (Math.abs(t.vx) > 260) clink()
        t.vx = -t.vx * 0.45
      }
    }

    if (t.y > floorY) {
      t.y = floorY
      if (Math.abs(t.vy) > 220) {
        clink()
        t.vy = -Math.abs(t.vy) * 0.38
        t.vx *= 0.8
      } else {
        t.vy = 0
        t.vx *= Math.exp(-6 * dt)
        t.vr *= Math.exp(-6 * dt)
      }
    }
    t.el.style.transform = `translate(${t.x}px, ${t.y}px) rotate(${t.rot}deg)`
  }
}

// 窗口尺寸变化时把奖杯收回屏幕内
addEventListener('resize', () => {
  for (const t of toys) {
    t.x = Math.max(6, Math.min(t.x, Math.max(6, innerWidth - TROPHY_SIZE - 6)))
    t.y = Math.min(t.y, Math.max(6, innerHeight - TROPHY_SIZE - 6))
    t.el.style.transform = `translate(${t.x}px, ${t.y}px) rotate(${t.rot}deg)`
  }
})

function updateUpgradeUI() {
  for (const k of PART_TRACKS) {
    const lv = upgrades[k]
    const lvEl = upgradeLvEls[k]
    if (lvEl) lvEl.textContent = lv >= UPGRADE_MAX ? 'MAX' : `Lv.${lv}`
    const pEl = upgradePartEls[k]
    if (pEl) pEl.textContent = `配件 ×${parts[k]}`
    const btn = upgradeBtns[k]
    if (btn) btn.disabled = parts[k] < 1 || lv >= UPGRADE_MAX
  }
  if (trophyEl) trophyEl.textContent = String(trophies)
}

// 花 1 个配件升 1 级
function buyUpgrade(k) {
  if (!PART_TRACKS.includes(k)) return
  if (upgrades[k] >= UPGRADE_MAX || parts[k] < 1) return
  parts[k]--
  upgrades[k]++
  saveProgress()
  updateUpgradeUI()
  sfx('ui')
}

for (const k of PART_TRACKS) {
  const btn = upgradeBtns[k]
  if (btn) btn.addEventListener('click', () => buyUpgrade(k))
}
updateUpgradeUI()
spawnToys()

// 击败 BOSS 掉落的随机配件
function grantRandomPart() {
  const k = PART_TRACKS[Math.floor(Math.random() * PART_TRACKS.length)]
  parts[k]++
  saveProgress()
  updateUpgradeUI()
  showToast(`获得${PART_NAMES[k]}配件！可在主菜单改装`)
  sfx('part')
}

// 666 / 888 种子通关 BOSS：成就奖杯
function awardTrophy() {
  trophies++
  saveProgress()
  updateUpgradeUI()
  showToast('🏆 获得成就奖杯！')
  sfx('trophy')
}

newLevel()
requestAnimationFrame(frame)

// PWA：支持“添加到主屏幕”后全屏启动
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      reg.update()
      // 有新版本时就绪后，自动刷新一次页面
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing
        if (!sw) return
        sw.addEventListener('statechange', () => {
          if (sw.state === 'activated' && navigator.serviceWorker.controller) {
            location.reload()
          }
        })
      })
    })
    .catch(() => {
      /* 非 HTTPS 环境下忽略 */
    })
}
