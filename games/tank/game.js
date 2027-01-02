import { generateMap, T, ITEM_TYPES } from './mapgen.js'
import { readMove, readAim, readFire, rayHits, isTouchDevice } from './input.js'
import { createTdmMode } from './tdm-mode.js'

const TILE = 32
const MAP_W = 31
const MAP_H = 21
// 坑不再是障碍：开进去会掉下去死亡
const SOLID = new Set([T.WALL, T.BOX, T.DOOR, T.CRATE])

const BULLET_SPEED = 620
// 武器表：伤害 / 弹夹 / 开火间隔 / 射程（格）/ 移速系数 / 换弹时间
// 120mm 两款带蓄力：按住蓄力，射程从 range 提升到 chargeRange，松开发射
const WEAPONS = [
  { id: '30mm', name: '30mm 炮', damage: 10, mag: 13, interval: 0.12, range: 6, move: 1.05, reload: 1.2 },
  { id: '40mm', name: '40mm 炮', damage: 12, mag: 12, interval: 0.16, range: 6.5, move: 1, reload: 1.4 },
  { id: '50mm', name: '50mm 炮', damage: 15, mag: 12, interval: 0.2, range: 7, move: 0.97, reload: 1.5 },
  { id: '90mm', name: '90mm 炮', damage: 20, mag: 8, interval: 0.24, range: 7.5, move: 0.94, reload: 1.7 },
  {
    id: '120he',
    name: '120mm 高爆炮',
    damage: 30,
    mag: 5,
    interval: 0.5,
    range: 9,
    move: 0.9,
    reload: 2,
    charge: true,
    chargeRange: 12,
    // 命中后的爆炸半径（格），范围内其余敌人受 60% 伤害
    splash: 0.8,
  },
  {
    id: '120ap',
    name: '120mm 穿甲弹',
    damage: 45,
    mag: 5,
    interval: 0.5,
    range: 9,
    move: 0.88,
    reload: 2.2,
    charge: true,
    chargeRange: 12,
  },
]
const CHARGE_TIME = 0.7
const CHARGE_MOVE_MUL = 0.55
const BASE_MAX_HP = 100
const HP_PER_UPGRADE = 30
const BASE_SPEED = 140
const TRANSITION_TIME = 2
const TRANSITION_FADE_IN = 0.6
const TRANSITION_FADE_OUT = 0.7
const ENEMY_HP = 100
const BOSS_HP = 200
const MELEE_DAMAGE = 180
const RANGED_DAMAGE = 35
const BOSS_LASER_DAMAGE = 35
const MEDKIT_HEAL = 80
// 道具伤害（新量纲下需能一击击杀 100 血小怪）
const HEAVY_DAMAGE = 100
const LASER_DAMAGE = 100
const BOMB_DAMAGE = 120
const MELEE_SPEED = 92
const RANGED_SPEED = 64
const RANGED_RANGE = TILE * 4
const ENEMY_AGGRO_RANGE = TILE * 6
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
// 所有游戏音效统一放大倍数（2 = 音量提高一倍）
const SFX_VOLUME = 2

// 声音设置（持久化，与设置界面联动）
const SOUND_KEY = 'tank_sound_v1'
let soundEnabled = true
let soundVolume = 1
try {
  const d = JSON.parse(localStorage.getItem(SOUND_KEY) || 'null')
  if (d && typeof d === 'object') {
    if (typeof d.enabled === 'boolean') soundEnabled = d.enabled
    if (Number.isFinite(d.volume)) soundVolume = Math.max(0, Math.min(2, d.volume))
  }
} catch {
  /* 忽略 */
}

function saveSoundPrefs() {
  try {
    localStorage.setItem(SOUND_KEY, JSON.stringify({ enabled: soundEnabled, volume: soundVolume }))
  } catch {
    /* 忽略 */
  }
}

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
  const v = Math.min(1, vol * SFX_VOLUME * soundVolume)
  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(v, t0 + 0.006)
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
  const v = Math.min(1, vol * SFX_VOLUME * soundVolume)
  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(v, t0 + 0.005)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
  src.connect(f).connect(g).connect(audioCtx.destination)
  src.start(t0)
  src.stop(t0 + dur + 0.03)
}

// 统一音效入口
function sfx(name) {
  if (!audioCtx || !soundEnabled) return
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
    // 团竞：连杀播报音（三连音 + 一点金属感）
    case 'multiKill':
      sfxTone('square', 660, 660, 0.08, 0.1)
      sfxTone('square', 880, 880, 0.08, 0.1, 0.08)
      sfxTone('square', 1100, 1100, 0.15, 0.11, 0.16)
      sfxNoise(0.12, 0.07, 3200, 1200, 0.01)
      break
    // 团竞：团灭播报音（低音一压 + 上扬）
    case 'wipe':
      sfxTone('sine', 220, 160, 0.3, 0.16)
      sfxTone('square', 520, 900, 0.28, 0.1, 0.1)
      sfxNoise(0.3, 0.12, 800, 300)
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
    case 'summon':
      sfxTone('sawtooth', 300, 760, 0.22, 0.1)
      sfxTone('sine', 980, 520, 0.2, 0.07, 0.08)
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
const weaponNameEl = document.getElementById('weapon-name')
const weaponPassEl = document.getElementById('weapon-pass')
const pcWeaponEl = document.getElementById('pc-weapon')
const mobileWeaponEl = document.getElementById('m-weapon')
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

// 操控方案：1 = 左手移动、右手瞄准并松手射击；2 = 左手移动同时瞄准、右手按住开火
const CONTROL_KEY = 'tank_control_scheme_v1'
let controlScheme = 1
try {
  if (localStorage.getItem(CONTROL_KEY) === '2') controlScheme = 2
} catch {
  /* 忽略 */
}
function controlSchemeName() {
  return controlScheme === 2
    ? '方案二：左手移动并瞄准，右手开火'
    : '方案一：左手移动，右手瞄准射击'
}
function refreshControlSchemeUI() {
  const el = document.getElementById('settings-control-state')
  if (el) el.textContent = controlSchemeName()
}
function setControlScheme(v) {
  controlScheme = v === 2 ? 2 : 1
  touchAim.active = false
  touchAim.used = false
  firing = false
  try {
    localStorage.setItem(CONTROL_KEY, String(controlScheme))
  } catch {
    /* 忽略 */
  }
  refreshControlSchemeUI()
}
const keys = new Set()
// PC 端按住的自定义鼠标按键（Mouse0 / Mouse1 / ...）
const mouseHeld = new Set()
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

// ---------- 坦克皮肤（64 色 + 特殊皮肤） ----------
const SKIN_TOTAL = 64
const SKIN_KEY = 'tank_skins'
const SKIN_SELECT_KEY = 'tank_skin'
const SPECIAL_KEY = 'tank_special_skins'
// 特殊皮肤：id 从颜色数之后开始（64 = 蚊子，65 = 穿甲弹）
const SKIN_MOSQUITO = SKIN_TOTAL
const SKIN_AP = SKIN_TOTAL + 1
const SPECIAL_SKINS = [
  { id: SKIN_MOSQUITO, name: '蚊子' },
  { id: SKIN_AP, name: '穿甲弹' },
]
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
let ownedSpecial = new Set()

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
  // 特殊皮肤（蚊子 / 穿甲弹）
  try {
    const sraw = localStorage.getItem(SPECIAL_KEY)
    if (sraw) {
      const arr = JSON.parse(sraw)
      if (Array.isArray(arr)) {
        for (const v of arr) {
          if (SPECIAL_SKINS.some((s) => s.id === v)) ownedSpecial.add(v)
        }
      }
    }
  } catch {
    /* 忽略 */
  }
  try {
    const cur = Number(localStorage.getItem(SKIN_SELECT_KEY))
    if (Number.isInteger(cur) && (unlockedSkins.has(cur) || ownedSpecial.has(cur))) tankSkin = cur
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

function saveSpecialSkins() {
  try {
    localStorage.setItem(SPECIAL_KEY, JSON.stringify([...ownedSpecial]))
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
  // “蚊子”：浅灰机身 + 深色细炮管
  if (idx === SKIN_MOSQUITO) {
    return { body: '#5a616b', turret: '#7d8590', barrel: '#3c4148', stroke: '#1f2328' }
  }
  // “穿甲弹”：钢灰机身 + 黄铜子弹头炮管
  if (idx === SKIN_AP) {
    return { body: '#4b5563', turret: '#6b7785', barrel: '#d9a441', stroke: '#242a32' }
  }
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

// ---------- 金币（过关 / 击杀获得，商店消费） ----------
const COINS_KEY = 'tank_coins_v1'
let coins = 0

function loadCoins() {
  try {
    const n = Number(localStorage.getItem(COINS_KEY))
    if (Number.isFinite(n) && n > 0) coins = Math.floor(n)
  } catch {
    /* 忽略 */
  }
}

function saveCoins() {
  try {
    localStorage.setItem(COINS_KEY, String(coins))
  } catch {
    /* 忽略 */
  }
}

function updateCoinUI() {
  const menuEl = document.getElementById('menu-coins')
  const shopEl = document.getElementById('shop-coins')
  if (menuEl) menuEl.textContent = String(coins)
  if (shopEl) shopEl.textContent = String(coins)
}

function addCoins(n) {
  if (!Number.isFinite(n) || n <= 0) return
  coins += Math.floor(n)
  saveCoins()
  updateCoinUI()
}

loadCoins()

// ---------- 改装系统（配件 / 升级 / 成就奖杯） ----------
const PARTS_KEY = 'tank_parts'
const UPGRADE_KEY = 'tank_upgrades'
const TROPHY_KEY = 'tank_trophies'
const PART_TRACKS = ['range', 'mag', 'speed', 'hp']
const PART_NAMES = { range: '射程', mag: '弹夹', speed: '移速', hp: '血量' }
const UPGRADE_MAX = 3
// 每级提供的耐久上限（按使用消耗）；射程按测试要求设为 30
const DUR_PER_LEVEL = { range: 30, mag: 12, speed: 24, hp: 5 }
const DUR_KEY = 'tank_upgrade_dur'
// 移速耐久：每移动这么多像素扣 1 点
const DUR_DIST_STEP = 600

let parts = { range: 0, mag: 0, speed: 0, hp: 0 }
let upgrades = { range: 0, mag: 0, speed: 0, hp: 0 }
let durability = { range: 0, mag: 0, speed: 0, hp: 0 }
let speedDurAcc = 0
let durSaveAt = 0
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
  // 耐久：没有存档时按当前等级补满
  let durLoaded = false
  try {
    const d = JSON.parse(localStorage.getItem(DUR_KEY) || 'null')
    if (d && typeof d === 'object') {
      durLoaded = true
      for (const k of PART_TRACKS) {
        const max = upgrades[k] * DUR_PER_LEVEL[k]
        const v = Number(d[k])
        durability[k] = Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : max
      }
    }
  } catch {
    /* 忽略 */
  }
  if (!durLoaded) {
    for (const k of PART_TRACKS) durability[k] = upgrades[k] * DUR_PER_LEVEL[k]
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
    localStorage.setItem(DUR_KEY, JSON.stringify(durability))
    localStorage.setItem(TROPHY_KEY, String(trophies))
  } catch {
    /* 忽略 */
  }
}

// ---------- 成就系统 ----------

const ACH_KEY = 'tank_achievements_v1'
const BOXES_KEY = 'tank_boxes_broken'
const ACHIEVEMENTS = [
  { id: 'level50', name: '小试牛刀', desc: '突破 50 关' },
  { id: 'level100', name: '坚持不懈', desc: '突破 100 关' },
  { id: 'level200', name: '风雨无阻', desc: '突破 200 关' },
  { id: 'trophy1', name: 'winner', desc: '获得 1 个奖杯' },
  { id: 'trophy5', name: 'WINNER！', desc: '获得 5 个奖杯' },
  { id: 'heavy', name: '重坦', desc: '被近战兵击中后仍然存活' },
  { id: 'noFire', name: '当量巨大', desc: '一次炸弹爆炸击败 4 个敌人' },
  { id: 'pitDeath', name: '“脱离卡死”', desc: '死于坑中' },
  { id: 'crates1000', name: '别挡路', desc: '累计破坏 1000 个箱子' },
  { id: 'clearMap', name: '清图', desc: '一关之内通关时场上没有坑、箱子、推箱、敌人、道具与门' },
  { id: 'escape', name: '跑路了', desc: '通关时终点房间内仍有 2 个及以上敌人' },
  { id: 'fullUpgrade', name: '全装！', desc: '开始游戏时所有配件均为满级' },
  { id: 'allColors', name: '五颜六色', desc: '集齐所有颜色' },
]

let achievements = new Set()
let boxesBroken = 0

try {
  const list = JSON.parse(localStorage.getItem(ACH_KEY) || 'null')
  if (Array.isArray(list)) {
    for (const id of list) {
      if (ACHIEVEMENTS.some((a) => a.id === id)) achievements.add(id)
    }
  }
} catch {
  /* 忽略 */
}
try {
  const n = Number(localStorage.getItem(BOXES_KEY))
  if (Number.isFinite(n) && n > 0) boxesBroken = Math.floor(n)
} catch {
  /* 忽略 */
}

function saveAchievements() {
  try {
    localStorage.setItem(ACH_KEY, JSON.stringify([...achievements]))
  } catch {
    /* 忽略 */
  }
}

function saveBoxesBroken() {
  try {
    localStorage.setItem(BOXES_KEY, String(boxesBroken))
  } catch {
    /* 忽略 */
  }
}

// 解锁成就：首次达成时保存并弹出播报
function unlockAchievement(id, silent = false) {
  const def = ACHIEVEMENTS.find((a) => a.id === id)
  if (!def || achievements.has(id)) return false
  achievements.add(id)
  saveAchievements()
  if (!silent) showToast(`达成成就「${def.name}」`)
  if (typeof updateAchScreen === 'function') updateAchScreen()
  sfx('trophy')
  return true
}

function achievementList() {
  return ACHIEVEMENTS.map((a) => ({ ...a, unlocked: achievements.has(a.id) }))
}

// 累计破坏箱子（子弹打碎 / 炸弹 / 重炮）
function addBrokenBox(n = 1) {
  boxesBroken += n
  saveBoxesBroken()
  if (boxesBroken >= 1000) unlockAchievement('crates1000')
}

// 过关时检查关卡进度类成就
function checkLevelAchievements() {
  if (level > 50) unlockAchievement('level50')
  if (level > 100) unlockAchievement('level100')
  if (level > 200) unlockAchievement('level200')
}

// 通关时：场上没有坑 / 箱子 / 推箱 / 敌人 / 道具 / 门
function checkClearMapAchievement() {
  if (enemies.length) return
  for (let i = 0; i < map.tiles.length; i++) {
    const t = map.tiles[i]
    if (t === T.PIT || t === T.BOX || t === T.CRATE || t === T.DOOR) return
    if (t >= T.MEDKIT) return
  }
  unlockAchievement('clearMap')
}

// 通关时：终点所在房间内仍有 2 个及以上敌人
function checkEscapeAchievement() {
  const rooms = map.rooms || []
  const gx = map.goal % map.w
  const gy = (map.goal / map.w) | 0
  const room = rooms.find((r) => gx >= r.x && gx < r.x + r.w && gy >= r.y && gy < r.y + r.h)
  let count = enemies.length
  if (room) {
    count = enemies.filter((e) => {
      const ex = Math.floor(e.x / TILE)
      const ey = Math.floor(e.y / TILE)
      return ex >= room.x && ex < room.x + room.w && ey >= room.y && ey < room.y + room.h
    }).length
  }
  if (count >= 2) unlockAchievement('escape')
}

// 已有进度的一次性补算（静默，不打扰老玩家）
function checkPassiveAchievements() {
  if (bestLevel > 50) unlockAchievement('level50', true)
  if (bestLevel > 100) unlockAchievement('level100', true)
  if (bestLevel > 200) unlockAchievement('level200', true)
  if (trophies >= 1) unlockAchievement('trophy1', true)
  if (trophies >= 5) unlockAchievement('trophy5', true)
  if (boxesBroken >= 1000) unlockAchievement('crates1000', true)
  if (unlockedSkins.size >= SKIN_TOTAL) unlockAchievement('allColors', true)
}

// 消耗某条改装的耐久；耗尽则掉 1 级并回满该级耐久（配件不退还）
function spendDurability(k, amount = 1) {
  if (!PART_TRACKS.includes(k) || upgrades[k] <= 0) return
  durability[k] = Math.max(0, durability[k] - amount)
  if (durability[k] <= 0) {
    upgrades[k]--
    durability[k] = upgrades[k] * DUR_PER_LEVEL[k]
    if (player) player.speed = playerSpeed()
    if (k === 'hp') hp = Math.min(hp, maxHp())
    if (k === 'mag') ammo = Math.min(ammo, magSize())
    updateUpgradeUI()
    updateHud()
    saveProgress()
    showToast(`${PART_NAMES[k]}配件耐久耗尽，降为 Lv.${upgrades[k]}`)
  } else if (Date.now() - durSaveAt > 5000) {
    durSaveAt = Date.now()
    saveProgress()
  }
}

// 每轮游戏进行中（含未死亡的存档）不能更换配件
function isUpgradeLocked() {
  return (!dead && started) || readRunSave() !== null
}

// ---------- 杀怪统计（近战 / 远程 / BOSS） ----------
const KILLS_KEY = 'tank_kills'
const KILL_TYPES = ['melee', 'ranged', 'boss']
let kills = { melee: 0, ranged: 0, boss: 0 }

function loadKills() {
  try {
    const k = JSON.parse(localStorage.getItem(KILLS_KEY) || 'null')
    if (k && typeof k === 'object') {
      for (const t of KILL_TYPES) {
        if (Number.isInteger(k[t]) && k[t] >= 0) kills[t] = k[t]
      }
    }
  } catch {
    /* 忽略 */
  }
}

function saveKills() {
  try {
    localStorage.setItem(KILLS_KEY, JSON.stringify(kills))
  } catch {
    /* 忽略 */
  }
}

loadKills()

// 升级后的实际数值
let weaponIndex = 0
let chargeT = 0
let chargeHeld = false
// 蓄力条只在 10% 台阶变化时刷新 HUD，避免每帧写 DOM
let lastChargeTick = -1
// 武器体验到期检查的累计时间（每秒一次）
let passCheckAcc = 0
function weapon() {
  return WEAPONS[weaponIndex] || WEAPONS[0]
}

// ---------- 武器解锁：分享一次，全部武器可用到次日 0 点 ----------
const WEAPON_PASS_KEY = 'tank_weapon_pass_v1'
// 免费武器数量：只有 30mm，其余 5 把需要分享解锁
const FREE_WEAPON_COUNT = 1
let weaponPassUntil = 0

function nextMidnightTime() {
  const d = new Date()
  d.setHours(24, 0, 0, 0)
  return d.getTime()
}
function loadWeaponPass() {
  try {
    const raw = JSON.parse(localStorage.getItem(WEAPON_PASS_KEY) || 'null')
    if (raw && Number.isFinite(raw.until) && raw.until > 0) weaponPassUntil = raw.until
  } catch {
    /* 忽略 */
  }
}
function saveWeaponPass() {
  try {
    localStorage.setItem(WEAPON_PASS_KEY, JSON.stringify({ until: weaponPassUntil }))
  } catch {
    /* 忽略 */
  }
}
function weaponPassLeft() {
  return Math.max(0, weaponPassUntil - Date.now())
}
function weaponPassActive() {
  return weaponPassLeft() > 0
}
function weaponUnlocked(i) {
  return i < FREE_WEAPON_COUNT || weaponPassActive()
}
// 分享后解锁：统一续到次日 0 点；已有效时再分享不叠加时长
function grantWeaponPass() {
  const renewed = !weaponPassActive()
  if (renewed) {
    weaponPassUntil = nextMidnightTime()
    saveWeaponPass()
  }
  updateHud()
  updateShopUI()
  return renewed
}
// 剩余可用时间文案
function weaponPassLabel() {
  const ms = weaponPassLeft()
  if (ms <= 0) return '全部武器需分享解锁'
  const min = Math.ceil(ms / 60000)
  if (min >= 60) return `全武器可用 · 剩余 ${Math.floor(min / 60)} 小时 ${min % 60} 分`
  return `全武器可用 · 剩余 ${min} 分钟`
}

// 切换武器：弹夹不超过新武器上限，取消换弹与蓄力；未解锁返回 false
function setWeapon(i, silent = false) {
  const idx = Math.max(0, Math.min(WEAPONS.length - 1, i | 0))
  // 换枪只在开局无敌那 2 秒内允许（silent 是系统内部调用，比如武器体验到期回退）
  if (!silent && started && !dead && spawnShield <= 0) {
    sfx('empty')
    showToast('只能在开局 2 秒内换枪')
    return false
  }
  if (!weaponUnlocked(idx)) {
    if (!silent) {
      sfx('empty')
      showToast(`${WEAPONS[idx].name} 需分享解锁（分享一次全部武器可用到次日 0 点）`)
    }
    return false
  }
  if (idx === weaponIndex) return true
  weaponIndex = idx
  ammo = Math.min(ammo, magSize())
  reloading = false
  reloadTimer = 0
  // 保留剩余开火间隔：否则来回切枪也能把间隔清零，等于绕过射速
  chargeT = 0
  chargeHeld = false
  lastChargeTick = -1
  if (!silent) sfx('ui')
  updateHud()
  return true
}
// 只在已解锁的武器之间轮换；dir 为 1 向后、-1 向前（滚轮）
function cycleWeapon(dir = 1) {
  const list = []
  for (let i = 0; i < WEAPONS.length; i++) if (weaponUnlocked(i)) list.push(i)
  if (list.length <= 1) {
    sfx('empty')
    showToast('分享游戏即可解锁其余 5 把武器（可用到次日 0 点）')
    return false
  }
  const cur = list.indexOf(weaponIndex)
  const next = cur < 0 ? list[0] : list[(cur + (dir >= 0 ? 1 : -1) + list.length) % list.length]
  return setWeapon(next)
}
loadWeaponPass()


function magSize() {
  return weapon().mag + upgrades.mag
}
function maxHp() {
  return BASE_MAX_HP + upgrades.hp * HP_PER_UPGRADE
}
function playerRange() {
  return TILE * (weapon().range + upgrades.range * 0.5)
}
function playerSpeed() {
  return BASE_SPEED * (1 + upgrades.speed * 0.06) * weapon().move
}

loadProgress()

// ---------- 单局进度存档：未死亡退出时保留 ----------
const RUN_SAVE_KEY = 'tank_run_save_v1'
const RUN_SAVE_VERSION = 3
// 新手教程：只对「新玩家的第一轮游戏」生效，按关卡逐步解锁敌人 / 机关 / 道具
const TUTORIAL_KEY = 'tank_tutorial_seen_v1'
// 累计游戏时长不足 20 分钟的玩家按新玩家处理，强制重新走一遍第一轮教程
const TUTORIAL_RESET_KEY = 'tank_tutorial_reset_v1'
const NEWBIE_PLAY_SECONDS = 20 * 60
let tutorialRun = false

function readRunSave() {
  try {
    const d = JSON.parse(localStorage.getItem(RUN_SAVE_KEY) || 'null')
    if (!d || d.v !== RUN_SAVE_VERSION) return null
    if (!Number.isInteger(d.level) || d.level < 1) return null
    if (!Number.isInteger(d.seed)) return null
    return d
  } catch {
    return null
  }
}

function saveRunProgress() {
  if (!started || dead || !player || !map) return
  try {
    localStorage.setItem(
      RUN_SAVE_KEY,
      JSON.stringify({
        v: RUN_SAVE_VERSION,
        level,
        seed,
        // 本轮是否为新手教程（仅新玩家的第一轮）
        tutorial: tutorialRun,
        hp,
        ammo,
        inventory: inventory.map((v) => (Number.isInteger(v) ? v : null)),
        runRecord,
        totalTime,
        // 以下为完整关卡状态：继续游戏时原样恢复，避免敌人/BOSS 重生刷奖励
        levelTime,
        doorOpen,
        armedSlot,
        infiniteAmmoTimer,
        slowTimer,
        player: { x: player.x, y: player.y, angle: player.angle, turret: player.turret },
        mapMeta: {
          w: map.w,
          h: map.h,
          start: map.start,
          goal: map.goal,
          rooms: map.rooms || [],
        },
        tiles: Array.from(map.tiles),
        enemies: enemies.map((e) => ({
          ...e,
          roomTiles: Array.isArray(e.roomTiles) ? e.roomTiles.slice() : [],
        })),
      })
    )
  } catch {
    /* 忽略 */
  }
}

function clearRunProgress() {
  try {
    localStorage.removeItem(RUN_SAVE_KEY)
  } catch {
    /* 忽略 */
  }
}

let map = null
let player = null
// 移动手感：加速 / 减速 / 车体视觉转向平滑（不影响实际移动方向）
const MOVE_ACCEL_RATE = 8
const MOVE_DECEL_RATE = 12
const BODY_TURN_RATE = 18
let moveVel = 0
let bodyAngle = 0

// 摇杆死区 + 平滑响应曲线：中心附近更细腻，推满时不损失速度
function stickCurve(mag) {
  const dz = 0.08
  if (mag <= dz) return 0
  const t = Math.min(1, (mag - dz) / (1 - dz))
  return t * t * (3 - 2 * t)
}

function approach(cur, target, delta) {
  return cur < target ? Math.min(target, cur + delta) : Math.max(target, cur - delta)
}

let seed = 0
let level = 1
let runRecord = 1
let bestLevel = loadBest()
let bestTime = loadBestTime()
let totalPlayTime = loadPlayTime()
let playSaveAcc = 0

// 一次性迁移：累计游戏时长不足 20 分钟的老玩家，重置教程进度与未完成存档，重新走第一轮教程
function migrateTutorialReset() {
  try {
    if (localStorage.getItem(TUTORIAL_RESET_KEY)) return
    localStorage.setItem(TUTORIAL_RESET_KEY, '1')
    if (totalPlayTime < NEWBIE_PLAY_SECONDS) {
      localStorage.removeItem(TUTORIAL_KEY)
      localStorage.removeItem(RUN_SAVE_KEY)
    }
  } catch {
    /* 忽略 */
  }
}
migrateTutorialReset()
// 老进度补算成就（静默）
checkPassiveAchievements()
let doorOpen = false
let startPos = { x: 0, y: 0 }
let goalPos = { x: 0, y: 0 }
let switches = []

let bullets = []
let particles = []
let firing = false
let fireCd = 0
let muzzleFlash = 0
let ammo = WEAPONS[0].mag
let reloading = false
let reloadTimer = 0
let transition = 0
let transitionAdvanced = false
let paused = false
let dead = false
let started = false // 主界面点了「开始游戏」才进入游戏
// 团竞模式实例：非空时主游戏（PvE）暂停更新与渲染，画面交给它
let tdmMode = null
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
// 开局无敌时间（秒）：这段时间不掉血，也是唯一允许换枪的窗口
const SPAWN_SHIELD_TIME = 2
let spawnShield = 0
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
function generatePlayable(startSeed, opts = null) {
  let fallback = null
  for (let i = 0; i < 200; i++) {
    const config = { seed: startSeed + i }
    if (opts) Object.assign(config, opts)
    let candidate
    try {
      candidate = generateMap(MAP_W, MAP_H, config)
    } catch {
      continue
    }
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

// 新手教程第 1~4 关的生成参数：第 1~2 关无机关道具，第 3 关加箱子/推箱/坑，第 4 关加道具
function tutorialMapOptions() {
  if (!tutorialRun) return null
  if (level <= 2) return { boxes: 0, pits: 0, crates: 0, items: 0 }
  if (level === 3) return { items: 0 }
  return null
}

// 首次开始游戏时判断是否为「新玩家的第一轮游戏」
function beginTutorialRun() {
  try {
    if (localStorage.getItem(TUTORIAL_KEY)) return false
    // 游戏时长不足 20 分钟：按新玩家处理，不管有没有历史进度
    if (totalPlayTime < NEWBIE_PLAY_SECONDS) {
      localStorage.setItem(TUTORIAL_KEY, '1')
      return true
    }
    // 已有游戏进度 / 击杀 / 存档的老玩家不算新玩家
    const played =
      localStorage.getItem('tank_best_level') !== null ||
      localStorage.getItem('tank_kills') !== null ||
      localStorage.getItem(RUN_SAVE_KEY) !== null
    localStorage.setItem(TUTORIAL_KEY, '1')
    return !played
  } catch {
    return false
  }
}

function newLevel(nextSeed = (Math.random() * 1e9) | 0) {
  seed = nextSeed
  doorOpen = false
  generatePlayable(seed, tutorialMapOptions())

  startPos = tileCenter(map.start)
  goalPos = tileCenter(map.goal)
  switches = []
  for (let i = 0; i < map.tiles.length; i++) {
    if (map.tiles[i] === T.SWITCH) switches.push(tileCenter(i))
  }

  player = { x: startPos.x, y: startPos.y, angle: 0, turret: 0, speed: playerSpeed(), radius: 11 }
  bodyAngle = 0
  moveVel = 0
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
  chargeT = 0
  chargeHeld = false
  lastChargeTick = -1
  dead = false
  if (deathScreenEl) deathScreenEl.classList.add('hidden')

  // 生命值跨关保留，只有重开一局才回满
  invuln = 0
  // 过关有渐变黑屏，那段时间不该算进无敌窗口；等渐变结束再开始计时
  spawnShield = transition > 0 ? 0 : SPAWN_SHIELD_TIME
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
  const hpText = `${Math.max(0, Math.round(hp))} / ${maxHp()}`
  if (hpEl) hpEl.textContent = hpText
  if (mobileHpEl) mobileHpEl.textContent = hpText
  if (pcHpEl) pcHpEl.textContent = hpText

  const w = weapon()
  let weaponText = w.name
  if (w.charge) {
    if (chargeT >= CHARGE_TIME) weaponText += ' · 蓄满'
    else if (chargeHeld) weaponText += ` · ${Math.round((chargeT / CHARGE_TIME) * 100)}%`
  }
  if (weaponNameEl) weaponNameEl.textContent = weaponText
  if (weaponPassEl) weaponPassEl.textContent = weaponPassLabel()
  if (pcWeaponEl) pcWeaponEl.textContent = w.name
  if (mobileWeaponEl) mobileWeaponEl.textContent = w.name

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
  reloadTimer = weapon().reload
  spendDurability('mag', 1)
  sfx('reload')
  updateHud()
}

// 掉进坑里/生命归零：先弹死亡界面，由玩家选择重来
function die() {
  if (dead) return
  // 死亡即结束本局，清除未完成的进度存档
  clearRunProgress()
  if (level > bestLevel) {
    bestLevel = level
    saveBest(bestLevel)
  }
  dead = true
  firing = false
  armedSlot = -1
  document.body.classList.remove('playing')
  sfx('death')
  keys.clear()
  mouseHeld.clear()
  diedThisFrame = true
  if (deathLevelEl) deathLevelEl.textContent = `到达第 ${level} 关`
  if (deathScreenEl) deathScreenEl.classList.remove('hidden')
  updateHud()
  saveProgress()
}

// 死亡界面/暂停菜单点「重来」：回到第 1 关重新开始
function restartRun() {
  sfx('ui')
  clearRunProgress()
  level = 1
  runRecord = 1
  dead = false
  paused = false
  document.body.classList.add('playing')
  totalTime = 0
  hp = maxHp()
  // 重来仍属于同一局：保留「不使用开火键」的判定状态，并检查全装成就
  if (PART_TRACKS.every((k) => upgrades[k] >= UPGRADE_MAX)) unlockAchievement('fullUpgrade')
  armedSlot = -1
  inventory = [null, null, null]
  if (deathScreenEl) deathScreenEl.classList.add('hidden')
  if (pauseScreenEl) pauseScreenEl.classList.add('hidden')
  // 重来属于新一轮，不再走新手教程
  tutorialRun = false
  newLevel()
}

// 死亡界面/暂停菜单点「主菜单」：重置本局并回到主界面
function backToMenu() {
  // 未死亡时先保存进度，下次可从主界面继续
  saveRunProgress()
  started = false
  document.body.classList.remove('playing')
  level = 1
  runRecord = 1
  dead = false
  paused = false
  firing = false
  keys.clear()
  mouseHeld.clear()
  totalTime = 0
  hp = maxHp()
  armedSlot = -1
  inventory = [null, null, null]
  if (deathScreenEl) deathScreenEl.classList.add('hidden')
  if (pauseScreenEl) pauseScreenEl.classList.add('hidden')
  if (helpScreenEl) helpScreenEl.classList.add('hidden')
  if (upgradeScreenEl) upgradeScreenEl.classList.add('hidden')
  if (skinScreenEl) skinScreenEl.classList.add('hidden')
  if (menuScreenEl) menuScreenEl.classList.remove('hidden')
  updateMenuStats()
  updateMenuColor()
  spawnToys()
  // 回主界面后由「新游戏」重新判定，主界面背景按正常关卡生成
  tutorialRun = false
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

// 走到道具上：按先后顺序放进第一个空格；满了就留在原地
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
  // 受击立刻进入攻击状态（BOSS 用自身 alert 逻辑）
  if (e.type !== 'boss') e.aggro = true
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
  // 累计三类怪物的击杀数
  if (KILL_TYPES.includes(e.type)) {
    kills[e.type]++
    addCoins(1)
    saveKills()
    updateKillStats()
  }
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
    damage: HEAVY_DAMAGE,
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
    if (map.tiles[i] === T.BOX) {
      map.tiles[i] = T.FLOOR
      addBrokenBox()
    }
  }
  // 一次爆炸击败 4 个敌人解锁「当量巨大」
  let bombKills = 0
  for (const e of [...enemies]) {
    const ei = Math.floor(e.y / TILE) * map.w + Math.floor(e.x / TILE)
    if (!set.has(ei)) continue
    damageEnemy(e, BOMB_DAMAGE)
    if (e.hp <= 0) bombKills++
  }
  if (bombKills >= 4) unlockAchievement('noFire')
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
    if (perp <= e.radius + 10) damageEnemy(e, LASER_DAMAGE)
  }
  slowTimer = 2
}

// 使用 E/D/C 对应格子里的道具
function useItem(slot) {
  const t = inventory[slot]
  if (!t) return
  if (t === T.MEDKIT) {
    if (hp >= maxHp()) return
    hp = Math.min(maxHp(), hp + MEDKIT_HEAL)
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

// ---------- PC 按键自定义 ----------

const PC_BIND_KEY = 'tank_pc_bindings_v1'
const PC_BIND_DEFAULTS = {
  forward: 'KeyW',
  backward: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  reload: 'KeyR',
  item1: 'KeyC',
  item2: 'KeyV',
  item3: 'KeyB',
  pause: 'Escape',
  // 鼠标左键只是默认开火键，也可以改绑到键盘或其他鼠标键
  fire: 'Mouse0',
}
const PC_ACTION_NAMES = {
  forward: '前进',
  backward: '后退',
  left: '左移',
  right: '右移',
  reload: '换弹',
  item1: '道具 1',
  item2: '道具 2',
  item3: '道具 3',
  pause: '暂停',
  fire: '开火',
}
const PC_ACTION_ORDER = [
  'forward',
  'backward',
  'left',
  'right',
  'reload',
  'item1',
  'item2',
  'item3',
  'pause',
  'fire',
]
// 这些键不参与自定义：Esc 用于取消，F11 固定为浏览器全屏
const PC_MODIFIER_CODES = new Set([
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
])
const PC_MOUSE_LABELS = {
  Mouse0: '鼠标左键',
  Mouse1: '鼠标中键',
  Mouse2: '鼠标右键',
  Mouse3: '鼠标侧键 1',
  Mouse4: '鼠标侧键 2',
}
const PC_KEY_LABELS = {
  Space: '空格',
  Enter: '回车',
  Tab: 'Tab',
  Backspace: '退格',
  Escape: 'Esc',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ShiftLeft: '左 Shift',
  ShiftRight: '右 Shift',
  ControlLeft: '左 Ctrl',
  ControlRight: '右 Ctrl',
  AltLeft: '左 Alt',
  AltRight: '右 Alt',
  Insert: 'Insert',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
}
const pcBindings = { ...PC_BIND_DEFAULTS }
const pcBindScreenEl = document.getElementById('pcbind-screen')
const pcBindGridEl = document.getElementById('pcbind-grid')
const pcBindMsgEl = document.getElementById('pcbind-msg')
const pcBindCloseBtn = document.getElementById('pcbind-close')
const pcBindDoneBtn = document.getElementById('pcbind-done')
const pcBindResetBtn = document.getElementById('pcbind-reset')
const pcBindMenuBtn = document.getElementById('pcbind-menu-btn')
const pcBindPauseBtn = document.getElementById('pcbind-pause-btn')
let pcCapturing = null

function pcKeyLabel(code) {
  if (!code) return '未设置'
  if (PC_MOUSE_LABELS[code]) return PC_MOUSE_LABELS[code]
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  if (code.startsWith('Numpad')) return `小键盘 ${code.slice(6)}`
  return PC_KEY_LABELS[code] || code
}

function pcValidCode(code) {
  return typeof code === 'string' && /^[A-Za-z0-9]{1,32}$/.test(code)
}

function loadPcBindings() {
  try {
    const raw = localStorage.getItem(PC_BIND_KEY)
    if (!raw) return
    const data = JSON.parse(raw)
    for (const action of PC_ACTION_ORDER) {
      const code = data && data[action]
      // 旧版本开火可能保存为空（当时鼠标左键固定开火），迁移为鼠标左键
      if (action === 'fire' && code === '') {
        pcBindings[action] = 'Mouse0'
        continue
      }
      // 暂停键默认由 L 改为 Esc，旧存档中的默认值一并迁移
      if (action === 'pause' && code === 'KeyL') {
        pcBindings[action] = 'Escape'
        continue
      }
      if (pcValidCode(code)) pcBindings[action] = code
    }
    // 旧存档把左右键存成 turnLeft / turnRight（1.9.5 的转向键），改名后迁移过来
    if (!pcValidCode(data && data.left) && pcValidCode(data && data.turnLeft)) pcBindings.left = data.turnLeft
    if (!pcValidCode(data && data.right) && pcValidCode(data && data.turnRight)) pcBindings.right = data.turnRight
    // 更早的存档（车体跟鼠标时代）没有左右键：旧道具键 E/D/C 迁到 C/V/B，和左右键撞车的挪回默认
    const hasLr = pcValidCode(data && (data.left || data.turnLeft)) || pcValidCode(data && (data.right || data.turnRight))
    if (!hasLr) {
      if (data && data.item1 === 'KeyE' && data.item2 === 'KeyD' && data.item3 === 'KeyC') {
        pcBindings.item1 = 'KeyC'
        pcBindings.item2 = 'KeyV'
        pcBindings.item3 = 'KeyB'
      }
      for (const action of ['item1', 'item2', 'item3']) {
        if (pcBindings[action] === pcBindings.left || pcBindings[action] === pcBindings.right) {
          pcBindings[action] = PC_BIND_DEFAULTS[action]
        }
      }
    }
  } catch {
    /* 忽略 */
  }
}

function savePcBindings() {
  try {
    localStorage.setItem(PC_BIND_KEY, JSON.stringify(pcBindings))
  } catch {
    /* 忽略 */
  }
}

function setPcBindMessage(text) {
  if (pcBindMsgEl) pcBindMsgEl.textContent = text || ''
}

function renderPcBindings() {
  if (!pcBindGridEl) return
  pcBindGridEl.innerHTML = PC_ACTION_ORDER.map((action) => {
    const active = pcCapturing === action
    const label = active ? '按下新按键…' : pcKeyLabel(pcBindings[action])
    return `<div class="pcbind-row"><span class="pcbind-name">${PC_ACTION_NAMES[action]}</span><button class="pcbind-key${active ? ' capturing' : ''}" data-action="${action}" type="button">${label}</button></div>`
  }).join('')
  syncPcSlotKeyLabels()
}

// 端游道具栏上的按键提示跟随自定义键位
function syncPcSlotKeyLabels() {
  const codes = [pcBindings.item1, pcBindings.item2, pcBindings.item3]
  for (let i = 0; i < pcSlotEls.length; i++) {
    const btn = pcSlotEls[i]
    const kbd = btn && btn.querySelector('kbd')
    if (kbd) kbd.textContent = pcKeyLabel(codes[i])
  }
}

function openPcBindings() {
  if (!pcBindScreenEl) return
  pcCapturing = null
  setPcBindMessage('')
  renderPcBindings()
  pcBindScreenEl.classList.remove('hidden')
  keys.clear()
  mouseHeld.clear()
  firing = false
  sfx('ui')
}

function closePcBindings() {
  pcCapturing = null
  if (pcBindScreenEl) pcBindScreenEl.classList.add('hidden')
  sfx('ui')
}

// 键位界面是否开着（团竞用它屏蔽自己的输入）
function isPcBindOpen() {
  return !!(pcBindScreenEl && !pcBindScreenEl.classList.contains('hidden'))
}

function resetPcBindings() {
  for (const action of PC_ACTION_ORDER) pcBindings[action] = PC_BIND_DEFAULTS[action]
  pcCapturing = null
  setPcBindMessage('')
  savePcBindings()
  renderPcBindings()
  keys.clear()
  mouseHeld.clear()
  firing = false
  sfx('ui')
}

// 捕获阶段优先处理：记录新按键，同时阻止游戏输入
addEventListener(
  'keydown',
  (e) => {
    if (!pcCapturing) {
      if (pcBindScreenEl && !pcBindScreenEl.classList.contains('hidden') && e.code === 'Escape') {
        closePcBindings()
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    e.preventDefault()
    e.stopPropagation()
    if (e.stopImmediatePropagation) e.stopImmediatePropagation()
    if (e.code === 'Escape') {
      // Esc 一般用于取消；正在绑定暂停键时，直接设为 Esc
      if (pcCapturing === 'pause') {
        pcBindings.pause = 'Escape'
        savePcBindings()
      }
      pcCapturing = null
      setPcBindMessage('')
      renderPcBindings()
      return
    }
    if (e.code === 'F11') {
      setPcBindMessage('F11 固定用于全屏，不能修改')
      return
    }
    if (PC_MODIFIER_CODES.has(e.code)) {
      setPcBindMessage('请按下字母、数字或功能键')
      return
    }
    const conflict = PC_ACTION_ORDER.find((action) => action !== pcCapturing && pcBindings[action] === e.code)
    if (conflict) {
      setPcBindMessage(`「${pcKeyLabel(e.code)}」已被「${PC_ACTION_NAMES[conflict]}」使用`)
      return
    }
    pcBindings[pcCapturing] = e.code
    pcCapturing = null
    keys.clear()
    firing = false
    savePcBindings()
    setPcBindMessage('')
    renderPcBindings()
    sfx('ui')
  },
  true
)

// 捕获鼠标按键：所有功能都可以绑定任意鼠标键（左键 / 中键 / 右键 / 侧键）
addEventListener(
  'mousedown',
  (e) => {
    if (!pcCapturing) return
    e.preventDefault()
    e.stopPropagation()
    if (e.stopImmediatePropagation) e.stopImmediatePropagation()
    const code = 'Mouse' + e.button
    const conflict = PC_ACTION_ORDER.find((action) => action !== pcCapturing && pcBindings[action] === code)
    if (conflict) {
      setPcBindMessage(`「${pcKeyLabel(code)}」已被「${PC_ACTION_NAMES[conflict]}」使用`)
      return
    }
    pcBindings[pcCapturing] = code
    pcCapturing = null
    keys.clear()
    mouseHeld.clear()
    firing = false
    savePcBindings()
    setPcBindMessage('')
    renderPcBindings()
    sfx('ui')
  },
  true
)

// 屏蔽鼠标按键的浏览器默认行为：右键菜单、中键滚动、侧键前进 / 后退
addEventListener(
  'mousedown',
  (e) => {
    if (e.button !== 0) e.preventDefault()
  },
  true
)
addEventListener(
  'mouseup',
  (e) => {
    if (e.button !== 0) e.preventDefault()
  },
  true
)
addEventListener(
  'auxclick',
  (e) => {
    if (e.button !== 0) e.preventDefault()
  },
  true
)
addEventListener('contextmenu', (e) => e.preventDefault(), true)

// 屏蔽双击 / 拖拽选中文字、拖放，以及右键拖动时的浏览器手势
addEventListener('selectstart', (e) => e.preventDefault(), true)
addEventListener('dragstart', (e) => e.preventDefault(), true)
addEventListener('dblclick', (e) => e.preventDefault(), true)
addEventListener(
  'mousemove',
  (e) => {
    if ((e.buttons & 2) !== 0) e.preventDefault()
  },
  { capture: true, passive: false }
)

if (pcBindGridEl) {
  pcBindGridEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.pcbind-key')
    if (!btn) return
    const action = btn.dataset.action
    if (!PC_ACTION_NAMES[action]) return
    pcCapturing = pcCapturing === action ? null : action
    setPcBindMessage(pcCapturing ? `请按下「${PC_ACTION_NAMES[action]}」的新按键（键盘或鼠标）` : '')
    renderPcBindings()
    sfx('ui')
  })
}
if (pcBindCloseBtn) pcBindCloseBtn.addEventListener('click', closePcBindings)
if (pcBindDoneBtn) pcBindDoneBtn.addEventListener('click', closePcBindings)
if (pcBindResetBtn) pcBindResetBtn.addEventListener('click', resetPcBindings)
if (pcBindMenuBtn) pcBindMenuBtn.addEventListener('click', openPcBindings)
if (pcBindPauseBtn) pcBindPauseBtn.addEventListener('click', openPcBindings)
syncPcSlotKeyLabels()
loadPcBindings()

// ---------- 输入 ----------

// 暂停菜单：L 打开/关闭
function togglePause() {
  if (!started || dead || transition > 0) return
  paused = !paused
  firing = false
  keys.clear()
  mouseHeld.clear()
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

// ---------- 团竞模式（测试） ----------
// 团竞复用关卡模式的下方状态栏 / 手机 HUD，只是内容换成对局数据
const tdmHudEls = {
  pcHp: document.getElementById('pc-hp'),
  pcWeapon: document.getElementById('pc-weapon'),
  pcAmmo: document.getElementById('pc-ammo'),
  pcTime: document.getElementById('pc-time'),
  mHp: document.getElementById('m-hp'),
  mAmmo: document.getElementById('m-ammo'),
  mTime: document.getElementById('m-time'),
  mWeapon: document.getElementById('m-weapon'),
  mLevel: document.getElementById('m-level'),
}
const tdmHudLast = new Map()
function tdmSet(el, key, text) {
  if (!el) return
  if (tdmHudLast.get(key) === text) return
  tdmHudLast.set(key, text)
  el.textContent = text
}
function tdmHud(info) {
  const mm = Math.floor(info.timeLeft / 60)
  const ss = String(Math.floor(info.timeLeft % 60)).padStart(2, '0')
  const hpTxt = `${Math.max(0, Math.round(info.hp))} / ${info.maxHp}`
  const ammoTxt = info.reloading ? '换弹中' : `${info.ammo} / ${info.mag}`
  const timeTxt = `${mm}:${ss}`
  tdmSet(tdmHudEls.pcHp, 'hp', hpTxt)
  tdmSet(tdmHudEls.pcWeapon, 'wp', info.weaponName)
  tdmSet(tdmHudEls.pcAmmo, 'am', ammoTxt)
  tdmSet(tdmHudEls.pcTime, 'tm', timeTxt)
  tdmSet(tdmHudEls.mHp, 'mhp', hpTxt)
  tdmSet(tdmHudEls.mAmmo, 'mam', ammoTxt)
  tdmSet(tdmHudEls.mTime, 'mtm', `⏱ ${timeTxt}`)
  tdmSet(tdmHudEls.mWeapon, 'mwp', info.weaponName)
  tdmSet(tdmHudEls.mLevel, 'mlv', `团竞 ${info.score.A} : ${info.score.B}`)
}

function startTdmMode() {
  if (tdmMode) return
  initAudio()
  sfx('ui')
  if (menuScreenEl) menuScreenEl.classList.add('hidden')
  document.body.classList.add('playing')
  document.body.classList.add('tdm-on')
  tdmHudLast.clear()
  tdmMode = createTdmMode({
    canvas,
    ctx,
    sfx: (name) => sfx(name),
    onExit: exitTdmMode,
    // 复用主游戏的坦克造型 + 当前皮肤 + 关卡模式的图块画法
    drawTank: drawTankFigure,
    playerLook: () => ({ pal: tankPalette(), skin: tankSkin, muzzle: skinMuzzle(tankSkin) }),
    drawTile: (kind, x, y, time) => drawTile(kind, x, y, time),
    tileTypes: T,
    // 复用手机端摇杆 / 瞄准杆的输入状态
    readTouch: () => ({
      moveActive: touchMove.active,
      moveX: touchMove.x,
      moveY: touchMove.y,
      moveAngle: touchMove.aim,
      aimActive: touchAim.active,
      aimUsed: touchAim.used,
      aimAngle: touchAim.angle,
      firingHeld: firing,
      scheme: controlScheme,
    }),
    // 自动开火开关与关卡模式共用一份状态
    autoFire: () => autoFire,
    toggleAutoFire: () => toggleAutoFire(),
    // 键位跟随关卡模式的按键设置
    bindings: () => pcBindings,
    // 暂停菜单里也能打开同一份键位设置；界面开着时团竞自身输入全部让路
    onOpenBindings: () => openPcBindings(),
    inputBlocked: () => isPcBindOpen(),
    onHud: tdmHud,
    // 团竞奖励：获胜 +5 金币，失败 / 平局 +1 金币（金币与关卡模式共用）
    onResult: (r) => {
      if (r && r.reward > 0) addCoins(r.reward)
    },
  })
}

function exitTdmMode() {
  if (!tdmMode) return
  tdmMode.destroy()
  tdmMode = null
  last = performance.now()
  document.body.classList.remove('playing')
  document.body.classList.remove('tdm-on')
  if (menuScreenEl) menuScreenEl.classList.remove('hidden')
  updateMenuStats()
  updateHud()
}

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
  // 键位编辑时屏蔽游戏按键，Esc 退出编辑
  if (layoutEditorEl && !layoutEditorEl.classList.contains('hidden')) {
    if (e.code === 'Escape') closeLayoutEditor()
    return
  }
  // 教程打开时屏蔽游戏按键，Esc 可关闭
  if (tutorialScreenEl && !tutorialScreenEl.classList.contains('hidden')) {
    if (e.code === 'Escape') closeTutorial()
    return
  }
  if (pcBindScreenEl && !pcBindScreenEl.classList.contains('hidden')) return
  if (tdmMode) return // 团竞模式自己处理按键
  if (!started) return
  if (dead || transition > 0) return
  if (e.code === pcBindings.pause && !e.repeat) {
    togglePause()
    return
  }
  if (paused) return
  // 前后左右都是「按住持续生效」，由 update 每帧组合成八方向
  if (
    e.code === pcBindings.forward ||
    e.code === pcBindings.backward ||
    e.code === pcBindings.left ||
    e.code === pcBindings.right
  ) {
    keys.add(e.code)
    e.preventDefault()
  }
  // 可选的键盘开火键；鼠标左键仍可开火
  if (pcBindings.fire && e.code === pcBindings.fire && !e.repeat) {
    firing = true
    e.preventDefault()
  }
  if (e.code === pcBindings.reload && !e.repeat) startReload()
  // 数字键 1-6 直接切换武器（测试阶段全部解锁）
  if (/^Digit[1-6]$/.test(e.code) && !e.repeat) setWeapon(Number(e.code.slice(5)) - 1)
  if (e.code === pcBindings.item1 && !e.repeat) useItem(0)
  if (e.code === pcBindings.item2 && !e.repeat) useItem(1)
  if (e.code === pcBindings.item3 && !e.repeat) useItem(2)
})
addEventListener('keyup', (e) => {
  keys.delete(e.code)
  if (pcBindings.fire && e.code === pcBindings.fire) firing = false
})
addEventListener('blur', () => {
  keys.clear()
  mouseHeld.clear()
  firing = false
})
// 滚轮切换武器（端游）：向下滚下一把，向上滚上一把
canvas.addEventListener(
  'wheel',
  (e) => {
    if (layoutEditorEl && !layoutEditorEl.classList.contains('hidden')) return
    if (tutorialScreenEl && !tutorialScreenEl.classList.contains('hidden')) return
    if (pcBindScreenEl && !pcBindScreenEl.classList.contains('hidden')) return
    if (tdmMode) return
    if (!canControl()) return
    e.preventDefault()
    cycleWeapon(e.deltaY > 0 ? 1 : -1)
  },
  { passive: false }
)
// 离开页面时保留累计游玩时间
addEventListener('pagehide', savePlayTime)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') savePlayTime()
})

// 鼠标在浏览器窗口任意位置都能瞄准（不再局限在地图画布内）
function setMouseFromEvent(e) {
  const r = canvas.getBoundingClientRect()
  mouse.x = (e.clientX - r.left) * (canvas.width / r.width)
  mouse.y = (e.clientY - r.top) * (canvas.height / r.height)
}

addEventListener('mousemove', setMouseFromEvent, { passive: true })

// 点在界面控件（按钮 / 菜单 / 弹层）上时不参与开火，避免误触
const UI_HIT_SELECTOR =
  'button, a, input, select, textarea, .menu-screen, .help-screen, .pause-screen, .death-screen, ' +
  '.settings-screen, .sound-screen, .shop-screen, .skin-screen, .upgrade-screen, .tutorial-screen, ' +
  '.layout-editor, .trophy-toy'
function isUiHit(el) {
  return !!(el && el.closest && el.closest(UI_HIT_SELECTOR))
}

// PC：所有功能都可以绑定鼠标按键
function pcActionForMouse(button) {
  return PC_ACTION_ORDER.find((action) => pcBindings[action] === 'Mouse' + button) || null
}

addEventListener(
  'mousedown',
  (e) => {
    if (pcCapturing) return
    if (pcBindScreenEl && !pcBindScreenEl.classList.contains('hidden')) return
    if (isLayoutEditing()) return
    if (tutorialScreenEl && !tutorialScreenEl.classList.contains('hidden')) return
    if (tdmMode) return // 团竞模式自己处理鼠标
    if (!started || dead || transition > 0) return
    if (isUiHit(e.target)) return

    const code = 'Mouse' + e.button
    const action = pcActionForMouse(e.button)

    if (action === 'pause') {
      togglePause()
      e.preventDefault()
      return
    }
    if (paused || !action) return

    mouseHeld.add(code)
    setMouseFromEvent(e)

    if (action === 'fire') firing = true
    else if (action === 'reload') startReload()
    else if (action === 'item1') useItem(0)
    else if (action === 'item2') useItem(1)
    else if (action === 'item3') useItem(2)
    // forward / backward 由 mouseHeld 在 update 中持续判断

    e.preventDefault()
  },
  true
)

addEventListener(
  'mouseup',
  (e) => {
    const code = 'Mouse' + e.button
    if (!mouseHeld.has(code)) return
    mouseHeld.delete(code)
    if (pcBindings.fire === code) firing = false
  },
  true
)

// ---------- 手机端触控 ----------

// 用户第一次操作时启动音频（浏览器要求手势后才能出声）
addEventListener('pointerdown', initAudio)
addEventListener('keydown', initAudio)

function canControl() {
  // 团竞模式下也让触控摇杆/按钮生效（PvE 的 update 已经被 tdmMode 拦掉，不会串味）
  if (tdmMode) return true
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

// 右摇杆：按住即瞄准，拖动控制炮筒方向，松手开火（或释放选中技能）
// 手机上右半屏任意位置按下都能拖动，按下点即摇杆中心，不再要求精确点中摇杆
if (aimStickEl) {
  let aimPointer = null
  let aimOriginX = 0
  let aimOriginY = 0
  const knob = aimKnobEl
  const AIM_DEAD_ZONE = 10
  const KNOB_TRAVEL = 34
  const moveKnob = (dx, dy) => {
    if (!knob) return
    const len = Math.hypot(dx, dy)
    let kx = dx
    let ky = dy
    if (len > KNOB_TRAVEL && len > 0) {
      kx = (dx / len) * KNOB_TRAVEL
      ky = (dy / len) * KNOB_TRAVEL
    }
    knob.style.transform = `translate(${kx}px, ${ky}px)`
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
    // 团竞模式自己按「按住开火 / 松手蓄力发射」处理，这里不能替 PvE 打一发
    if (tdmMode) {
      if (tdmMode.onTouchRelease) tdmMode.onTouchRelease()
      return
    }
    if (!shouldFire) {
      // 取消蓄力（不发射）
      if (armedSlot < 0 && weapon().charge) {
        chargeHeld = false
        chargeT = 0
        lastChargeTick = -1
        updateHud()
      }
      return
    }
    if (armedSlot >= 0) {
      // 有选中技能：松手释放技能
      releaseSkill()
    } else {
      // 松手发出方向为最后瞄准方向：蓄力武器按当前蓄力发射（射程随蓄力提升），普通武器打一发
      player.turret = touchAim.used ? touchAim.angle : player.turret
      if (weapon().charge) {
        chargeHeld = false
        tryShootCharged()
        lastChargeTick = -1
        updateHud()
      } else {
        tryShootOnce()
      }
    }
  }
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return
    if (!canControl() || aimPointer !== null) return
    const t = e.target
    // 按钮、菜单、图例等交互区域保持原逻辑，不当作瞄准
    if (t && t.closest && t.closest('button, #joystick, .menu-screen, .help-screen, .pause-screen, .death-screen, .tutorial-screen, .layout-editor, .m-side, .m-hud, .m-pause')) return
    // 默认只把右半屏当作瞄准区；摇杆本身无论被自定义到哪里都可以用
    const onStick = t && t.closest && t.closest('#aim-stick')
    if (!onStick && e.clientX < window.innerWidth * 0.5) return
    aimPointer = e.pointerId
    aimOriginX = e.clientX
    aimOriginY = e.clientY
    // 方案二：右手按住即持续开火，炮筒方向由左摇杆决定
    if (controlScheme === 2 && armedSlot < 0) {
      firing = true
      touchAim.active = false
      touchAim.used = false
      buzz()
      if (e.cancelable) e.preventDefault()
      return
    }
    touchAim.active = true
    touchAim.used = false
    touchAim.x = 0
    touchAim.y = 0
    moveKnob(0, 0)
    // 按住只瞄准，不自动开火
    firing = false
    buzz()
    if (e.cancelable) e.preventDefault()
  }, { passive: false })
  document.addEventListener('pointermove', (e) => {
    if (aimPointer !== e.pointerId) return
    if (controlScheme === 2 && armedSlot < 0) return
    const dx = e.clientX - aimOriginX
    const dy = e.clientY - aimOriginY
    const len = Math.hypot(dx, dy)
    if (len > AIM_DEAD_ZONE) {
      touchAim.angle = Math.atan2(dy, dx)
      touchAim.used = true
      touchAim.x = dx / len
      touchAim.y = dy / len
    }
    moveKnob(dx, dy)
    if (e.cancelable) e.preventDefault()
  }, { passive: false })
  document.addEventListener('pointerup', (e) => {
    if (aimPointer !== e.pointerId) return
    // 方案二：松手停火，不额外发射
    if (controlScheme === 2 && armedSlot < 0) {
      aimPointer = null
      firing = false
      return
    }
    finishAim(true)
  })
  document.addEventListener('pointercancel', (e) => {
    if (aimPointer !== e.pointerId) return
    if (controlScheme === 2 && armedSlot < 0) {
      aimPointer = null
      firing = false
      return
    }
    finishAim(false)
  })
}
// 换弹 / 道具改为 pointerdown：摇杆按住时也能同时触发
if (reloadBtn) {
  reloadBtn.addEventListener('pointerdown', (e) => {
    if (tdmMode) {
      tdmMode.reloadPlayer()
      buzz()
      e.preventDefault()
      return
    }
    if (!canControl()) return
    startReload()
    buzz()
    e.preventDefault()
  })
}
// 手机端切换武器：点一下切到下一把；武器体验未解锁时改为唤起分享解锁
if (mobileWeaponEl) {
  mobileWeaponEl.addEventListener('pointerdown', (e) => {
    if (tdmMode) {
      tdmMode.nextWeapon()
      buzz()
      e.preventDefault()
      return
    }
    if (!canControl()) return
    buzz()
    if (!weaponPassActive()) {
      showToast('分享游戏即可解锁全部武器到次日 0 点')
      shareGame(false)
    } else {
      cycleWeapon()
    }
    e.preventDefault()
  })
}
// 手机端暂停键：等同 PC 端 L 键（继续游戏 / 重来）
if (pauseBtn) {
  pauseBtn.addEventListener('pointerdown', (e) => {
    if (tdmMode) {
      buzz()
      tdmMode.togglePause()
      e.preventDefault()
      return
    }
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

// ---------- 手机键位自定义 / 两侧图例收缩 ----------

const MOBILE_LAYOUT_KEY = 'tank_mobile_layout_v1'
const LEGEND_COLLAPSE_KEY = 'tank_legend_collapsed_v1'
const layoutWidgets = {
  joystick: document.getElementById('joystick'),
  fire: document.getElementById('aim-stick'),
  reload: document.getElementById('reload-btn'),
  slotE: document.getElementById('m-slot-e'),
  slotD: document.getElementById('m-slot-d'),
  slotC: document.getElementById('m-slot-c'),
  hp: document.getElementById('m-hp'),
  ammo: document.getElementById('m-ammo'),
  time: document.getElementById('m-time'),
}
const layoutBtn = document.getElementById('layout-btn')
const layoutMenuBtn = document.getElementById('layout-menu-btn')
// 自动开火：按住右摇杆瞄准时，虚线碰到敌人就自动射击
const AUTO_FIRE_KEY = 'tank_auto_fire'
const autoFireBtn = document.getElementById('autofire-btn')
// 默认开启自动开火；玩家在暂停菜单手动关闭后会记住选择
let autoFire = true
try {
  const raw = localStorage.getItem(AUTO_FIRE_KEY)
  if (raw !== null && raw !== '') autoFire = raw === '1'
} catch {
  /* 忽略 */
}
function updateAutoFireBtn() {
  if (!autoFireBtn) return
  autoFireBtn.textContent = `自动开火：${autoFire ? '开' : '关'}`
  autoFireBtn.classList.toggle('on', autoFire)
}
// 团竞模式也用同一个自动开火开关
function toggleAutoFire() {
  autoFire = !autoFire
  try {
    localStorage.setItem(AUTO_FIRE_KEY, autoFire ? '1' : '0')
  } catch {
    /* 忽略 */
  }
  updateAutoFireBtn()
  sfx('ui')
  return autoFire
}
updateAutoFireBtn()
if (autoFireBtn) {
  autoFireBtn.addEventListener('click', () => {
    toggleAutoFire()
  })
}
const layoutEditorEl = document.getElementById('layout-editor')
const layoutDoneBtn = document.getElementById('layout-done')
const layoutResetBtn = document.getElementById('layout-reset')
const layoutPicksEl = document.getElementById('layout-picks')
const layoutHintEl = document.getElementById('layout-hint')
// 每个控件的位移（相对原位置的 vw / vh 百分比）
const layoutPos = {}
let layoutDrag = null
let layoutSelected = null
const layoutZHosts = new Set()
// 从主界面进入编辑时暂时隐藏主界面，完成后恢复
let layoutFromMenu = false

function layoutClamp(v, min, max) {
  return Math.max(min, Math.min(max, v))
}

function applyWidgetLayout(key) {
  const el = layoutWidgets[key]
  if (!el) return
  const p = layoutPos[key]
  if (!p || (!p.x && !p.y)) {
    el.style.transform = ''
    return
  }
  el.style.transform = `translate(${p.x.toFixed(2)}vw, ${p.y.toFixed(2)}vh)`
}

function applyMobileLayout() {
  for (const key of Object.keys(layoutWidgets)) applyWidgetLayout(key)
}

function renderLayoutPicks() {
  if (!layoutPicksEl) return
  layoutPicksEl.innerHTML = Object.keys(layoutWidgets).map((key) => {
    const el = layoutWidgets[key]
    if (!el) return ''
    const label = el.dataset.layoutLabel || key
    return `<button class="layout-pick${layoutSelected === key ? ' active' : ''}" data-pick="${key}" type="button">${label}</button>`
  }).join('')
}

function clearLayoutSelection() {
  if (layoutSelected) {
    const el = layoutWidgets[layoutSelected]
    if (el) {
      el.classList.remove('layout-selected')
      el.style.zIndex = ''
    }
  }
  layoutSelected = null
  for (const host of layoutZHosts) host.style.zIndex = ''
  layoutZHosts.clear()
  if (layoutHintEl) layoutHintEl.textContent = '拖动控件调整位置，或点下方名称选择'
  renderLayoutPicks()
}

// 选中控件并抬到最上层，避免被其他 UI 盖住后无法拖动
function selectLayoutWidget(key) {
  const el = layoutWidgets[key]
  if (!el) return
  clearLayoutSelection()
  layoutSelected = key
  el.classList.add('layout-selected')
  const host = el.closest('.m-hud, .m-controls') || el
  host.style.zIndex = '210'
  layoutZHosts.add(host)
  el.style.zIndex = '220'
  if (layoutHintEl) layoutHintEl.textContent = `已选中「${el.dataset.layoutLabel || key}」，拖动它调整位置`
  renderLayoutPicks()
}

function saveMobileLayout() {
  try {
    localStorage.setItem(MOBILE_LAYOUT_KEY, JSON.stringify(layoutPos))
  } catch {
    /* 忽略 */
  }
}

// 读取上次保存的键位
try {
  const raw = localStorage.getItem(MOBILE_LAYOUT_KEY)
  if (raw) {
    const data = JSON.parse(raw)
    for (const key of Object.keys(layoutWidgets)) {
      const v = data && data[key]
      if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) {
        layoutPos[key] = { x: layoutClamp(v.x, -60, 60), y: layoutClamp(v.y, -60, 60) }
      }
    }
  }
} catch {
  /* 忽略 */
}
applyMobileLayout()

function isLayoutEditing() {
  return !!layoutEditorEl && !layoutEditorEl.classList.contains('hidden')
}

function openLayoutEditor(fromMenu = false) {
  if (!layoutEditorEl) return
  layoutFromMenu = !!fromMenu
  if (layoutFromMenu && menuScreenEl) menuScreenEl.classList.add('hidden')
  layoutEditorEl.classList.remove('hidden')
  document.body.classList.add('layout-edit')
  applyMobileLayout()
  clearLayoutSelection()
  sfx('ui')
}

function finishLayoutDrag() {
  if (!layoutDrag) return
  const { el, pointerId } = layoutDrag
  if (el) {
    el.classList.remove('dragging')
    try {
      el.releasePointerCapture(pointerId)
    } catch {
      /* 忽略 */
    }
  }
  layoutDrag = null
  saveMobileLayout()
}

function closeLayoutEditor() {
  finishLayoutDrag()
  clearLayoutSelection()
  const fromMenu = layoutFromMenu
  layoutFromMenu = false
  if (layoutEditorEl) layoutEditorEl.classList.add('hidden')
  document.body.classList.remove('layout-edit')
  if (fromMenu && menuScreenEl) {
    menuScreenEl.classList.remove('hidden')
    updateMenuStats()
  }
  saveMobileLayout()
  sfx('ui')
}

// 捕获阶段拦截控件自身的触摸操作，只做拖动
function onLayoutPointerDown(e) {
  if (!isLayoutEditing()) return
  const el = e.target && e.target.closest ? e.target.closest('[data-layout-key]') : null
  if (!el) return
  const key = el.dataset.layoutKey
  if (!layoutWidgets[key]) return
  e.preventDefault()
  e.stopPropagation()
  if (e.stopImmediatePropagation) e.stopImmediatePropagation()
  selectLayoutWidget(key)
  const rect = el.getBoundingClientRect()
  const p = layoutPos[key] || { x: 0, y: 0 }
  layoutDrag = {
    key,
    el,
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    startPX: p.x,
    startPY: p.y,
    rect,
    vw: innerWidth,
    vh: innerHeight,
  }
  el.classList.add('dragging')
  try {
    el.setPointerCapture(e.pointerId)
  } catch {
    /* 忽略 */
  }
}

function onLayoutPointerMove(e) {
  if (!layoutDrag) return
  e.preventDefault()
  const d = layoutDrag
  const dx = e.clientX - d.startX
  const dy = e.clientY - d.startY
  // 限制在屏幕内，避免把控件拖出可视区域
  const margin = 4
  const minDx = margin - d.rect.left
  const maxDx = d.vw - margin - d.rect.right
  const minDy = margin - d.rect.top
  const maxDy = d.vh - margin - d.rect.bottom
  const cdx = layoutClamp(dx, minDx, maxDx)
  const cdy = layoutClamp(dy, minDy, maxDy)
  layoutPos[d.key] = {
    x: layoutClamp(d.startPX + (cdx / d.vw) * 100, -60, 60),
    y: layoutClamp(d.startPY + (cdy / d.vh) * 100, -60, 60),
  }
  applyWidgetLayout(d.key)
}

function onLayoutPointerUp(e) {
  if (!layoutDrag) return
  if (e && e.pointerId != null && layoutDrag.pointerId != null && e.pointerId !== layoutDrag.pointerId) return
  e.preventDefault()
  e.stopPropagation()
  if (e.stopImmediatePropagation) e.stopImmediatePropagation()
  finishLayoutDrag()
}

addEventListener('pointerdown', onLayoutPointerDown, true)
addEventListener('pointermove', onLayoutPointerMove, { capture: true, passive: false })
addEventListener('pointerup', onLayoutPointerUp, true)
addEventListener('pointercancel', onLayoutPointerUp, true)

if (layoutBtn) {
  layoutBtn.addEventListener('click', () => {
    if (!started) return
    openLayoutEditor(false)
  })
}
if (layoutMenuBtn) {
  layoutMenuBtn.addEventListener('click', () => openLayoutEditor(true))
}
if (layoutDoneBtn) layoutDoneBtn.addEventListener('click', closeLayoutEditor)
if (layoutResetBtn) {
  layoutResetBtn.addEventListener('click', () => {
    for (const key of Object.keys(layoutWidgets)) delete layoutPos[key]
    applyMobileLayout()
    saveMobileLayout()
    sfx('ui')
  })
}
if (layoutPicksEl) {
  layoutPicksEl.addEventListener('click', (e) => {
    const pick = e.target.closest('.layout-pick')
    if (!pick) return
    const key = pick.dataset.pick
    if (!layoutWidgets[key]) return
    if (layoutSelected === key) clearLayoutSelection()
    else selectLayoutWidget(key)
    sfx('ui')
  })
}

// 两侧图例收缩
const legendState = { left: false, right: false }
try {
  const raw = localStorage.getItem(LEGEND_COLLAPSE_KEY)
  if (raw) {
    const data = JSON.parse(raw)
    legendState.left = !!data.left
    legendState.right = !!data.right
  }
} catch {
  /* 忽略 */
}

function applyLegendState() {
  for (const side of ['left', 'right']) {
    const box = document.getElementById(`m-side-${side}`)
    if (!box) continue
    box.classList.toggle('collapsed', !!legendState[side])
    const head = box.querySelector('.m-side-head')
    if (head) head.setAttribute('aria-expanded', String(!legendState[side]))
  }
}
applyLegendState()

for (const head of document.querySelectorAll('.m-side-head')) {
  head.addEventListener('click', () => {
    const side = head.dataset.side
    if (side !== 'left' && side !== 'right') return
    legendState[side] = !legendState[side]
    applyLegendState()
    try {
      localStorage.setItem(LEGEND_COLLAPSE_KEY, JSON.stringify(legendState))
    } catch {
      /* 忽略 */
    }
    sfx('ui')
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

// 范围伤害：高爆弹命中后对周围敌人造成伤害
function splashDamage(x, y, radius, dmg, exclude) {
  for (const e of [...enemies]) {
    if (e === exclude) continue
    if (Math.hypot(e.x - x, e.y - y) <= radius + e.radius) damageEnemy(e, dmg)
  }
  burst(x, y, '#ffb066', 18)
}

function shoot(rangeOverride = 0) {
  const a = player.turret
  const w = weapon()
  const muzzle = tankSkin === SKIN_MOSQUITO ? 39 : tankSkin === SKIN_AP ? 33 : 23
  bullets.push({
    x: player.x + Math.cos(a) * muzzle,
    y: player.y + Math.sin(a) * muzzle,
    vx: Math.cos(a) * BULLET_SPEED,
    vy: Math.sin(a) * BULLET_SPEED,
    traveled: 0,
    damage: w.damage,
    maxRange: rangeOverride > 0 ? rangeOverride : playerRange(),
    splash: w.splash ? w.splash * TILE : 0,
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
  spendDurability('range', 1)
  fireCd = weapon().interval
  if (infiniteAmmoTimer > 0) {
    updateHud()
  } else {
    ammo--
    if (ammo === 0) startReload()
    else updateHud()
  }
  return true
}

// 蓄力武器的当前射程：按蓄力进度在基础射程与满蓄力射程之间插值
function chargedRange() {
  const w = weapon()
  if (!w.charge) return 0
  const t = Math.min(1, chargeT / CHARGE_TIME)
  return TILE * (w.range + (w.chargeRange - w.range) * t)
}

// 蓄力武器发射：松手或自动开火蓄满时调用
function tryShootCharged() {
  const w = weapon()
  if (!w.charge) return false
  // 射速上限：蓄力武器松手发射也要走开火间隔，
  // 否则连点（按下立刻松开）就能绕开 interval 变成机关枪
  if (fireCd > 0) return false
  const canShoot = infiniteAmmoTimer > 0 || (!reloading && ammo > 0)
  if (!canShoot) {
    if (!reloading && ammo === 0) {
      sfx('empty')
      startReload()
    }
    chargeT = 0
    return false
  }
  shoot(chargedRange())
  spendDurability('range', 1)
  fireCd = w.interval
  if (infiniteAmmoTimer > 0) {
    updateHud()
  } else {
    ammo--
    if (ammo === 0) startReload()
    else updateHud()
  }
  chargeT = 0
  return true
}

// 沿瞄准方向到指定距离之间是否有挡住子弹的格子（墙 / 箱子 / 推箱 / 关闭的门）
function aimLineBlocked(dist) {
  const steps = Math.ceil(dist / 8)
  if (steps < 1) return false
  const ax = Math.cos(player.turret)
  const ay = Math.sin(player.turret)
  for (let s = 1; s < steps; s++) {
    const x = player.x + ax * ((dist * s) / steps)
    const y = player.y + ay * ((dist * s) / steps)
    if (bulletHit(x, y)) return true
  }
  return false
}

// 瞄准虚线（沿炮筒方向、长度不超过射程）是否与敌人重叠：自动开火判定
function aimLineHitsEnemy() {
  if (!player) return false
  return rayHits({
    x: player.x,
    y: player.y,
    angle: player.turret,
    range: playerRange(),
    targets: enemies,
    pad: 3,
    blockedAt: (d) => aimLineBlocked(d),
  })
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
        if (b.traveled > (b.maxRange || playerRange())) {
          gone = true
          break
        }
      }
      const hit = bulletHit(b.x, b.y)
      if (!hit) {
        const foe = enemies.find((e) => Math.hypot(b.x - e.x, b.y - e.y) < e.radius + 3)
        if (foe) {
          damageEnemy(foe, b.damage || 1)
          // 高爆弹：命中点周围再造成一次范围伤害
          if (b.splash) splashDamage(b.x, b.y, b.splash, Math.round((b.damage || 30) * 0.6), foe)
          burst(b.x, b.y, foe.type === 'boss' ? '#e06a9a' : '#e07a7a', 6)
          gone = true
          break
        }
        continue
      }

      // 重炮：直接摧毁门、推箱、墙和可打碎的箱子
      if (b.heavy) {
        if (hit.i !== undefined) {
          if (map.tiles[hit.i] === T.BOX) addBrokenBox()
          map.tiles[hit.i] = T.FLOOR
          burst(b.x, b.y, '#ffcf8a', 12)
          sfx('heavyHit')
        }
        gone = true
        break
      }

      if (hit.type === 'box') {
        map.tiles[hit.i] = T.FLOOR
        addBrokenBox()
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
      hitFlash: 0, fireCd: 0.8 + Math.random(), aggro: false,
    }
  }
  return {
    ...base, type: 'melee', radius: 12, hp: ENEMY_HP, maxHp: ENEMY_HP, speed: MELEE_SPEED,
    hitFlash: 0, aggro: false,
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

  // 新手教程第 1 关：不刷怪，只留出生点和交互门
  if (tutorialRun && level === 1) return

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

// 进入攻击状态：玩家进入初始索敌范围（6 格）或被受击时锁定，之后不再解除
function updateEnemyAggro(e) {
  if (e.type === 'boss' || e.aggro) return
  if (Math.hypot(player.x - e.x, player.y - e.y) <= ENEMY_AGGRO_RANGE) e.aggro = true
}

// 敌人寻路可通行的格子（与 enemyHitsSolid 保持一致）
function enemyTileBlocked(i) {
  const tile = map.tiles[i]
  return tile === T.WALL || tile === T.BOX || tile === T.CRATE || tile === T.PIT ||
    (tile === T.DOOR && !doorOpen)
}

// 没有视线时用 BFS 找路：返回从敌人所在格到玩家所在格的下一段路径（格序号）
function findEnemyPath(e) {
  const w = map.w
  const h = map.h
  const sx = Math.floor(e.x / TILE)
  const sy = Math.floor(e.y / TILE)
  const tx = Math.floor(player.x / TILE)
  const ty = Math.floor(player.y / TILE)
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null
  if (tx < 0 || ty < 0 || tx >= w || ty >= h) return null
  const start = sy * w + sx
  const goal = ty * w + tx
  if (start === goal) return []

  const total = w * h
  const prev = new Int32Array(total).fill(-1)
  const seen = new Uint8Array(total)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0
  queue[tail++] = start
  seen[start] = 1

  let found = false
  while (head < tail) {
    const cur = queue[head++]
    if (cur === goal) {
      found = true
      break
    }
    const cx = cur % w
    const cy = (cur / w) | 0
    const nexts = [cur - w, cur + w, cur - 1, cur + 1]
    for (let k = 0; k < 4; k++) {
      const ni = nexts[k]
      if (ni < 0 || ni >= total) continue
      // 左右移动时避免跨行
      if ((k === 2 && cx === 0) || (k === 3 && cx === w - 1)) continue
      if (seen[ni]) continue
      if (ni !== goal && enemyTileBlocked(ni)) continue
      seen[ni] = 1
      prev[ni] = cur
      queue[tail++] = ni
    }
  }
  if (!found) return null

  const path = []
  for (let cur = goal; cur !== start && cur >= 0; cur = prev[cur]) path.push(cur)
  path.reverse()
  return path
}

// 追击：有视线直接扑向玩家，否则沿 BFS 路径穿过走廊（受击仇恨不会丢）
function chaseStep(e, dt, speed) {
  if (hasLineOfSight(e.x, e.y, player.x, player.y)) {
    e.path = null
    moveEnemyToward(e, player.x, player.y, speed, dt)
    return
  }
  e.pathCd = (e.pathCd || 0) - dt
  if (e.pathCd <= 0 || !e.path) {
    e.pathCd = 0.4
    e.path = findEnemyPath(e)
  }
  const next = e.path && e.path.length ? e.path[0] : -1
  if (next < 0) {
    moveEnemyToward(e, player.x, player.y, speed, dt)
    return
  }
  const c = tileCenterOf(next)
  moveEnemyToward(e, c.x, c.y, speed, dt)
  if (Math.hypot(c.x - e.x, c.y - e.y) < TILE * 0.25) e.path.shift()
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
  // 未进入攻击状态时限制在出生房间内；仇恨锁定后可以追出房间
  if (e.room && !e.aggro) {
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
  updateEnemyAggro(e)
  if (e.aggro) {
    chaseStep(e, dt, e.speed)
  } else {
    wanderStep(e, dt)
  }
}

function updateRanged(e, dt) {
  updateEnemyAggro(e)
  const dist = Math.hypot(player.x - e.x, player.y - e.y)
  const los = hasLineOfSight(e.x, e.y, player.x, player.y)
  e.fireCd -= dt

  if (!e.aggro) {
    wanderStep(e, dt)
    return
  }

  if (dist > RANGED_RANGE || !los) chaseStep(e, dt, e.speed)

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
        damagePlayer(RANGED_DAMAGE)
        dead = true
        break
      }
    }
    if (dead) enemyBullets.splice(k, 1)
    if (diedThisFrame) return
  }
}

function damagePlayer(n = 1) {
  if (spawnShield > 0 || invuln > 0 || diedThisFrame) return
  hp -= n
  spendDurability('hp', 1)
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
  if (perp < player.radius + 6) damagePlayer(BOSS_LASER_DAMAGE)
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
    // 别把通往终点的路彻底封死；门可以踩开关打开，按可通行评估
    if (!canReach(map.goal, true)) {
      map.tiles[i] = T.FLOOR
    } else {
      const c = tileCenterOf(i)
      burst(c.x, c.y, '#5a4a3a', 10)
    }
  }
}

// BOSS 每次发射激光后，在附近召唤一个随机小兵
function spawnBossMinion(e) {
  const candidates = []
  const addTile = (i) => {
    if (i < 0 || i >= map.tiles.length) return
    if (map.tiles[i] !== T.FLOOR) return
    const c = tileCenterOf(i)
    // 不要贴脸刷在玩家身上，也不要和其他敌人重叠
    if (Math.hypot(c.x - player.x, c.y - player.y) < TILE * 2) return
    if (enemies.some((o) => Math.hypot(c.x - o.x, c.y - o.y) < TILE)) return
    candidates.push(i)
  }

  // 优先在 BOSS 所在房间生成
  for (const i of e.roomTiles || []) addTile(i)
  if (!candidates.length) {
    for (let i = 0; i < map.tiles.length; i++) addTile(i)
  }
  if (!candidates.length) return

  const i = candidates[Math.floor(Math.random() * candidates.length)]
  const type = Math.random() < 0.6 ? 'melee' : 'ranged'
  const roomData = e.room ? { room: e.room, tiles: e.roomTiles } : null
  enemies.push(makeEnemy(type, i, roomData))
  const c = tileCenterOf(i)
  burst(c.x, c.y, '#e0a0ff', 14)
  sfx('summon')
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
      // 每次激光都召唤一个随机小兵
      spawnBossMinion(e)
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

  // 近战怪与玩家重叠超过一半：自爆造成高额伤害，自身同归于尽
  for (const e of [...enemies]) {
    if (e.type !== 'melee') continue
    const d = Math.hypot(e.x - player.x, e.y - player.y)
    const overlap = (player.radius + e.radius - d) / (2 * Math.min(player.radius, e.radius))
    if (overlap > 0.5) {
      const hpBefore = hp
      const ex = e.x
      const ey = e.y
      damagePlayer(MELEE_DAMAGE)
      // 自爆移除该近战兵
      const idx = enemies.indexOf(e)
      if (idx >= 0) enemies.splice(idx, 1)
      burst(ex, ey, '#ffb066', 22)
      sfx('bomb')
      if (diedThisFrame) return
      if (hp < hpBefore) unlockAchievement('heavy')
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
  if (tdmMode) return // 团竞模式接管时主游戏完全不推进
  diedThisFrame = false

  // 主界面期间不推进游戏逻辑
  if (!started) return

  if (transition > 0) {
    transition -= dt
    // 黑屏到一半时先生成下一关，剩下的时间用来渐显
    if (!transitionAdvanced && transition <= TRANSITION_FADE_OUT) {
      transitionAdvanced = true
      level++
      addCoins(1)
      checkLevelAchievements()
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
      saveProgress()
    }
    if (transition <= 0) {
      transition = 0
      transitionAdvanced = false
      // 渐变结束、能操作了，才开始算开局无敌（也是可换枪窗口）
      spawnShield = SPAWN_SHIELD_TIME
    }
    return
  }

  if (dead || paused) return

  // 开局无敌倒计时（这段时间不掉血，也是唯一能换枪的窗口）
  if (spawnShield > 0) spawnShield = Math.max(0, spawnShield - dt)

  // 计时器：只在正常游玩时累加
  levelTime += dt
  totalTime += dt
  totalPlayTime += dt
  playSaveAcc += dt
  if (playSaveAcc >= 5) {
    playSaveAcc = 0
    savePlayTime()
    saveRunProgress()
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

  // 移动 / 车体 / 瞄准的换算统一来自 input.js（团竞用的是同一份）
  // 键盘 WASD 组合出八方向移动，车头朝移动方向；炮塔另外跟鼠标
  const mv = readMove({ keys, mouseHeld, bindings: pcBindings, touchMove })
  if (touchMove.used) player.angle = touchMove.aim
  else if (mv.move) player.angle = mv.heading

  // 炮塔：桌面跟鼠标，手机跟右摇杆（没拖过就跟车体）
  const aimFallback = isTouchDevice()
    ? player.angle
    : Math.atan2(mouse.y - player.y, mouse.x - player.x)
  player.turret = readAim(touchAim, aimFallback)

  // 车体视觉角度平滑转向，实际移动方向仍然即时响应
  let bodyDiff = player.angle - bodyAngle
  bodyDiff = Math.atan2(Math.sin(bodyDiff), Math.cos(bodyDiff))
  bodyAngle += bodyDiff * Math.min(1, BODY_TURN_RATE * dt)

  const prevX = player.x
  const prevY = player.y
  const speedMul = (slowTimer > 0 ? 0.2 : 1) * (chargeHeld ? CHARGE_MOVE_MUL : 1)
  let targetVel = 0
  if (mv.fromStick) targetVel = player.speed * speedMul * mv.throttle
  else if (mv.move) targetVel = player.speed * speedMul
  const accel =
    (Math.abs(targetVel) > Math.abs(moveVel) ? MOVE_ACCEL_RATE : MOVE_DECEL_RATE) * player.speed * dt
  moveVel = approach(moveVel, targetVel, accel)
  if (Math.abs(moveVel) > 0.5) {
    const step = moveVel * dt
    // 分轴移动，贴墙时可以沿墙滑动；撞到推箱会尝试推动
    moveAxis(Math.cos(player.angle) * step, 0)
    moveAxis(0, Math.sin(player.angle) * step)
  }
  // 移速改装按实际移动距离消耗耐久
  if (upgrades.speed > 0) {
    speedDurAcc += Math.hypot(player.x - prevX, player.y - prevY)
    while (speedDurAcc >= DUR_DIST_STEP && upgrades.speed > 0) {
      speedDurAcc -= DUR_DIST_STEP
      spendDurability('speed', 1)
    }
  } else {
    speedDurAcc = 0
  }

  pickupItem()

  // 车体中心掉进坑里：死亡，进度清零
  if (inPit()) {
    unlockAchievement('pitDeath')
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
  // 分享获得的武器体验到点后自动退回 30mm
  passCheckAcc += dt
  if (passCheckAcc >= 1) {
    passCheckAcc = 0
    if (!weaponUnlocked(weaponIndex)) {
      setWeapon(0, true)
      showToast('武器体验已到期，分享游戏可继续使用')
    }
  }
  const curWeapon = weapon()
  // 开火规则统一来自 input.js（团竞用的是同一份）
  const fireState = readFire({
    firingHold: firing && armedSlot < 0,
    aimActive: touchAim.active,
    aimUsed: touchAim.used,
    scheme: controlScheme,
    isCharge: !!curWeapon.charge,
    autoFire: autoFire && armedSlot < 0,
    autoTargetOk: aimLineHitsEnemy(),
    chargeT,
    chargeTime: CHARGE_TIME,
  })
  if (curWeapon.charge) {
    // 蓄力武器：按住蓄力，松手发射；自动开火时蓄满即发
    if (fireState.hold) {
      chargeHeld = true
      chargeT = Math.min(CHARGE_TIME, chargeT + dt)
      const tick = Math.floor((chargeT / CHARGE_TIME) * 10)
      if (tick !== lastChargeTick) {
        lastChargeTick = tick
        updateHud()
      }
      if (fireState.autoRelease) tryShootCharged()
    } else if (chargeHeld) {
      chargeHeld = false
      if (armedSlot < 0) tryShootCharged()
      chargeT = 0
      lastChargeTick = -1
      updateHud()
    }
  } else {
    chargeT = 0
    chargeHeld = false
    // 按住开火；或者自动开火且准星压住敌人时连续射击
    if (fireState.hold && fireCd <= 0) tryShootOnce()
  }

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
    checkClearMapAchievement()
    checkEscapeAchievement()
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

// 画一台坦克（履带 + 车体 + 炮塔 + 皮肤专属炮管）
// 单独抽出来是为了让团竞模式复用同一套造型与皮肤风格
function drawTankFigure(o) {
  const pal = o.pal
  const skin = o.skin ?? 0
  const flash = o.muzzleFlash || 0

  // 车体（跟随车头方向）
  ctx.save()
  ctx.translate(o.x, o.y)
  ctx.rotate(o.bodyAngle)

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
  ctx.translate(o.x, o.y)
  ctx.rotate(o.turret)

  // 炮管（特殊皮肤有专属造型）
  ctx.fillStyle = pal.barrel
  ctx.strokeStyle = pal.stroke
  ctx.lineWidth = 1.5
  if (skin === SKIN_MOSQUITO) {
    // 蚊子：细长炮管
    pathRoundRect(6, -1.6, 32, 3.2, 1.6)
    ctx.fill()
    ctx.stroke()
  } else if (skin === SKIN_AP) {
    // 穿甲弹：平底 + 锥形弹尖的子弹头造型
    ctx.beginPath()
    ctx.moveTo(6, -4)
    ctx.lineTo(16, -4)
    ctx.quadraticCurveTo(28, -3.6, 32, 0)
    ctx.quadraticCurveTo(28, 3.6, 16, 4)
    ctx.lineTo(6, 4)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    // 弹壳环
    ctx.fillStyle = pal.stroke
    ctx.fillRect(10, -4, 2.6, 8)
  } else {
    pathRoundRect(6, -3, 17, 6, 2)
    ctx.fill()
    ctx.stroke()
  }

  // 炮塔
  ctx.beginPath()
  ctx.arc(0, 0, 7, 0, Math.PI * 2)
  ctx.fillStyle = pal.turret
  ctx.fill()
  ctx.strokeStyle = pal.stroke
  ctx.lineWidth = 1.5
  ctx.stroke()

  // 开火闪光
  if (flash > 0) {
    ctx.beginPath()
    ctx.arc(skinMuzzle(skin), 0, skin === SKIN_AP ? 5.5 : skin === SKIN_MOSQUITO ? 5 : 6, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(255, 220, 140, ${Math.min(1, flash / 0.06)})`
    ctx.fill()
  }

  ctx.restore()

  // 车头指示：车体前端的亮色箭头。画在炮塔之后（最上层），
  // 这样炮管转到哪个方向都挡不住它，一眼就能看出车头朝向
  ctx.save()
  ctx.translate(o.x, o.y)
  ctx.rotate(o.bodyAngle)
  ctx.beginPath()
  ctx.moveTo(9.5, -7)
  ctx.lineTo(17, 0)
  ctx.lineTo(9.5, 7)
  ctx.lineTo(9.5, 2.6)
  ctx.lineTo(13, 0)
  ctx.lineTo(9.5, -2.6)
  ctx.closePath()
  ctx.fillStyle = '#ffd479'
  ctx.fill()
  ctx.strokeStyle = pal.stroke
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.restore()
}

// 不同皮肤的炮口位置（蚊子炮管更长，穿甲弹次之）
function skinMuzzle(skin) {
  return skin === SKIN_MOSQUITO ? 39 : skin === SKIN_AP ? 33 : 23
}

function drawTank() {
  drawTankFigure({
    x: player.x,
    y: player.y,
    bodyAngle,
    turret: player.turret,
    pal: tankPalette(),
    skin: tankSkin,
    muzzleFlash,
  })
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
  if (tdmMode) return // 画面交给团竞模式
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

  // 瞄准辅助线：长度始终等于当前射程（120mm 蓄力时随蓄力增长到 12 格）
  const aimRange = chargeHeld ? chargedRange() || playerRange() : playerRange()
  const aimX = player.x + Math.cos(player.turret) * aimRange
  const aimY = player.y + Math.sin(player.turret) * aimRange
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
  // 开局无敌护盾：脚下一圈青色光环
  if (spawnShield > 0 && player) {
    const t = Math.min(1, spawnShield / SPAWN_SHIELD_TIME)
    ctx.save()
    ctx.strokeStyle = `rgba(140, 220, 255, ${0.35 + 0.45 * t})`
    ctx.lineWidth = 2.5
    ctx.beginPath()
    ctx.arc(player.x, player.y, 20 + 4 * t, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }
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
  if (tdmMode) {
    tdmMode.frame(dt)
    requestAnimationFrame(frame)
    return
  }
  update(dt)
  updateTrophy(dt)
  draw(now)
  renderTutorialScene(now)
  requestAnimationFrame(frame)
}

// ---------- 主界面 / 游戏说明 ----------

const menuScreenEl = document.getElementById('menu-screen')
const helpScreenEl = document.getElementById('help-screen')
const startBtn = document.getElementById('start-btn')
const continueBtn = document.getElementById('continue-btn')
const helpBtn = document.getElementById('help-btn')
const helpBackBtn = document.getElementById('help-back')
const tutorialScreenEl = document.getElementById('tutorial-screen')
const tutorialBodyEl = document.getElementById('tutorial-body')
const tutorialStepTitleEl = document.getElementById('tutorial-step-title')
const tutorialStepTextEl = document.getElementById('tutorial-step-text')
const tutorialDotsEl = document.getElementById('tutorial-dots')
const tutorialCanvasEl = document.getElementById('tutorial-canvas')
const tutorialCtx = tutorialCanvasEl ? tutorialCanvasEl.getContext('2d') : null
const tutorialBtn = document.getElementById('tutorial-btn')
const tutorialFromPauseBtn = document.getElementById('tutorial-from-pause')
const tutorialCloseBtn = document.getElementById('tutorial-close')
const tutorialPrevBtn = document.getElementById('tutorial-prev')
const tutorialNextBtn = document.getElementById('tutorial-next')
const menuBestEl = document.getElementById('menu-best')
const menuBestTimeEl = document.getElementById('menu-best-time')
const menuTotalTimeEl = document.getElementById('menu-total-time')
const menuKillEls = {
  melee: document.getElementById('menu-kill-melee'),
  ranged: document.getElementById('menu-kill-ranged'),
  boss: document.getElementById('menu-kill-boss'),
}
const tdmBtn = document.getElementById('tdm-btn')
if (tdmBtn) tdmBtn.addEventListener('click', startTdmMode)

// 把秒数格式化成 "N 秒 / N 分 N 秒 / N 时 N 分"
function formatDuration(sec) {
  const s = Math.floor(sec)
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分 ${s % 60} 秒`
  const h = Math.floor(m / 60)
  return `${h} 时 ${m % 60} 分`
}

function updateKillStats() {
  for (const t of KILL_TYPES) {
    const el = menuKillEls[t]
    if (el) el.textContent = String(kills[t])
  }
}

function updateMenuStats() {
  if (menuBestEl) menuBestEl.textContent = String(bestLevel)
  if (menuBestTimeEl) menuBestTimeEl.textContent = bestTime === null ? '--' : formatTime(bestTime)
  if (menuTotalTimeEl) menuTotalTimeEl.textContent = formatDuration(totalPlayTime)
  updateKillStats()
  updateCoinUI()
  updateContinueUI()
}

function startGame() {
  if (started) return
  initAudio()
  sfx('ui')
  started = true
  document.body.classList.add('playing')
  level = 1
  runRecord = 1
  totalTime = 0
  hp = maxHp()
  // 全装：开局所有配件满级
  if (PART_TRACKS.every((k) => upgrades[k] >= UPGRADE_MAX)) unlockAchievement('fullUpgrade')
  inventory = [null, null, null]
  armedSlot = -1
  paused = false
  dead = false
  clearRunProgress()
  if (menuScreenEl) menuScreenEl.classList.add('hidden')
  if (helpScreenEl) helpScreenEl.classList.add('hidden')
  if (upgradeScreenEl) upgradeScreenEl.classList.add('hidden')
  if (skinScreenEl) skinScreenEl.classList.add('hidden')
  if (shopScreenEl) shopScreenEl.classList.add('hidden')
  if (settingsScreenEl) settingsScreenEl.classList.add('hidden')
  if (soundScreenEl) soundScreenEl.classList.add('hidden')
  // 新玩家的第一轮游戏走新手教程关卡；老玩家 / 后续轮次直接正常开局
  tutorialRun = beginTutorialRun()
  newLevel()
}

// 完整恢复关卡状态：地图格子、敌人/BOSS、玩家位置与关卡计时
function restoreLevelState(save) {
  const meta = save.mapMeta
  map = {
    w: meta.w,
    h: meta.h,
    tiles: Uint8Array.from(save.tiles),
    start: meta.start,
    goal: meta.goal,
    rooms: Array.isArray(meta.rooms) ? meta.rooms : [],
  }
  seed = save.seed
  tutorialRun = !!save.tutorial
  doorOpen = !!save.doorOpen
  startPos = tileCenter(map.start)
  goalPos = tileCenter(map.goal)
  switches = []
  for (let i = 0; i < map.tiles.length; i++) {
    if (map.tiles[i] === T.SWITCH) switches.push(tileCenter(i))
  }

  const p = save.player || {}
  player = {
    x: Number.isFinite(p.x) ? p.x : startPos.x,
    y: Number.isFinite(p.y) ? p.y : startPos.y,
    angle: Number.isFinite(p.angle) ? p.angle : 0,
    turret: Number.isFinite(p.turret) ? p.turret : 0,
    speed: playerSpeed(),
    radius: 11,
  }
  bodyAngle = player.angle
  moveVel = 0
  touchAim.used = false
  touchAim.active = false
  bullets = []
  particles = []
  fireCd = 0
  muzzleFlash = 0
  reloading = false
  reloadTimer = 0
  invuln = 0
  playerHitFlash = 0
  enemyBullets = []
  diedThisFrame = false
  bombs = []
  explosions = []
  laserBeam = null
  infiniteAmmoTimer = Number.isFinite(save.infiniteAmmoTimer) ? save.infiniteAmmoTimer : 0
  slowTimer = Number.isFinite(save.slowTimer) ? save.slowTimer : 0
  levelTime = Number.isFinite(save.levelTime) ? save.levelTime : 0
  timerHudTick = -1
  transition = 0
  transitionAdvanced = false
  dead = false
  armedSlot = Number.isInteger(save.armedSlot) ? save.armedSlot : -1
  // 恢复敌人列表（含 BOSS 存活状态与血量），已击杀的不会重生
  enemies = (Array.isArray(save.enemies) ? save.enemies : []).map((e) => ({
    ...e,
    hitFlash: 0,
    roomTiles: Array.isArray(e.roomTiles) ? e.roomTiles : [],
  }))
  mouse.x = player.x + Math.cos(player.angle) * 90
  mouse.y = player.y + Math.sin(player.angle) * 90
  updateHud()
}

// 从上次未死亡的进度继续：恢复关卡、生命、弹药与道具
function continueRun() {
  const save = readRunSave()
  if (!save) {
    updateContinueUI()
    return
  }
  initAudio()
  sfx('ui')
  started = true
  paused = false
  dead = false
  firing = false
  document.body.classList.add('playing')
  level = save.level
  runRecord = Math.max(save.level, Number.isInteger(save.runRecord) ? save.runRecord : save.level)
  totalTime = Number.isFinite(save.totalTime) && save.totalTime > 0 ? save.totalTime : 0
  hp = Math.max(1, Math.min(maxHp(), Number.isFinite(save.hp) ? Math.floor(save.hp) : maxHp()))
  const inv = Array.isArray(save.inventory) ? save.inventory : []
  inventory = [0, 1, 2].map((i) =>
    Number.isInteger(inv[i]) && ITEM_TYPES.includes(inv[i]) ? inv[i] : null
  )
  if (menuScreenEl) menuScreenEl.classList.add('hidden')
  if (helpScreenEl) helpScreenEl.classList.add('hidden')
  if (deathScreenEl) deathScreenEl.classList.add('hidden')
  if (pauseScreenEl) pauseScreenEl.classList.add('hidden')
  if (upgradeScreenEl) upgradeScreenEl.classList.add('hidden')
  if (skinScreenEl) skinScreenEl.classList.add('hidden')
  if (save.v === RUN_SAVE_VERSION && Array.isArray(save.tiles) && save.mapMeta && Array.isArray(save.enemies)) {
    // 完整恢复：地图、敌人/BOSS、玩家位置与计时
    restoreLevelState(save)
  } else {
    // 旧存档：只能按种子重建关卡（老存档没有教程标记）
    tutorialRun = false
    armedSlot = -1
    newLevel(save.seed)
  }
  if (Number.isFinite(save.ammo)) {
    ammo = Math.max(0, Math.min(magSize(), Math.floor(save.ammo)))
    if (ammo === 0) startReload()
    else updateHud()
  }
}

// 主界面：有未死亡的存档时显示「继续游戏」，并把开始按钮改为新游戏
function updateContinueUI() {
  const save = readRunSave()
  if (continueBtn) {
    continueBtn.classList.toggle('hidden', !save)
    continueBtn.classList.toggle('primary', !!save)
    if (save) {
      continueBtn.textContent = '继续游戏'
      continueBtn.title = `继续第 ${save.level} 关`
      continueBtn.setAttribute('aria-label', `继续游戏，第 ${save.level} 关`)
    }
  }
  if (startBtn) {
    if (save) {
      startBtn.textContent = '新游戏'
      startBtn.classList.remove('primary')
    } else {
      startBtn.textContent = '开始游戏'
      startBtn.classList.add('primary')
    }
  }
}

if (startBtn) startBtn.addEventListener('click', startGame)
if (continueBtn) continueBtn.addEventListener('click', continueRun)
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

// ---------- 设置 / 声音设置 ----------
const settingsScreenEl = document.getElementById('settings-screen')
const settingsMenuBtn = document.getElementById('settings-menu-btn')
const settingsBackBtn = document.getElementById('settings-back')
const soundScreenEl = document.getElementById('sound-screen')
const soundMenuBtn = document.getElementById('sound-menu-btn')
const soundBackBtn = document.getElementById('sound-back')
const soundToggleBtn = document.getElementById('sound-toggle')
const soundStateEl = document.getElementById('settings-sound-state')
const keybindMenuBtn = document.getElementById('keybind-menu-btn')
const SOUND_LEVEL_VALUES = [0.5, 1, 1.5]
const soundVolBtns = [
  document.getElementById('sound-vol-0'),
  document.getElementById('sound-vol-1'),
  document.getElementById('sound-vol-2'),
]

function isCoarsePointer() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}

function updateSoundUI() {
  if (soundToggleBtn) {
    soundToggleBtn.textContent = soundEnabled ? '已开启' : '已关闭'
    soundToggleBtn.classList.toggle('on', soundEnabled)
  }
  soundVolBtns.forEach((btn, i) => {
    if (btn) btn.classList.toggle('on', Math.abs(soundVolume - SOUND_LEVEL_VALUES[i]) < 0.01)
  })
  if (soundStateEl) {
    const label =
      Math.abs(soundVolume - 0.5) < 0.01 ? '小' : Math.abs(soundVolume - 1.5) < 0.01 ? '大' : '中等'
    soundStateEl.textContent = soundEnabled ? `音效开启 · ${label}` : '音效已关闭'
  }
}

function openSettingsScreen() {
  if (!settingsScreenEl) return
  updateSoundUI()
  updateAchScreen()
  settingsScreenEl.classList.remove('hidden')
  sfx('ui')
}

function closeSettingsScreen() {
  if (soundScreenEl) soundScreenEl.classList.add('hidden')
  if (achScreenEl) achScreenEl.classList.add('hidden')
  if (settingsScreenEl) settingsScreenEl.classList.add('hidden')
  sfx('ui')
}

function openSoundScreen() {
  if (!soundScreenEl) return
  updateSoundUI()
  soundScreenEl.classList.remove('hidden')
  sfx('ui')
}

function closeSoundScreen() {
  if (!soundScreenEl) return
  soundScreenEl.classList.add('hidden')
  updateSoundUI()
  sfx('ui')
}

function toggleSound() {
  soundEnabled = !soundEnabled
  saveSoundPrefs()
  updateSoundUI()
  if (soundEnabled) sfx('ui')
}

function setSoundVolume(v) {
  soundVolume = v
  saveSoundPrefs()
  updateSoundUI()
  if (soundEnabled) sfx('ui')
}

// 桌面打开键盘 / 鼠标绑定，手机打开控件位置编辑
function openKeySettings() {
  closeSettingsScreen()
  if (isCoarsePointer()) openLayoutEditor(true)
  else openPcBindings()
}

if (settingsMenuBtn) settingsMenuBtn.addEventListener('click', openSettingsScreen)
if (settingsBackBtn) settingsBackBtn.addEventListener('click', closeSettingsScreen)
if (soundMenuBtn) soundMenuBtn.addEventListener('click', openSoundScreen)
if (soundBackBtn) soundBackBtn.addEventListener('click', closeSoundScreen)
if (soundToggleBtn) soundToggleBtn.addEventListener('click', toggleSound)
soundVolBtns.forEach((btn, i) => {
  if (btn) btn.addEventListener('click', () => setSoundVolume(SOUND_LEVEL_VALUES[i]))
})
if (keybindMenuBtn) keybindMenuBtn.addEventListener('click', openKeySettings)
updateSoundUI()

// 操控方式：触屏下切换两套方案，PC 键鼠不受影响
const controlMenuBtn = document.getElementById('control-menu-btn')
if (controlMenuBtn) {
  controlMenuBtn.addEventListener('click', () => {
    setControlScheme(controlScheme === 2 ? 1 : 2)
    sfx('ui')
  })
}
refreshControlSchemeUI()

// ---------- 成就界面 ----------
const achScreenEl = document.getElementById('ach-screen')
const achMenuBtn = document.getElementById('ach-menu-btn')
const achBackBtn = document.getElementById('ach-back')
const achListEl = document.getElementById('ach-list')
const achCountEl = document.getElementById('ach-count')
const achStateEl = document.getElementById('settings-ach-state')

function updateAchScreen() {
  const list = achievementList()
  const n = list.filter((a) => a.unlocked).length
  // 懒查询：成就可能在初始化早期解锁，此时界面元素尚未取到引用
  const countEl = document.getElementById('ach-count')
  const stateEl = document.getElementById('settings-ach-state')
  const listEl = document.getElementById('ach-list')
  if (countEl) countEl.textContent = `已解锁 ${n} / ${list.length}`
  if (stateEl) stateEl.textContent = `已解锁 ${n} / ${list.length}`
  if (!listEl) return
  listEl.innerHTML = list
    .map(
      (a) => `<div class="ach-item ${a.unlocked ? 'on' : 'off'}">
  <span class="ach-badge">${a.unlocked ? '✓' : '·'}</span>
  <div class="ach-text">
    <div class="ach-name">${a.name}</div>
    <div class="ach-desc">${a.desc}</div>
  </div>
</div>`
    )
    .join('')
}

function openAchScreen() {
  if (!achScreenEl) return
  updateAchScreen()
  achScreenEl.classList.remove('hidden')
  sfx('ui')
}

function closeAchScreen() {
  if (!achScreenEl) return
  achScreenEl.classList.add('hidden')
  sfx('ui')
}

if (achMenuBtn) achMenuBtn.addEventListener('click', openAchScreen)
if (achBackBtn) achBackBtn.addEventListener('click', closeAchScreen)
updateAchScreen()

// ---------- 新手教程 ----------
const TUTORIAL_STEPS = [
  {
    title: '目标：开进金色终点',
    html: `
      <p class="tutorial-text">驾驶坦克穿过随机生成的迷宫，走进<b>金色终点</b>即可进入下一关。每关的地图、敌人和道具都会重新随机。</p>
      <p class="tutorial-text">生命最多 3 点且<b>跨关保留</b>；掉进坑里会直接死亡，生命归零本局结束。</p>`,
  },
  {
    title: '移动：车头跟着方向走',
    html: `
      <p class="tutorial-text">电脑：<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> 八方向移动（可斜向），车头自动转向移动方向；鼠标只控制炮筒方向。</p>
      <p class="tutorial-text">手机：拖动左下角摇杆移动并转向，车体与炮筒相互独立，可以边跑边打。</p>`,
  },
  {
    title: '射击：瞄准后开火',
    html: `
      <p class="tutorial-text">电脑：移动鼠标瞄准，按住<b>鼠标左键</b>连续开火；数字键 <kbd>1</kbd>–<kbd>6</kbd> 或鼠标滚轮切换武器，射程 6–12 格。</p>
      <p class="tutorial-text">手机：右半屏任意位置按住并拖动即可瞄准炮筒，<b>松手发射一发</b>；点底部武器按钮切换武器。</p>
      <p class="tutorial-text">30mm 炮永久免费，其余 5 把需要分享游戏解锁：<b>分享一次即可用到次日 0 点</b>，到期后自动退回 30mm。</p>
      <p class="tutorial-text">120mm 两款炮按住可<b>蓄力</b>，蓄满射程从 9 格提升到 12 格，松手发射。</p>
      <p class="tutorial-text">弹夹容量随武器变化，按 <kbd>R</kbd> 或点「换弹」键换弹，打空后会自动换弹。</p>`,
  },
  {
    title: '道具：走过拾取，按格使用',
    html: `
      <p class="tutorial-text">每关场上随机刷新 2 个道具，开过去即可拾取，按先后顺序放进第一个空格；三格满了就不能再捡。</p>
      <p class="tutorial-text">电脑按 <kbd>C</kbd> / <kbd>V</kbd> / <kbd>B</kbd> 或点击地图下方道具格使用；手机点按道具键使用，向左滑动丢弃。</p>
      <p class="tutorial-text">方向类道具（闪现 / 重炮 / 推箱 / 激光）：选中后拖动右摇杆瞄准，松手释放。</p>`,
  },
  {
    title: '场景：机关与障碍',
    html: `
      <p class="tutorial-text">墙和箱子会挡住子弹，箱子可以打碎；推箱可以被推动，也能推进坑里填出路面。</p>
      <p class="tutorial-text">踩下<b>机关开关</b>会打开本关所有机关门；机关门打开前会挡路，用重炮也能直接摧毁。</p>`,
  },
  {
    title: '敌人与 BOSS',
    html: `
      <p class="tutorial-text">近战怪贴身会<b>自爆</b>，造成 180 伤害，血量不足就会阵亡；远程怪会在 4 格内射击，每发 35 伤害。</p>
      <p class="tutorial-text">每 5 关出现一次 BOSS，会发射穿墙激光并制造坑洞，<b>每次发射激光还会召唤一个随机小兵</b>；击杀后掉落随机道具，还有机会获得颜色或配件。</p>`,
  },
  {
    title: '成长：改装与纪录',
    html: `
      <p class="tutorial-text">配件可在主界面「坦克改装」中升级<b>射程 / 弹夹 / 移速 / 血量</b>，每项最高 10 级。</p>
      <p class="tutorial-text">最高纪录、配件、奖杯和坦克颜色都会保存在本机。想回顾操作时，随时从主菜单或暂停菜单再次打开本教程。</p>`,
  },
]

let tutorialStep = 0
// 从暂停菜单打开时，关闭教程要回到暂停界面而不是直接开局
let tutorialFromPause = false
// 从设置界面打开时，最后一步只关闭教程，不直接开始游戏
let tutorialFromSettings = false

function renderTutorial() {
  const step = TUTORIAL_STEPS[tutorialStep]
  if (!step) return
  if (tutorialStepTitleEl) tutorialStepTitleEl.textContent = step.title
  if (tutorialStepTextEl) tutorialStepTextEl.innerHTML = step.html
  if (tutorialBodyEl) tutorialBodyEl.scrollTop = 0
  renderTutorialScene(performance.now())
  if (tutorialDotsEl) {
    tutorialDotsEl.innerHTML = TUTORIAL_STEPS.map(
      (_, i) =>
        `<button class="tutorial-dot${i === tutorialStep ? ' active' : ''}" data-step="${i}" type="button" aria-label="第 ${i + 1} 步"></button>`
    ).join('')
  }
  if (tutorialPrevBtn) tutorialPrevBtn.disabled = tutorialStep === 0
  if (tutorialNextBtn) {
    const last = tutorialStep === TUTORIAL_STEPS.length - 1
    const lastLabel = tutorialFromPause ? '返回游戏' : tutorialFromSettings ? '完成' : '开始游戏'
    tutorialNextBtn.textContent = last ? lastLabel : '下一步'
  }
}

function openTutorial(fromPause = false, fromSettings = false) {
  tutorialFromPause = fromPause
  tutorialFromSettings = fromSettings
  tutorialStep = 0
  if (tutorialScreenEl) tutorialScreenEl.classList.remove('hidden')
  renderTutorial()
  sfx('ui')
}

function closeTutorial() {
  if (tutorialScreenEl) tutorialScreenEl.classList.add('hidden')
  sfx('ui')
}

function tutorialPrev() {
  if (tutorialStep <= 0) return
  tutorialStep--
  renderTutorial()
  sfx('ui')
}

function tutorialNext() {
  if (tutorialStep < TUTORIAL_STEPS.length - 1) {
    tutorialStep++
    renderTutorial()
    sfx('ui')
    return
  }
  // 最后一步：主菜单/设置进入则直接开始游戏；暂停进入则回到暂停界面
  if (tutorialScreenEl) tutorialScreenEl.classList.add('hidden')
  if (tutorialFromPause || tutorialFromSettings) {
    tutorialFromPause = false
    tutorialFromSettings = false
    sfx('ui')
  } else {
    startGame()
  }
}

if (tutorialBtn) tutorialBtn.addEventListener('click', () => openTutorial(false, true))
if (tutorialFromPauseBtn) tutorialFromPauseBtn.addEventListener('click', () => openTutorial(true))
if (tutorialCloseBtn) tutorialCloseBtn.addEventListener('click', closeTutorial)
if (tutorialPrevBtn) tutorialPrevBtn.addEventListener('click', tutorialPrev)
if (tutorialNextBtn) tutorialNextBtn.addEventListener('click', tutorialNext)
if (tutorialDotsEl) {
  tutorialDotsEl.addEventListener('click', (e) => {
    const dot = e.target.closest('.tutorial-dot')
    if (!dot) return
    tutorialStep = Number(dot.dataset.step) || 0
    renderTutorial()
    sfx('ui')
  })
}

// ---------- 新手教程：每一步的独立场景 ----------
const SCENE_W = 720
const SCENE_H = 260
const SCENE_SCALE = 2 // 按 2 倍分辨率绘制，保证高分屏清晰

function sceneBackdrop(cx) {
  const g = cx.createLinearGradient(0, 0, 0, SCENE_H)
  g.addColorStop(0, '#222a36')
  g.addColorStop(1, '#141920')
  cx.fillStyle = g
  cx.fillRect(0, 0, SCENE_W, SCENE_H)
  const rg = cx.createRadialGradient(SCENE_W / 2, SCENE_H / 2, 60, SCENE_W / 2, SCENE_H / 2, 430)
  rg.addColorStop(0, 'rgba(0,0,0,0)')
  rg.addColorStop(1, 'rgba(0,0,0,0.34)')
  cx.fillStyle = rg
  cx.fillRect(0, 0, SCENE_W, SCENE_H)
}

function sceneFloor(cx, x, y, cols, rows, s) {
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cx.fillStyle = (r + c) % 2 ? '#262e3a' : '#232a34'
      cx.fillRect(x + c * s, y + r * s, s, s)
    }
  }
  cx.strokeStyle = 'rgba(255,255,255,0.06)'
  cx.lineWidth = 1
  cx.strokeRect(x + 0.5, y + 0.5, cols * s - 1, rows * s - 1)
}

function sceneRoundRect(cx, x, y, w, h, r) {
  cx.beginPath()
  cx.moveTo(x + r, y)
  cx.arcTo(x + w, y, x + w, y + h, r)
  cx.arcTo(x + w, y + h, x, y + h, r)
  cx.arcTo(x, y + h, x, y, r)
  cx.arcTo(x, y, x + w, y, r)
  cx.closePath()
}

function sceneLabel(cx, text, x, y, color = '#8fa4b8', font = '600 13px "Microsoft YaHei", sans-serif', align = 'center') {
  cx.fillStyle = color
  cx.font = font
  cx.textAlign = align
  cx.textBaseline = 'middle'
  cx.fillText(text, x, y)
}

function sceneArrow(cx, x1, y1, x2, y2, color, width = 2.5, dash = []) {
  const a = Math.atan2(y2 - y1, x2 - x1)
  const head = 8
  cx.save()
  cx.strokeStyle = color
  cx.fillStyle = color
  cx.lineWidth = width
  cx.setLineDash(dash)
  cx.beginPath()
  cx.moveTo(x1, y1)
  cx.lineTo(x2 - Math.cos(a) * head * 0.7, y2 - Math.sin(a) * head * 0.7)
  cx.stroke()
  cx.setLineDash([])
  cx.beginPath()
  cx.moveTo(x2, y2)
  cx.lineTo(x2 - Math.cos(a - 0.42) * head, y2 - Math.sin(a - 0.42) * head)
  cx.lineTo(x2 - Math.cos(a + 0.42) * head, y2 - Math.sin(a + 0.42) * head)
  cx.closePath()
  cx.fill()
  cx.restore()
}

// 场景坦克：沿用游戏内的造型与当前皮肤
function sceneTank(cx, x, y, s, angle = 0, turret = angle) {
  const pal = tankPalette()
  const k = s / 32

  cx.save()
  cx.translate(x, y)
  cx.scale(k, k)
  cx.rotate(angle)
  cx.fillStyle = '#2b3138'
  sceneRoundRect(cx, -14, -12, 28, 7, 3)
  cx.fill()
  sceneRoundRect(cx, -14, 5, 28, 7, 3)
  cx.fill()
  cx.fillStyle = pal.body
  cx.strokeStyle = pal.stroke
  cx.lineWidth = 1.5
  sceneRoundRect(cx, -13, -8, 26, 16, 4)
  cx.fill()
  cx.stroke()
  cx.restore()

  cx.save()
  cx.translate(x, y)
  cx.scale(k, k)
  cx.rotate(turret)
  cx.fillStyle = pal.barrel
  cx.strokeStyle = pal.stroke
  cx.lineWidth = 1.5
  sceneRoundRect(cx, 6, -3, 17, 6, 2)
  cx.fill()
  cx.stroke()
  cx.beginPath()
  cx.arc(0, 0, 7, 0, Math.PI * 2)
  cx.fillStyle = pal.turret
  cx.fill()
  cx.strokeStyle = pal.stroke
  cx.stroke()
  cx.restore()
}

function sceneKey(cx, label, x, y, w = 32, h = 26) {
  sceneRoundRect(cx, x - w / 2, y - h / 2, w, h, 5)
  cx.fillStyle = 'rgba(255,255,255,0.1)'
  cx.fill()
  cx.strokeStyle = 'rgba(255,255,255,0.24)'
  cx.lineWidth = 1.2
  cx.stroke()
  sceneLabel(cx, label, x, y + 1, '#eaf2fa', '700 13px Consolas, monospace')
}

function sceneStartRing(cx, x, y, r = 20) {
  cx.beginPath()
  cx.arc(x, y, r, 0, Math.PI * 2)
  cx.strokeStyle = 'rgba(120,220,140,0.8)'
  cx.lineWidth = 2
  cx.setLineDash([4, 3])
  cx.stroke()
  cx.setLineDash([])
}

function sceneGoalRing(cx, x, y, r = 15) {
  cx.beginPath()
  cx.arc(x, y, r, 0, Math.PI * 2)
  cx.fillStyle = 'rgba(255,205,90,0.15)'
  cx.fill()
  cx.strokeStyle = 'rgba(255,205,90,0.95)'
  cx.lineWidth = 2.5
  cx.stroke()
  cx.beginPath()
  cx.arc(x, y, r * 0.55, 0, Math.PI * 2)
  cx.strokeStyle = 'rgba(255,229,160,0.85)'
  cx.lineWidth = 1.5
  cx.stroke()
}

function scenePitTile(cx, x, y, s) {
  cx.fillStyle = '#10131a'
  cx.beginPath()
  cx.arc(x + s / 2, y + s / 2, s * 0.33, 0, Math.PI * 2)
  cx.fill()
  cx.strokeStyle = '#080a0e'
  cx.lineWidth = 2
  cx.stroke()
}

function sceneBoxTile(cx, x, y, s) {
  const m = 4
  cx.fillStyle = '#a8763f'
  cx.fillRect(x + m, y + m, s - m * 2, s - m * 2)
  cx.strokeStyle = '#7b5226'
  cx.lineWidth = 2
  cx.strokeRect(x + m + 1, y + m + 1, s - m * 2 - 2, s - m * 2 - 2)
  cx.strokeStyle = '#8a5f2d'
  cx.lineWidth = 1.5
  cx.beginPath()
  cx.moveTo(x + m + 5, y + m + 5)
  cx.lineTo(x + s - m - 5, y + s - m - 5)
  cx.moveTo(x + s - m - 5, y + m + 5)
  cx.lineTo(x + m + 5, y + s - m - 5)
  cx.stroke()
}

function sceneWallTile(cx, x, y, s) {
  cx.fillStyle = '#3f4959'
  cx.fillRect(x, y, s, s)
  cx.strokeStyle = '#333c49'
  cx.lineWidth = 2
  cx.strokeRect(x + 1, y + 1, s - 2, s - 2)
}

function sceneCrateTile(cx, x, y, s) {
  const m = 4
  cx.fillStyle = '#6e7f96'
  cx.fillRect(x + m, y + m, s - m * 2, s - m * 2)
  cx.strokeStyle = '#46566b'
  cx.lineWidth = 2
  cx.strokeRect(x + m + 1, y + m + 1, s - m * 2 - 2, s - m * 2 - 2)
  cx.strokeStyle = '#8497ad'
  cx.lineWidth = 1.5
  cx.beginPath()
  cx.moveTo(x + m + 3, y + s / 2 - 4)
  cx.lineTo(x + s - m - 3, y + s / 2 - 4)
  cx.moveTo(x + m + 3, y + s / 2 + 4)
  cx.lineTo(x + s - m - 3, y + s / 2 + 4)
  cx.stroke()
}

function sceneSwitch(cx, x, y, time) {
  const pulse = 0.5 + 0.5 * Math.sin(time / 300)
  cx.beginPath()
  cx.arc(x, y, 13, 0, Math.PI * 2)
  cx.fillStyle = 'rgba(30,107,70,0.9)'
  cx.fill()
  cx.strokeStyle = `rgba(120,240,150,${0.55 + 0.45 * pulse})`
  cx.lineWidth = 2.5
  cx.stroke()
}

function sceneDoor(cx, x, y, s, open) {
  if (open) {
    cx.fillStyle = '#3a4453'
    cx.fillRect(x, y + 3, 5, s - 6)
    cx.fillRect(x + s - 5, y + 3, 5, s - 6)
    cx.fillStyle = 'rgba(67,214,201,0.1)'
    cx.fillRect(x + 4, y + 3, s - 8, s - 6)
    cx.strokeStyle = 'rgba(67,214,201,0.55)'
    cx.lineWidth = 1.5
    cx.strokeRect(x + 1.5, y + 1.5, s - 3, s - 3)
    return
  }
  const m = 2
  cx.fillStyle = '#b8514b'
  cx.fillRect(x + m, y + m, s - m * 2, s - m * 2)
  cx.strokeStyle = '#7e332f'
  cx.lineWidth = 2
  cx.strokeRect(x + m + 1, y + m + 1, s - m * 2 - 2, s - m * 2 - 2)
  cx.beginPath()
  for (let i = 1; i <= 3; i++) {
    const lx = x + m + ((s - m * 2) / 4) * i
    cx.moveTo(lx, y + m + 4)
    cx.lineTo(lx, y + s - m - 4)
  }
  cx.stroke()
}

function sceneItem(cx, type, x, y, r, glow = false) {
  const def = ITEM_STYLE[type]
  if (glow) {
    const g = cx.createRadialGradient(x, y, 2, x, y, r * 2.1)
    g.addColorStop(0, def.fg + '88')
    g.addColorStop(1, def.fg + '00')
    cx.fillStyle = g
    cx.beginPath()
    cx.arc(x, y, r * 2.1, 0, Math.PI * 2)
    cx.fill()
  }
  cx.fillStyle = def.bg
  sceneRoundRect(cx, x - r, y - r, r * 2, r * 2, 6)
  cx.fill()
  cx.strokeStyle = def.fg
  cx.lineWidth = 1.5
  cx.stroke()
  sceneLabel(cx, def.glyph, x, y + 1, def.fg, `bold ${Math.round(r * 0.95)}px "Microsoft YaHei", sans-serif`)
}

function sceneMelee(cx, x, y, time) {
  cx.save()
  cx.translate(x, y)
  cx.rotate(time / 700)
  cx.fillStyle = '#c95050'
  cx.beginPath()
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI * 2 * i) / 6
    cx.lineTo(Math.cos(a) * 13, Math.sin(a) * 13)
    cx.lineTo(Math.cos(a + Math.PI / 6) * 8, Math.sin(a + Math.PI / 6) * 8)
  }
  cx.closePath()
  cx.fill()
  cx.fillStyle = '#3b1515'
  cx.beginPath()
  cx.arc(0, 0, 4, 0, Math.PI * 2)
  cx.fill()
  cx.restore()
}

function sceneRanged(cx, x, y) {
  cx.save()
  cx.translate(x, y)
  cx.rotate(Math.PI)
  cx.fillStyle = '#5b4a72'
  sceneRoundRect(cx, 4, -3, 14, 6, 2)
  cx.fill()
  cx.restore()
  cx.fillStyle = '#9b6bd6'
  cx.beginPath()
  cx.arc(x, y, 11, 0, Math.PI * 2)
  cx.fill()
  cx.strokeStyle = '#3a2a52'
  cx.lineWidth = 2
  cx.stroke()
  cx.fillStyle = '#f3e6ff'
  cx.beginPath()
  cx.arc(x, y, 3.5, 0, Math.PI * 2)
  cx.fill()
}

function sceneBoss(cx, x, y, time) {
  const glow = 0.45 + 0.35 * Math.sin(time / 220)
  cx.fillStyle = `rgba(255,90,140,${glow})`
  cx.beginPath()
  cx.arc(x, y, 30, 0, Math.PI * 2)
  cx.fill()
  cx.fillStyle = '#7d2f46'
  cx.beginPath()
  cx.arc(x, y, 22, 0, Math.PI * 2)
  cx.fill()
  cx.strokeStyle = '#d3577a'
  cx.lineWidth = 2.5
  cx.stroke()
  cx.fillStyle = '#ff9cb8'
  cx.beginPath()
  cx.arc(x, y, 8, 0, Math.PI * 2)
  cx.fill()
  cx.fillStyle = '#2b0f18'
  cx.beginPath()
  cx.arc(x, y, 3.5, 0, Math.PI * 2)
  cx.fill()
}

// 第 1 步：目标 —— 从起点走到金色终点，避开坑
function sceneGoal(cx, time) {
  const s = 42
  const x0 = 80
  const y0 = 64
  const cols = 13
  const rows = 3
  sceneFloor(cx, x0, y0, cols, rows, s)
  const ty = y0 + s * 1.5
  const startX = x0 + s * 1.5
  const goalX = x0 + s * (cols - 1.5)

  cx.save()
  cx.setLineDash([5, 7])
  cx.strokeStyle = 'rgba(255,205,90,0.3)'
  cx.lineWidth = 2
  cx.beginPath()
  cx.moveTo(startX + 28, ty)
  cx.lineTo(goalX - 28, ty)
  cx.stroke()
  cx.restore()

  scenePitTile(cx, x0 + s * 8, y0 + s * 2, s)
  sceneStartRing(cx, startX, ty, 20)
  sceneTank(cx, startX, ty, s * 0.92, 0)
  sceneGoalRing(cx, goalX, ty, 15 + Math.sin(time / 320) * 1.2)

  sceneLabel(cx, '起点', startX, y0 + rows * s + 22, '#93a6ba')
  sceneLabel(cx, '坑 · 掉入即死', x0 + s * 8.5, y0 + rows * s + 22, '#ff8a8a')
  sceneLabel(cx, '终点', goalX, y0 + rows * s + 22, '#ffcd5a')
}

// 第 2 步：移动 —— W/S 前后，手机用左摇杆
function sceneMove(cx, time) {
  const s = 42
  const x0 = 70
  const y0 = 58
  const cols = 13
  const rows = 3
  sceneFloor(cx, x0, y0, cols, rows, s)
  const tx = x0 + (cols * s) / 2
  const ty = y0 + (rows * s) / 2

  sceneTank(cx, tx, ty, s, 0)
  sceneArrow(cx, tx + 30, ty, tx + 172, ty, '#ffcd5a', 3)
  sceneArrow(cx, tx - 30, ty, tx - 172, ty, '#8fd0ff', 3)
  sceneKey(cx, 'W', tx + 132, ty - 34)
  sceneKey(cx, 'S', tx - 132, ty - 34)

  // 手机左摇杆示意
  const jx = 100
  const jy = 218
  cx.beginPath()
  cx.arc(jx, jy, 28, 0, Math.PI * 2)
  cx.fillStyle = 'rgba(255,255,255,0.06)'
  cx.fill()
  cx.strokeStyle = 'rgba(255,255,255,0.2)'
  cx.lineWidth = 1.5
  cx.stroke()
  cx.beginPath()
  cx.arc(jx + 8, jy - 6, 13, 0, Math.PI * 2)
  cx.fillStyle = 'rgba(255,255,255,0.25)'
  cx.fill()
  sceneLabel(cx, '电脑 W / S · 手机左摇杆', 150, 236, '#8fa4b8', '600 13px "Microsoft YaHei", sans-serif', 'left')
}

// 第 3 步：射击 —— 瞄准、6 格射程、弹夹与换弹
function sceneShoot(cx, time) {
  const s = 42
  const x0 = 60
  const y0 = 64
  const cols = 13
  const rows = 3
  sceneFloor(cx, x0, y0, cols, rows, s)
  const ty = y0 + s * 1.5
  const tankX = x0 + s * 2.5
  const targetX = tankX + s * 7

  sceneTank(cx, tankX, ty, s, 0)
  sceneBoxTile(cx, targetX - s / 2, ty - s / 2, s)

  // 飞行的子弹
  const t = (time % 1100) / 1100
  const bx = tankX + 30 + (targetX - tankX - 52) * t
  cx.strokeStyle = 'rgba(255,210,120,0.85)'
  cx.lineWidth = 3
  cx.beginPath()
  cx.moveTo(bx - 14, ty)
  cx.lineTo(bx, ty)
  cx.stroke()
  cx.fillStyle = '#ffe8ad'
  cx.beginPath()
  cx.arc(bx, ty, 2.8, 0, Math.PI * 2)
  cx.fill()

  // 准星
  const pulse = 0.75 + 0.25 * Math.sin(time / 180)
  cx.strokeStyle = `rgba(255,120,120,${pulse})`
  cx.lineWidth = 2
  cx.beginPath()
  cx.arc(targetX, ty, 12, 0, Math.PI * 2)
  cx.moveTo(targetX - 18, ty)
  cx.lineTo(targetX - 6, ty)
  cx.moveTo(targetX + 6, ty)
  cx.lineTo(targetX + 18, ty)
  cx.moveTo(targetX, ty - 18)
  cx.lineTo(targetX, ty - 6)
  cx.moveTo(targetX, ty + 6)
  cx.lineTo(targetX, ty + 18)
  cx.stroke()

  // 射程标尺
  cx.save()
  cx.strokeStyle = 'rgba(143,164,184,0.5)'
  cx.lineWidth = 1.5
  cx.setLineDash([4, 4])
  cx.beginPath()
  cx.moveTo(tankX + s / 2, ty + 28)
  cx.lineTo(targetX - s / 2, ty + 28)
  cx.stroke()
  cx.setLineDash([])
  for (let i = 0; i <= 7; i++) {
    const mx = tankX + s / 2 + ((targetX - tankX - s) / 7) * i
    cx.beginPath()
    cx.moveTo(mx, ty + 24)
    cx.lineTo(mx, ty + 32)
    cx.stroke()
  }
  cx.restore()
  sceneLabel(cx, '射程 6 格', (tankX + targetX) / 2, y0 + rows * s + 22, '#8fa4b8')

  // 弹夹与换弹
  for (let i = 0; i < 5; i++) {
    sceneRoundRect(cx, 96 + i * 24, 222, 16, 22, 3)
    cx.fillStyle = '#ffcf7a'
    cx.fill()
  }
  sceneLabel(cx, '弹夹 5 发', 232, 234, '#ffcf7a', '600 13px "Microsoft YaHei", sans-serif', 'left')
  sceneKey(cx, 'R', 520, 232)
  sceneLabel(cx, '换弹 1.5 秒', 546, 234, '#93a6ba', '600 13px "Microsoft YaHei", sans-serif', 'left')
}

// 第 4 步：道具 —— 场上拾取，E→D→C 入栏
function sceneItems(cx, time) {
  const s = 42
  const x0 = 60
  const y0 = 46
  const cols = 14
  const rows = 2
  sceneFloor(cx, x0, y0, cols, rows, s)
  sceneLabel(cx, '场上随机刷新 · 走过即可拾取', 360, 30, '#8fa4b8')

  const itemY = y0 + s * 1.5
  const types = [T.MEDKIT, T.DASH, T.CANNON, T.BOMB, T.AMMO]
  types.forEach((type, i) => {
    const x = x0 + s * (1 + i * 2) + s / 2
    sceneItem(cx, type, x, itemY, 16, type === T.MEDKIT)
  })

  // 三个道具格
  const slotY = 200
  const keys = ['E', 'D', 'C']
  for (let i = 0; i < 3; i++) {
    const bx = 210 + i * 100
    sceneRoundRect(cx, bx, slotY - 26, 88, 52, 9)
    cx.fillStyle = 'rgba(18,22,29,0.9)'
    cx.fill()
    cx.strokeStyle = i === 0 ? 'rgba(255,205,90,0.7)' : 'rgba(255,255,255,0.16)'
    cx.lineWidth = i === 0 ? 2 : 1.2
    cx.stroke()
    sceneKey(cx, keys[i], bx + 19, slotY, 26, 22)
    if (i === 0) {
      sceneItem(cx, T.MEDKIT, bx + 58, slotY, 13)
    } else {
      sceneLabel(cx, '空', bx + 58, slotY, '#6d7f92')
    }
  }

  sceneTank(cx, 100, slotY, 40, 0)
  sceneArrow(cx, 130, slotY, 202, slotY, '#ffcd5a', 2.5, [4, 4])
  sceneLabel(cx, '按 E → D → C 顺序入栏', 360, 247, '#93a6ba')
}

// 第 5 步：机关 —— 踩开关开门、推箱填坑
function sceneMechanics(cx, time) {
  const s = 42
  // 左：踩下开关打开机关门
  sceneFloor(cx, 55, 80, 6, 3, s)
  const swX = 55 + s * 1.5
  const swY = 80 + s * 1.5
  sceneSwitch(cx, swX, swY, time)
  sceneTank(cx, swX, swY, s * 0.82, 0)
  // 坦克正踩在开关上，用一圈脉冲光提示触发
  const pulse = 0.5 + 0.5 * Math.sin(time / 300)
  cx.beginPath()
  cx.arc(swX, swY, 25, 0, Math.PI * 2)
  cx.strokeStyle = `rgba(67,214,201,${0.35 + 0.4 * pulse})`
  cx.lineWidth = 2
  cx.stroke()
  sceneArrow(cx, swX + 30, swY, 244, swY, 'rgba(67,214,201,0.8)', 2.5)
  sceneDoor(cx, 250, 80 + s, s, true)
  sceneLabel(cx, '机关开关 → 打开机关门', 181, 232, '#43d6c9')

  // 分隔线
  cx.save()
  cx.strokeStyle = 'rgba(255,255,255,0.08)'
  cx.lineWidth = 1
  cx.setLineDash([4, 6])
  cx.beginPath()
  cx.moveTo(360, 44)
  cx.lineTo(360, 222)
  cx.stroke()
  cx.restore()

  // 右：推箱填坑
  sceneFloor(cx, 390, 80, 7, 3, s)
  sceneCrateTile(cx, 432, 122, s)
  scenePitTile(cx, 516, 164, s)
  sceneArrow(cx, 478, 150, 519, 174, '#a8763f', 2.5)
  sceneLabel(cx, '推动推箱 → 填平坑洞', 537, 232, '#d8a867')
}

// 第 6 步：敌人 —— 近战、远程与 BOSS
function sceneEnemies(cx, time) {
  const s = 42
  // 近战
  sceneFloor(cx, 40, 110, 4, 2, s)
  const tankX = 80
  const ty = 152
  sceneTank(cx, tankX, ty, 40, 0)
  sceneMelee(cx, tankX + 34, ty, time)
  cx.beginPath()
  cx.arc(tankX + 34, ty, 27, 0, Math.PI * 2)
  cx.strokeStyle = 'rgba(255,80,80,0.5)'
  cx.lineWidth = 2
  cx.stroke()
  sceneLabel(cx, '近战 · 贴身 5 伤', 124, 52, '#ff8a8a')

  // 远程
  sceneFloor(cx, 260, 110, 4, 2, s)
  const rx = 344
  const ry = 152
  cx.save()
  cx.beginPath()
  cx.arc(rx, ry, 84, 0, Math.PI * 2)
  cx.setLineDash([5, 6])
  cx.strokeStyle = 'rgba(155,107,214,0.5)'
  cx.lineWidth = 1.5
  cx.stroke()
  cx.restore()
  sceneRanged(cx, rx, ry)
  const bt = (time % 900) / 900
  const bx = rx - 22 - 44 * bt
  cx.fillStyle = '#e2c4ff'
  cx.beginPath()
  cx.arc(bx, ry, 2.8, 0, Math.PI * 2)
  cx.fill()
  sceneLabel(cx, '远程 · 4 格射击', 344, 52, '#c9a6ff')

  // BOSS 穿墙激光
  sceneFloor(cx, 480, 110, 5, 2, s)
  const bossX = 580
  const bossY = 152
  sceneWallTile(cx, 630, 131, s)
  const beam = 0.55 + 0.45 * Math.sin(time / 140)
  cx.save()
  cx.strokeStyle = `rgba(255,80,130,${0.55 * beam})`
  cx.lineWidth = 10
  cx.beginPath()
  cx.moveTo(bossX, bossY)
  cx.lineTo(716, 122)
  cx.stroke()
  cx.strokeStyle = 'rgba(255,225,235,0.85)'
  cx.lineWidth = 3
  cx.beginPath()
  cx.moveTo(bossX, bossY)
  cx.lineTo(716, 122)
  cx.stroke()
  cx.restore()
  sceneBoss(cx, bossX, bossY, time)
  sceneLabel(cx, 'BOSS · 穿墙激光', 585, 52, '#ff7fa8')
}

// 第 7 步：成长 —— 配件用于坦克改装
function sceneGrowth(cx) {
  sceneFloor(cx, 40, 90, 4, 2, 42)
  sceneTank(cx, 124, 132, 42, 0)
  sceneLabel(cx, '坦克改装', 124, 196, '#8fa4b8')

  sceneRoundRect(cx, 245, 44, 430, 180, 12)
  cx.fillStyle = 'rgba(18,22,29,0.9)'
  cx.fill()
  cx.strokeStyle = 'rgba(255,255,255,0.1)'
  cx.lineWidth = 1.2
  cx.stroke()
  sceneLabel(cx, '配件 → 提升属性', 460, 64, '#8fa4b8', '600 12px "Microsoft YaHei", sans-serif')

  const tracks = [
    ['射程', 0.6, 5],
    ['弹夹', 0.4, 3],
    ['移速', 0.8, 7],
    ['血量', 0.3, 2],
  ]
  tracks.forEach(([name, fill, lv], i) => {
    const y = 94 + i * 33
    sceneLabel(cx, name, 270, y, '#c6d1dd', '600 13px "Microsoft YaHei", sans-serif', 'left')
    sceneRoundRect(cx, 325, y - 7, 230, 14, 7)
    cx.fillStyle = 'rgba(255,255,255,0.08)'
    cx.fill()
    cx.strokeStyle = 'rgba(255,255,255,0.12)'
    cx.lineWidth = 1
    cx.stroke()
    sceneRoundRect(cx, 325, y - 7, Math.max(14, 230 * fill), 14, 7)
    cx.fillStyle = '#ffcd5a'
    cx.fill()
    sceneLabel(cx, `Lv.${lv}`, 650, y, '#ffcd5a', '600 12px Consolas, monospace', 'right')
  })

  sceneLabel(cx, '每项最高 10 级 · 主界面随时改装', 460, 246, '#93a6ba')
}

const SCENE_DRAWERS = [sceneGoal, sceneMove, sceneShoot, sceneItems, sceneMechanics, sceneEnemies, sceneGrowth]

function renderTutorialScene(time) {
  if (!tutorialCtx) return
  if (!tutorialScreenEl || tutorialScreenEl.classList.contains('hidden')) return
  const cx = tutorialCtx
  cx.setTransform(SCENE_SCALE, 0, 0, SCENE_SCALE, 0, 0)
  cx.clearRect(0, 0, SCENE_W, SCENE_H)
  sceneBackdrop(cx)
  const draw = SCENE_DRAWERS[tutorialStep]
  if (draw) draw(cx, time)
}

// ---------- 右上角全屏按钮 ----------
const fullscreenBtn = document.getElementById('fullscreen-btn')

function isFullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement)
}

function updateFullscreenBtn() {
  if (!fullscreenBtn) return
  fullscreenBtn.textContent = isFullscreen() ? '⛶ 退出全屏' : '⛶ 全屏'
}

async function toggleFullscreen() {
  try {
    if (isFullscreen()) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen
      if (exit) await exit.call(document)
    } else {
      const el = document.documentElement
      const req = el.requestFullscreen || el.webkitRequestFullscreen
      if (req) await req.call(el)
    }
  } catch {
    // 浏览器不支持或被拒绝时忽略
  }
  updateFullscreenBtn()
}

if (fullscreenBtn) {
  fullscreenBtn.addEventListener('click', () => {
    sfx('ui')
    toggleFullscreen()
  })
  document.addEventListener('fullscreenchange', updateFullscreenBtn)
  document.addEventListener('webkitfullscreenchange', updateFullscreenBtn)
  updateFullscreenBtn()
}

// ---------- 皮肤：独立界面换色 / BOSS 掉落 ----------
const skinScreenEl = document.getElementById('skin-screen')
const skinSwatchEl = document.getElementById('skin-swatch')
const skinCountEl = document.getElementById('skin-count')
const skinCurEl = document.getElementById('skin-cur')
const skinBackBtn = document.getElementById('skin-back')
const skinCycleBtn = document.getElementById('skin-cycle')
const skinMenuBtn = document.getElementById('skin-menu-btn')
const skinSpecialEl = document.getElementById('skin-special')
const toastEl = document.getElementById('toast')
let toastTimer = 0

function updateMenuColor() {
  if (skinSwatchEl) skinSwatchEl.style.background = tankPalette().body
  if (skinCountEl) skinCountEl.textContent = `已解锁 ${unlockedSkins.size} / ${SKIN_TOTAL}`
  if (skinCurEl) {
    const sp = SPECIAL_SKINS.find((s) => s.id === tankSkin)
    skinCurEl.textContent = sp ? `当前皮肤：${sp.name}` : `当前颜色 #${tankSkin + 1}`
  }
  if (skinSpecialEl) {
    const list = SPECIAL_SKINS.map((s) => `${s.name}${ownedSpecial.has(s.id) ? '已拥有' : '未拥有'}`)
    skinSpecialEl.textContent = `特殊皮肤：${list.join(' / ')}（商店 500 金币）`
  }
}

function showToast(text) {
  if (!toastEl) return
  toastEl.textContent = text
  toastEl.classList.remove('hidden')
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600)
}

// 击败 BOSS：随机解锁一种还没有的颜色（不自动更换当前外观）
function unlockRandomSkin() {
  const locked = []
  for (let i = 0; i < SKIN_TOTAL; i++) if (!unlockedSkins.has(i)) locked.push(i)
  if (!locked.length) return false
  const pick = locked[Math.floor(Math.random() * locked.length)]
  unlockedSkins.add(pick)
  saveSkins()
  if (unlockedSkins.size >= SKIN_TOTAL) unlockAchievement('allColors')
  updateMenuColor()
  showToast(`解锁新坦克颜色！(${unlockedSkins.size}/${SKIN_TOTAL})，可在「皮肤」中切换`)
  sfx('level')
  return true
}

// 主界面：在已解锁颜色（含特殊皮肤）之间循环切换
function cycleSkin() {
  const list = [...unlockedSkins, ...ownedSpecial].sort((a, b) => a - b)
  if (!list.length) return
  const idx = list.indexOf(tankSkin)
  tankSkin = list[(idx + 1) % list.length]
  saveSkin()
  updateMenuColor()
  sfx('ui')
}

// 解锁特殊皮肤（商店购买后调用），返回是否成功
function unlockSpecialSkin(id) {
  if (!SPECIAL_SKINS.some((s) => s.id === id)) return false
  if (ownedSpecial.has(id)) return false
  ownedSpecial.add(id)
  saveSpecialSkins()
  updateMenuColor()
  return true
}

function openSkinScreen() {
  if (!skinScreenEl) return
  updateMenuColor()
  skinScreenEl.classList.remove('hidden')
  if (menuScreenEl) menuScreenEl.classList.add('hidden')
  sfx('ui')
}

function closeSkinScreen() {
  if (!skinScreenEl) return
  skinScreenEl.classList.add('hidden')
  if (menuScreenEl) menuScreenEl.classList.remove('hidden')
  updateMenuStats()
  sfx('ui')
}

if (skinSwatchEl) skinSwatchEl.addEventListener('click', cycleSkin)
if (skinCycleBtn) skinCycleBtn.addEventListener('click', cycleSkin)
if (skinBackBtn) skinBackBtn.addEventListener('click', closeSkinScreen)
if (skinMenuBtn) skinMenuBtn.addEventListener('click', openSkinScreen)
updateMenuColor()

// ---------- 分享 ----------
const shareMenuBtn = document.getElementById('share-menu-btn')
const shareDeathBtn = document.getElementById('share-death-btn')
const sharePauseBtn = document.getElementById('share-pause-btn')

function gameShareUrl() {
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    return location.origin + location.pathname
  }
  return location.href
}

function buildShareText(fromDeath) {
  if (fromDeath) {
    return `我在「坦克尖兵」打到了第 ${level} 关！最高纪录第 ${bestLevel} 关，来挑战我吧！`
  }
  const time = bestTime === null ? '' : `，最短用时 ${formatTime(bestTime)}`
  return `我在「坦克尖兵」最高打到了第 ${bestLevel} 关${time}，来挑战我吧！`
}

// 复制到剪贴板：优先 Clipboard API，不支持时退回临时 textarea
async function copyShareText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 继续尝试旧方案 */
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.top = '-1000px'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    /* 忽略 */
  }
  ta.remove()
  return ok
}

async function shareGame(fromDeath = false) {
  sfx('ui')
  const text = buildShareText(fromDeath)
  const url = gameShareUrl()
  const data = { title: '坦克尖兵 · 射击版', text, url }
  // 手机 / 平板优先唤起系统分享面板；桌面端直接复制链接更方便
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
  if (navigator.share && coarsePointer) {
    let can = true
    try {
      if (navigator.canShare) can = navigator.canShare(data)
    } catch {
      can = false
    }
    if (can) {
      try {
        await navigator.share(data)
        // 分享完成即解锁武器体验（全部武器可用到次日 0 点）
        grantWeaponPass()
        showToast(weaponPassLabel())
        return
      } catch (err) {
        // 用户主动取消分享时不再弹复制提示
        if (err && err.name === 'AbortError') return
      }
    }
  }
  const ok = await copyShareText(`${text}\n${url}`)
  if (ok) {
    grantWeaponPass()
    showToast(`分享链接已复制 · ${weaponPassLabel()}`)
  } else {
    showToast('复制失败，请手动复制浏览器地址')
  }
}

if (shareMenuBtn) shareMenuBtn.addEventListener('click', () => shareGame(false))
if (shareDeathBtn) shareDeathBtn.addEventListener('click', () => shareGame(true))
if (sharePauseBtn) sharePauseBtn.addEventListener('click', () => shareGame(false))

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
const upgradeDurEls = {
  range: document.getElementById('up-range-dur'),
  mag: document.getElementById('up-mag-dur'),
  speed: document.getElementById('up-speed-dur'),
  hp: document.getElementById('up-hp-dur'),
}
const upgradeScreenEl = document.getElementById('upgrade-screen')
const upgradeBackBtn = document.getElementById('upgrade-back')
const upgradeMenuBtn = document.getElementById('upgrade-menu-btn')
const upgradeLockEl = document.getElementById('upgrade-lock')
const trophyEl = document.getElementById('upgrade-trophy')
const toyLayerEl = document.getElementById('trophy-layer')

function updateUpgradeUI() {
  const locked = isUpgradeLocked()
  for (const k of PART_TRACKS) {
    const lv = upgrades[k]
    const lvEl = upgradeLvEls[k]
    if (lvEl) lvEl.textContent = lv >= UPGRADE_MAX ? 'MAX' : `Lv.${lv}`
    const pEl = upgradePartEls[k]
    if (pEl) pEl.textContent = `配件 ×${parts[k]}`
    const durMax = lv * DUR_PER_LEVEL[k]
    const durEl = upgradeDurEls[k]
    if (durEl) durEl.textContent = durMax > 0 ? `耐久 ${durability[k]}/${durMax}` : '耐久 --'
    const btn = upgradeBtns[k]
    if (btn) btn.disabled = locked || parts[k] < 1 || lv >= UPGRADE_MAX
  }
  if (trophyEl) trophyEl.textContent = String(trophies)
  if (upgradeLockEl) upgradeLockEl.classList.toggle('hidden', !locked)
}

// 花 1 个配件升 1 级（本局进行中禁止改装）
function buyUpgrade(k) {
  if (!PART_TRACKS.includes(k)) return
  if (isUpgradeLocked()) {
    showToast('本局进行中，无法更换配件')
    return
  }
  if (upgrades[k] >= UPGRADE_MAX || parts[k] < 1) return
  parts[k]--
  upgrades[k]++
  durability[k] = Math.min(upgrades[k] * DUR_PER_LEVEL[k], durability[k] + DUR_PER_LEVEL[k])
  if (player) player.speed = playerSpeed()
  saveProgress()
  updateUpgradeUI()
  sfx('ui')
}

// 配件安装独立界面
function openUpgradeScreen() {
  if (!upgradeScreenEl) return
  updateUpgradeUI()
  upgradeScreenEl.classList.remove('hidden')
  if (menuScreenEl) menuScreenEl.classList.add('hidden')
  sfx('ui')
}

function closeUpgradeScreen() {
  if (!upgradeScreenEl) return
  upgradeScreenEl.classList.add('hidden')
  if (menuScreenEl) menuScreenEl.classList.remove('hidden')
  updateMenuStats()
  sfx('ui')
}

for (const k of PART_TRACKS) {
  const btn = upgradeBtns[k]
  if (btn) btn.addEventListener('click', () => buyUpgrade(k))
}
if (upgradeBackBtn) upgradeBackBtn.addEventListener('click', closeUpgradeScreen)
if (upgradeMenuBtn) upgradeMenuBtn.addEventListener('click', openUpgradeScreen)
updateUpgradeUI()

// ---------- 商店（配件与特殊皮肤，5 小时刷新） ----------
const SHOP_KEY = 'tank_shop_v1'
const SHOP_PERIOD = 5 * 60 * 60 * 1000
const SHOP_PART_PRICE = 30
const SHOP_SKIN_PRICE = 500

const shopScreenEl = document.getElementById('shop-screen')
const shopMenuBtn = document.getElementById('shop-menu-btn')
const shopBackBtn = document.getElementById('shop-back')
const shopCountdownEl = document.getElementById('shop-countdown')
const shopPartBtns = {
  range: document.getElementById('shop-part-range'),
  mag: document.getElementById('shop-part-mag'),
  speed: document.getElementById('shop-part-speed'),
  hp: document.getElementById('shop-part-hp'),
}
const shopPartOwnedEls = {
  range: document.getElementById('shop-part-range-owned'),
  mag: document.getElementById('shop-part-mag-owned'),
  speed: document.getElementById('shop-part-speed-owned'),
  hp: document.getElementById('shop-part-hp-owned'),
}
const shopPartStateEls = {
  range: document.getElementById('shop-part-range-state'),
  mag: document.getElementById('shop-part-mag-state'),
  speed: document.getElementById('shop-part-speed-state'),
  hp: document.getElementById('shop-part-hp-state'),
}
const shopSkinBtns = {
  [SKIN_MOSQUITO]: document.getElementById('shop-skin-mosquito'),
  [SKIN_AP]: document.getElementById('shop-skin-ap'),
}
const shopSkinStateEls = {
  [SKIN_MOSQUITO]: document.getElementById('shop-skin-mosquito-state'),
  [SKIN_AP]: document.getElementById('shop-skin-ap-state'),
}
// 商店：可分享解锁的武器（下标即 WEAPONS 下标）
const SHOP_WEAPON_IDX = [1, 2, 3, 4, 5]
const shopWeaponBtns = {}
const shopWeaponStateEls = {}
SHOP_WEAPON_IDX.forEach((i) => {
  shopWeaponBtns[i] = document.getElementById(`shop-weapon-${WEAPONS[i].id}`)
  shopWeaponStateEls[i] = document.getElementById(`shop-weapon-${WEAPONS[i].id}-state`)
})

let shopState = null
let shopTimer = 0

function newShopState() {
  const sold = {}
  for (const k of PART_TRACKS) sold[k] = false
  return { expiresAt: Date.now() + SHOP_PERIOD, sold }
}

function saveShop() {
  try {
    localStorage.setItem(SHOP_KEY, JSON.stringify(shopState))
  } catch {
    /* 忽略 */
  }
}

function loadShop() {
  try {
    const d = JSON.parse(localStorage.getItem(SHOP_KEY) || 'null')
    if (d && Number.isFinite(d.expiresAt)) {
      const sold = {}
      for (const k of PART_TRACKS) sold[k] = !!(d.sold && d.sold[k])
      shopState = { expiresAt: d.expiresAt, sold }
      return
    }
  } catch {
    /* 忽略 */
  }
  shopState = newShopState()
  saveShop()
}

function ensureShopFresh() {
  if (!shopState || !Number.isFinite(shopState.expiresAt) || Date.now() >= shopState.expiresAt) {
    shopState = newShopState()
    saveShop()
  }
}

function shopRemainText() {
  const total = Math.ceil(Math.max(0, shopState.expiresAt - Date.now()) / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function updateShopUI() {
  ensureShopFresh()
  updateCoinUI()
  if (shopCountdownEl) shopCountdownEl.textContent = `距刷新 ${shopRemainText()}`
  for (const k of PART_TRACKS) {
    const sold = !!shopState.sold[k]
    const afford = coins >= SHOP_PART_PRICE
    if (shopPartOwnedEls[k]) shopPartOwnedEls[k].textContent = String(parts[k])
    if (shopPartStateEls[k]) {
      shopPartStateEls[k].textContent = sold ? '已售罄' : afford ? '点击购买' : '金币不足'
    }
    if (shopPartBtns[k]) shopPartBtns[k].disabled = sold || !afford
  }
  for (const sp of SPECIAL_SKINS) {
    const owned = ownedSpecial.has(sp.id)
    const afford = coins >= SHOP_SKIN_PRICE
    if (shopSkinStateEls[sp.id]) {
      shopSkinStateEls[sp.id].textContent = owned ? '已拥有' : afford ? '点击购买' : '金币不足'
    }
    if (shopSkinBtns[sp.id]) shopSkinBtns[sp.id].disabled = owned || !afford
  }
  for (const i of SHOP_WEAPON_IDX) {
    const unlocked = weaponUnlocked(i)
    if (shopWeaponStateEls[i]) {
      shopWeaponStateEls[i].textContent = unlocked ? '今天已解锁' : '点击分享'
    }
    if (shopWeaponBtns[i]) shopWeaponBtns[i].disabled = unlocked
  }
}

// 用金币购买 1 个配件（每种每个刷新周期限购 1 件）
function buyShopPart(k) {
  ensureShopFresh()
  if (!PART_TRACKS.includes(k)) return
  if (shopState.sold[k]) {
    showToast('该配件已售罄，等待刷新')
    return
  }
  if (coins < SHOP_PART_PRICE) {
    showToast(`金币不足，需要 ${SHOP_PART_PRICE} 金币`)
    return
  }
  parts[k]++
  coins -= SHOP_PART_PRICE
  shopState.sold[k] = true
  saveProgress()
  saveCoins()
  saveShop()
  updateUpgradeUI()
  updateShopUI()
  sfx('part')
  showToast(`购买成功：${PART_NAMES[k]}配件`)
}

// 用金币购买特殊皮肤（永久拥有，不自动替换当前皮肤）
function buyShopSkin(id) {
  const sp = SPECIAL_SKINS.find((s) => s.id === id)
  if (!sp || ownedSpecial.has(id)) return
  if (coins < SHOP_SKIN_PRICE) {
    showToast(`金币不足，需要 ${SHOP_SKIN_PRICE} 金币`)
    return
  }
  if (!unlockSpecialSkin(id)) return
  coins -= SHOP_SKIN_PRICE
  saveCoins()
  updateShopUI()
  sfx('part')
  showToast(`购买成功：${sp.name}皮肤，可在「皮肤」中切换`)
}

function openShopScreen() {
  if (!shopScreenEl) return
  ensureShopFresh()
  updateShopUI()
  shopScreenEl.classList.remove('hidden')
  if (menuScreenEl) menuScreenEl.classList.add('hidden')
  if (shopTimer) clearInterval(shopTimer)
  shopTimer = setInterval(updateShopUI, 1000)
  sfx('ui')
}

function closeShopScreen() {
  if (!shopScreenEl) return
  shopScreenEl.classList.add('hidden')
  if (menuScreenEl) menuScreenEl.classList.remove('hidden')
  if (shopTimer) {
    clearInterval(shopTimer)
    shopTimer = 0
  }
  updateMenuStats()
  sfx('ui')
}

for (const k of PART_TRACKS) {
  const btn = shopPartBtns[k]
  if (btn) btn.addEventListener('click', () => buyShopPart(k))
}
for (const sp of SPECIAL_SKINS) {
  const btn = shopSkinBtns[sp.id]
  if (btn) btn.addEventListener('click', () => buyShopSkin(sp.id))
}
for (const i of SHOP_WEAPON_IDX) {
  const btn = shopWeaponBtns[i]
  // 想用哪把就从哪张卡点分享：分享成功即解锁全部武器到次日 0 点
  if (btn) btn.addEventListener('click', () => shareGame(false))
}
if (shopBackBtn) shopBackBtn.addEventListener('click', closeShopScreen)
if (shopMenuBtn) shopMenuBtn.addEventListener('click', openShopScreen)

loadShop()
updateCoinUI()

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
  if (trophies >= 1) unlockAchievement('trophy1')
  if (trophies >= 5) unlockAchievement('trophy5')
  saveProgress()
  updateUpgradeUI()
  showToast('🏆 获得成就奖杯！')
  sfx('trophy')
}

newLevel()
requestAnimationFrame(frame)

// 游戏就绪：让坦克驶入终点后，加载动画自行淡出
if (typeof window.__tankLoadingDone === 'function') {
  window.__tankLoadingDone()
} else {
  const loadingScreenEl = document.getElementById('loading-screen')
  if (loadingScreenEl) {
    setTimeout(() => {
      loadingScreenEl.classList.add('is-hidden')
      setTimeout(() => loadingScreenEl.remove(), 600)
    }, 300)
  }
}

// PWA：支持“添加到主屏幕”后全屏启动
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      reg.update().catch(() => {
        /* 离线时忽略更新失败 */
      })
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

// 未死亡时离开页面或切到后台：保留本局进度
addEventListener('pagehide', saveRunProgress)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveRunProgress()
})
