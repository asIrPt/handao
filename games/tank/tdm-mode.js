/* 团竞模式运行器（嵌进坦克尖兵主程序）
 *
 * 设计边界（已确认）：
 *   · 道具全员禁用；场景完全静态（箱子打不碎、无推箱、无机关）
 *   · 默认 5v5，T 键可切回 1v1（结构一直是按 5v5 写的）
 *   · 由 game.js 的主循环驱动（frame(dt)），不自带 requestAnimationFrame，
 *     这样时间步长、暂停、音频、设置都与主游戏一致
 *   · 坦克造型与皮肤直接复用主游戏的 drawTankFigure（由 game.js 传进来）
 *
 * 对外只暴露 createTdmMode({ canvas, ctx, sfx, drawTank, playerLook, onExit })
 */

import { parseArena, FIELD_ARENA } from './arena.js'
import { createTdm, TDM_WEAPONS, TDM_CHARGE_TIME } from './tdm.js'
import { readMove, readAim, readFire, rayHits, cycleIndex, isTouchDevice } from './input.js'

const TILE = 32
const STEP = 1 / 60
// 镜头缩放：恢复成和关卡模式一致的 1.05（整张地图正好铺满画布高度），
// 底部 HUD 由页面在画布下方单独留空，不会再盖到地图
const ZOOM = 1.05
const KIND = { FLOOR: 0, WALL: 1, BOX: 2, COVER: 3, PIT: 4, DOOR: 5 }

const DEFAULT_OPTS = {
  teamSize: 5, // 默认 5v5；T 键可切回 1v1
  scoreLimit: 40, // 10 人局的击杀节奏比 1v1 快得多，目标相应拉高
  timeLimit: 300,
  // 每个 bot 开局掷一次难度（整局固定），一局里强弱的搭配每局都不同
  botSkill: 'random',
  playerWeapon: 0, // 和关卡模式一样默认 30mm 炮
}

// 队伍配色：玩家用自己选的皮肤，队友青绿，敌人红（造型与主游戏完全一致）
const ALLY_PAL = { body: '#3f7f66', turret: '#57a184', barrel: '#2f6552', stroke: '#1e3f34' }
const ENEMY_PAL = { body: '#b8514b', turret: '#cf726b', barrel: '#8d3c37', stroke: '#5c2320' }

const STYLE = `
#tdm-hud { position: fixed; inset: 0; pointer-events: none; z-index: 205;
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
#tdm-hud .tdm-top { position: absolute; top: 12px; left: 50%; transform: translateX(-50%);
  display: flex; gap: 16px; align-items: center; padding: 6px 18px; border-radius: 999px;
  background: rgba(12, 17, 22, .82); border: 1px solid #2b3946; color: #dfe7e2;
  font-size: 14px; letter-spacing: .5px; }
#tdm-hud .tdm-top b { font-size: 18px; }
#tdm-hud .tdm-a { color: #7fd4a0; }
#tdm-hud .tdm-b { color: #e08c8c; }
#tdm-hud .tdm-clock { color: #9fb2a9; font-variant-numeric: tabular-nums; min-width: 46px; text-align: center; }
/* 说明 / 图例：放在画面左侧偏上方（地图左侧的空白区），不再压住摇杆和底部 HUD */
#tdm-hud .tdm-help { position: absolute; left: 12px; top: 12px; color: #7f8f88;
  font-size: 12px; line-height: 1.7; background: rgba(12, 17, 22, .7);
  padding: 8px 12px; border-radius: 8px; border: 1px solid #22302b; max-width: 236px; }
/* 端游 / 手机两套说明文案，按设备切换 */
#tdm-hud .tdm-help-m { display: none; }
@media (hover: none), (max-width: 900px) {
  #tdm-hud .tdm-help { left: 10px; top: 10px; max-width: 152px; font-size: 10.5px;
    line-height: 1.5; padding: 6px 8px; background: rgba(12, 17, 22, .82); }
  #tdm-hud .tdm-help-d { display: none; }
  #tdm-hud .tdm-help-m { display: block; }
}
#tdm-hud .tdm-over { position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px;
  background: rgba(8, 12, 15, .74); pointer-events: auto; }
#tdm-hud .tdm-over.hidden { display: none; }
#tdm-hud .tdm-over h1 { margin: 0; font-size: 32px; letter-spacing: 3px; color: #eaf4ee; }
#tdm-hud .tdm-over p { margin: 0; color: #93a49c; font-size: 13px; }
#tdm-hud .tdm-pause { position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 14px; pointer-events: auto;
  background: rgba(5, 8, 12, .92); }
#tdm-hud .tdm-pause.hidden { display: none; }
#tdm-hud .tdm-banner { position: absolute; top: 58px; left: 50%; transform: translateX(-50%);
  display: flex; flex-direction: column; align-items: center; gap: 3px; text-align: center;
  pointer-events: none; }
#tdm-hud .tdm-banner.hidden { display: none; }
#tdm-hud .tdm-banner b { font-size: 30px; letter-spacing: 5px; color: #ffe28a;
  text-shadow: 0 0 16px rgba(255, 200, 90, .6), 0 2px 8px rgba(0, 0, 0, .8);
  animation: tdm-banner-in .2s ease-out; }
#tdm-hud .tdm-banner span { font-size: 12px; letter-spacing: 2px; color: #cbd7d0;
  text-shadow: 0 1px 4px rgba(0, 0, 0, .8); }
#tdm-hud .tdm-banner.bad b { color: #ff9a8a; text-shadow: 0 0 16px rgba(255, 110, 90, .5), 0 2px 8px rgba(0, 0, 0, .8); }
@keyframes tdm-banner-in { from { transform: scale(.7); opacity: 0 } to { transform: scale(1); opacity: 1 } }
`

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

export function createTdmMode(opts = {}) {
  const canvas = opts.canvas
  const ctx = opts.ctx
  const sfx = opts.sfx || (() => {})
  const onExit = opts.onExit || (() => {})
  // 对局结束时通知主游戏发奖励（数组：获胜 5 金币，失败 / 平局 1 金币）
  const onResult = opts.onResult || null
  // 主游戏传进来的坦克画法与玩家当前皮肤
  const drawTank = opts.drawTank || null
  const playerLook = opts.playerLook || (() => null)
  // 关卡模式的图块画法（墙体、地面、箱子、坑都用同一套美术）
  const drawTile = opts.drawTile || null
  const tileTypes = opts.tileTypes || null
  // 关卡模式的自动开火 / 触屏方案也要一起沿用
  const autoFire = opts.autoFire || (() => true)
  const toggleAutoFire = opts.toggleAutoFire || null
  // 手机端摇杆输入 + 下方 HUD 刷新
  const readTouch = opts.readTouch || null
  const onHud = opts.onHud || null
  // 键位跟随关卡模式的按键设置
  const getBindings = opts.bindings || (() => ({ forward: 'KeyW', backward: 'KeyS', left: 'KeyA', right: 'KeyD' }))
  // 暂停菜单里的「按键设置」交给主游戏打开（复用同一份键位界面）
  const onOpenBindings = opts.onOpenBindings || null
  // 键位界面打开期间要把团竞自己的输入全部屏蔽掉
  const inputBlocked = opts.inputBlocked || (() => false)

  const styleEl = document.createElement('style')
  styleEl.textContent = STYLE
  document.head.appendChild(styleEl)

  const arena = parseArena(FIELD_ARENA)
  const mapW = arena.w * TILE
  const mapH = arena.h * TILE
  const cam = { x: mapW / 2, y: mapH / 2 }

  const cfg = { ...DEFAULT_OPTS }
  // 炮口位置跟着皮肤走（玩家穿了蚊子 / 穿甲弹，炮管更长，子弹从炮口出）
  const makeMatch = () => createTdm({ arena, ...cfg, muzzleOf: (u) => lookOf(u).muzzle || 23 })
  let match = makeMatch()

  // ---------- HUD ----------
  const hud = document.createElement('div')
  hud.id = 'tdm-hud'
  hud.innerHTML = `
    <div class="tdm-top">
      <span class="tdm-a">A <b data-ref="sa">0</b></span>
      <span class="tdm-clock" data-ref="clock">3:00</span>
      <span class="tdm-b"><b data-ref="sb">0</b> B</span>
    </div>
    <div class="tdm-banner hidden" data-ref="banner">
      <b data-ref="bannerTitle"></b>
      <span data-ref="bannerSub"></span>
    </div>
    <div class="tdm-help tdm-help-d">
      WASD 八方向移动 · 鼠标瞄准炮筒 · 左键开火（120mm 按住蓄力，松手发射）<br />
      R 换弹 · 1–6 或滚轮换枪（仅复活后的 1.5 秒无敌内）· T 切换 5v5 / 1v1（重开）· Esc 暂停<br />
      5v5 先得 40 分或 5 分钟到比分高者胜 · 阵亡 3 秒后复活 · 每局 bot 强度随机
    </div>
    <div class="tdm-help tdm-help-m">
      左摇杆移动 · 右侧摇杆：方案一拖动瞄准、松手发射；方案二按住持续开火（炮筒跟左摇杆）<br />
      「换弹」键换弹 · 点底部武器名换枪（仅复活后的 1.5 秒无敌内）<br />
      开启自动开火后，方案一准星压住敌人会自动连发（120mm 按住持续蓄力，瞄准敌人且蓄满自动发射，松手发射）<br />
      右侧「暂停」：继续 / 自动开火 / 重开一局 / 返回主菜单
    </div>
    <div class="tdm-over hidden">
      <h1 data-ref="title">A 队胜</h1>
      <p data-ref="sub">按任意键再来一局 · Esc 返回主菜单</p>
    </div>
    <div class="tdm-pause hidden">
      <div class="pause-title">已暂停</div>
      <div class="death-sub">团竞对战 · 继续或退出</div>
      <div class="pause-actions">
        <button class="restart" type="button" data-act="resume">继续对战</button>
        <button class="restart ghost" type="button" data-act="restart">重开一局</button>
        <button class="restart ghost desktop-only" type="button" data-act="binds">按键设置</button>
        <button class="restart ghost mobile-only" type="button" data-act="autofire">自动开火：开</button>
        <button class="restart ghost" type="button" data-act="exit">返回主菜单</button>
      </div>
    </div>`
  document.body.appendChild(hud)
  const ref = (n) => hud.querySelector(`[data-ref="${n}"]`)
  const el = {
    sa: ref('sa'),
    sb: ref('sb'),
    clock: ref('clock'),
    title: ref('title'),
    sub: ref('sub'),
    over: hud.querySelector('.tdm-over'),
    pause: hud.querySelector('.tdm-pause'),
    autoFireBtn: hud.querySelector('[data-act="autofire"]'),
    banner: ref('banner'),
    bannerTitle: ref('bannerTitle'),
    bannerSub: ref('bannerSub'),
  }
  function refreshAutoFireLabel() {
    if (el.autoFireBtn) el.autoFireBtn.textContent = `自动开火：${autoFire() ? '开' : '关'}`
  }

  // ---------- 状态 ----------
  const keys = new Set()
  // 鼠标按键状态（鼠标侧键/中键/右键也可绑定移动、开火等）
  const mouseHeld = new Set()
  let mouseDown = false
  let paused = false
  let pendingShot = false
  let hintCool = 0
  const mouse = { x: 0, y: 0 }
  // 车体朝向：桌面由 A/D 积分出来，手机跟左摇杆；炮塔另外跟鼠标 / 右摇杆
  let bodyAim = 0
  let wasAlive = true
  const feed = []
  const fx = []
  const muzzle = new Map()
  let hurtFlash = 0
  let acc = 0
  let destroyed = false
  // 击杀播报：连杀数、是否出过首杀、横幅剩余时间
  let streak = 0
  let firstBlood = false
  let bannerT = 0
  // 结算界面停留 2 秒后才接受「按任意键 / 点击屏幕再来一局」，避免误触跳过
  const OVER_WAIT = 2
  const WIN_COINS = 5
  const LOSE_COINS = 1
  let overAt = 0
  let lastReward = 0
  function overWaitLeft() {
    if (!match.over || !overAt) return 0
    return Math.max(0, OVER_WAIT - (performance.now() - overAt) / 1000)
  }

  function restart(extra = {}) {
    Object.assign(cfg, extra)
    match = makeMatch()
    feed.length = 0
    fx.length = 0
    muzzle.clear()
    hurtFlash = 0
    acc = 0
    paused = false
    mouseDown = false
    mouseHeld.clear()
    keys.clear()
    bodyAim = match.player ? match.player.angle : 0
    wasAlive = true
    streak = 0
    firstBlood = false
    bannerT = 0
    overAt = 0
    lastReward = 0
    el.over.classList.add('hidden')
    el.pause.classList.add('hidden')
    el.banner.classList.add('hidden')
  }

  // 屏幕中上方的击杀播报（连杀 / 团灭）
  function showBanner(title, sub, bad = false) {
    if (!el.banner) return
    el.bannerTitle.textContent = title
    el.bannerSub.textContent = sub || ''
    el.banner.classList.toggle('bad', !!bad)
    el.banner.classList.remove('hidden')
    // 让弹入动画每次重播
    el.bannerTitle.style.animation = 'none'
    void el.bannerTitle.offsetWidth
    el.bannerTitle.style.animation = ''
    bannerT = 1.8
  }

  // 一条击杀事件：音效 + 击杀信息 + 连杀 / 团灭播报
  function handleKill(e, me) {
    const byMe = !!me && e.killer === me.id
    const onMe = !!me && e.victim === me.id
    const allyKill = !!me && e.team === me.team
    const victimTeam = String(e.victim || '')[0]
    const head = firstBlood ? '' : '首杀！'
    firstBlood = true
    if (onMe) streak = 0

    // 连杀判定（只有自己的击杀才累加）
    let streakLabel = ''
    if (byMe) {
      streak++
      streakLabel = streak === 2 ? '双杀' : streak === 3 ? '三杀' : streak === 4 ? '四杀' : streak >= 5 ? '五杀' : ''
    }

    // 音效：自己的击杀用旧的爆炸音；队友 / 对面互杀不发声
    if (byMe) {
      sfx('kill')
      if (streakLabel) sfx('multiKill')
    } else if (onMe) {
      sfx('death')
    }

    // 击杀信息（金色 = 自己，绿色 = 队友，红色 = 敌方）
    const tone = byMe ? 'self' : onMe ? 'enemy' : allyKill ? 'ally' : 'enemy'
    const killerName = byMe ? '你' : e.killer
    const victimName = onMe ? '你' : e.victim
    feed.unshift({ text: `${head}${killerName} 击杀 ${victimName}`, t: 4, tone })

    // 连杀播报
    if (streakLabel && me) {
      showBanner(streakLabel, `连杀 ${streak} · ${TDM_WEAPONS[me.weaponIndex]?.name || ''}`)
    }

    // 团灭播报：这一下把对面全打光了
    const wipedOut = !match.units.some((u) => u.alive && u.team === victimTeam)
    if (wipedOut) {
      if (byMe || allyKill) {
        showBanner('团灭！', `${victimTeam} 队全员阵亡`)
        sfx('wipe')
      } else if (onMe) {
        showBanner('全队阵亡', '等复活重来', true)
        sfx('wipe')
      }
    }
  }

  function spark(x, y, n = 6) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2
      const sp = 60 + Math.random() * 160
      fx.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.22 + Math.random() * 0.18, t: 0 })
    }
  }

  // ---------- 输入 ----------
  // 屏幕坐标 → 世界坐标（经过镜头缩放与跟随）
  function toWorld(e) {
    const r = canvas.getBoundingClientRect()
    const sx = (e.clientX - r.left) * (canvas.width / r.width)
    const sy = (e.clientY - r.top) * (canvas.height / r.height)
    mouse.x = cam.x + (sx - canvas.width / 2) / ZOOM
    mouse.y = cam.y + (sy - canvas.height / 2) / ZOOM
  }
  function onMove(e) {
    if (inputBlocked()) return
    toWorld(e)
  }
  function onDown(e) {
    if (inputBlocked()) return
    // 点在暂停/结算/按钮上不算操作
    if (e.target && e.target.closest && e.target.closest('#tdm-hud')) return
    if (paused) return
    toWorld(e)
    const code = 'Mouse' + e.button
    const binds = getBindings()
    if (binds.pause === code) {
      if (match.over) {
        destroy()
        onExit()
      } else {
        setPaused(!paused)
      }
      e.preventDefault()
      return
    }
    if (match.over) return
    mouseHeld.add(code)
    if (binds.fire === code) mouseDown = true
    else if (binds.reload === code) match.reload()
    e.preventDefault()
  }
  function onUp(e) {
    const code = 'Mouse' + e.button
    mouseHeld.delete(code)
    if (e.button === 0 || getBindings().fire === code) mouseDown = false
  }
  function setPaused(v) {
    paused = v
    mouseDown = false
    mouseHeld.clear()
    keys.clear()
    el.pause.classList.toggle('hidden', !paused)
    if (paused) refreshAutoFireLabel()
  }
  function onKeyDown(e) {
    // 键位设置界面打开时，按键全交给它，别让团竞跟着响应（Esc 也不能关暂停）
    if (inputBlocked()) return
    if (e.repeat && e.code !== 'KeyW' && e.code !== 'KeyS') return
    const binds = getBindings()
    // 暂停键跟随自定义键位（默认 Esc）：对局结束后直接回主菜单，其余时候开关暂停菜单
    if (e.code === (binds.pause || 'Escape')) {
      if (match.over) {
        destroy()
        onExit()
      } else {
        setPaused(!paused)
      }
      e.preventDefault()
      return
    }
    if (paused) return
    // 对局结束后按任意键再来一局（Esc 留给暂停菜单里的返回主菜单）
    if (match.over) {
      e.preventDefault()
      if (overWaitLeft() > 0) return
      restart()
      return
    }
    if (e.code === (binds.reload || 'KeyR')) {
      match.reload()
      return
    }
    if (e.code === 'KeyT') {
      restart({ teamSize: cfg.teamSize === 1 ? 5 : 1 })
      return
    }
    if (/^Digit[1-6]$/.test(e.code)) {
      trySwitchWeapon(Number(e.code.slice(5)) - 1)
      return
    }
    if (binds.fire && e.code === binds.fire) e.preventDefault()
    if (['KeyW', 'KeyS', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) e.preventDefault()
    keys.add(e.code)
  }
  function onKeyUp(e) {
    keys.delete(e.code)
  }
  function onBlur() {
    keys.clear()
    mouseHeld.clear()
    mouseDown = false
  }
  function preventCtx(e) {
    e.preventDefault()
  }
  // 滚轮切枪（和关卡模式一致：向下滚下一把，向上滚上一把）
  // 换枪：只在复活无敌期间允许，被拒绝时给一条提示
  function trySwitchWeapon(idx) {
    if (match.setWeapon(idx)) return
    if (!match.canSwitchWeapon()) {
      if (hintCool <= 0) {
        feed.unshift({ text: '换枪：只能在复活后的无敌时间内', t: 2, tone: 'note' })
        hintCool = 1.2
      }
    }
  }
  function tryCycleWeapon(dir) {
    const p = match.player
    if (!p) return
    trySwitchWeapon(cycleIndex(p.weaponIndex, dir, TDM_WEAPONS.length))
  }

  function onWheel(e) {
    if (inputBlocked() || paused) return
    e.preventDefault()
    tryCycleWeapon(e.deltaY > 0 ? 1 : -1)
  }
  function onPauseClick(e) {
    const btn = e.target && e.target.closest && e.target.closest('[data-act]')
    if (!btn) return
    const act = btn.dataset.act
    if (act === 'resume') setPaused(false)
    else if (act === 'restart') {
      restart()
      setPaused(false)
    } else if (act === 'binds') {
      // 复用关卡模式的键位界面；对战保持暂停，关掉界面就回到这个暂停菜单
      if (onOpenBindings) onOpenBindings()
    } else if (act === 'autofire') {
      if (toggleAutoFire) toggleAutoFire()
      refreshAutoFireLabel()
    } else if (act === 'exit') {
      setPaused(false)
      destroy()
      onExit()
    }
  }

  // 结算界面：点一下（手机上就是按一下屏幕）再来一局（停留 2 秒后生效）
  function onOverClick() {
    if (!match.over || paused || overWaitLeft() > 0) return
    restart()
  }

  // 鼠标挂在 window 上：和关卡模式一样，鼠标移出画布仍然能瞄准和开火
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mousedown', onDown)
  canvas.addEventListener('contextmenu', preventCtx)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  el.pause.addEventListener('click', onPauseClick)
  el.over.addEventListener('click', onOverClick)
  window.addEventListener('mouseup', onUp)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)

  function destroy() {
    if (destroyed) return
    destroyed = true
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mousedown', onDown)
    canvas.removeEventListener('contextmenu', preventCtx)
    canvas.removeEventListener('wheel', onWheel)
    el.pause.removeEventListener('click', onPauseClick)
    el.over.removeEventListener('click', onOverClick)
    window.removeEventListener('mouseup', onUp)
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('keyup', onKeyUp)
    window.removeEventListener('blur', onBlur)
    hud.remove()
    styleEl.remove()
  }

  function updateCamera() {
    const me = match.player
    const viewW = canvas.width / ZOOM
    const viewH = canvas.height / ZOOM
    const tx = me && me.alive ? me.x : cam.x
    const ty = me && me.alive ? me.y : cam.y
    cam.x = mapW <= viewW ? mapW / 2 : clamp(tx, viewW / 2, mapW - viewW / 2)
    cam.y = mapH <= viewH ? mapH / 2 : clamp(ty, viewH / 2, mapH - viewH / 2)
  }

  // 队伍观感：玩家用自己皮肤，队友青绿，敌人红
  function lookOf(u) {
    if (u.isPlayer) {
      const l = playerLook()
      if (l) return l
    }
    const ally = u.team === match.config.playerTeam
    return { pal: ally ? ALLY_PAL : ENEMY_PAL, skin: 0, muzzle: 23 }
  }

  // 自动开火判定：复用 input.js 的射线判定（和关卡模式同一套）
  function aimHitsEnemy(me, angle) {
    const w = TDM_WEAPONS[me.weaponIndex]
    const range = (me.charging ? w.chargeRange || w.range : w.range) * TILE
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    return rayHits({
      x: me.x,
      y: me.y,
      angle,
      range,
      pad: 4,
      targets: match.units.filter((u) => u.alive && u.team !== me.team),
      blockedAt: (d) => !match.world.canSee(me.x, me.y, me.x + dx * d, me.y + dy * d),
    })
  }

  // ---------- 单帧模拟 ----------
  function simulate(h) {
    const me = match.player
    const hpBefore = new Map(match.units.map((u) => [u.id, u.hp]))
    const shotsBefore = new Map(match.units.map((u) => [u.id, u.shots]))
    const reloadBefore = new Map(match.units.map((u) => [u.id, u.reloading]))
    const flyingBefore = match.bullets.slice()

    if (me) {
      const t = readTouch ? readTouch() : null
      const w = TDM_WEAPONS[me.weaponIndex]
      // 摇杆状态（没接触屏时给一份空的，交同样一套 readMove/readAim 处理）
      const tm = t
        ? { active: t.moveActive, x: t.moveX, y: t.moveY, aim: t.moveAngle, used: true }
        : { active: false, x: 0, y: 0, aim: 0, used: false }
      const ta = t
        ? { active: t.aimActive, used: t.aimUsed, angle: t.aimAngle }
        : { active: false, used: false, angle: 0 }
      const binds = getBindings()
      const mv = readMove({ keys, mouseHeld, bindings: binds, touchMove: tm })
      const keyFire = !!(binds.fire && keys.has(binds.fire))
      // 车体：手机跟左摇杆方向，桌面朝 WASD 的合方向（复活时跟着出生朝向重置）
      if (me.alive && !wasAlive) bodyAim = me.angle
      wasAlive = me.alive
      if (me.alive) {
        if (mv.fromStick) bodyAim = mv.stickAngle
        else if (mv.move) bodyAim = mv.heading
      }
      // 炮塔：桌面跟鼠标，手机跟右摇杆（没拖过就跟车体）
      const aimFallback = isTouchDevice() ? bodyAim : Math.atan2(mouse.y - me.y, mouse.x - me.x)
      const aim = readAim(ta, aimFallback)
      const fireState = readFire({
        firingHold: mouseDown || keyFire || !!(t && t.firingHeld),
        aimActive: ta.active,
        aimUsed: ta.used,
        scheme: t ? t.scheme : 1,
        isCharge: !!w.charge,
        autoFire: autoFire(),
        autoTargetOk: aimHitsEnemy(me, aim),
        chargeT: me.chargeT,
        chargeTime: TDM_CHARGE_TIME,
        single: pendingShot,
      })
      if (pendingShot) pendingShot = false
      // 团竞里“满蓄力自动发射”就是本帧不按开火（PvE 那边是自己打一发）
      const fire = fireState.autoRelease ? false : fireState.hold
      // 车体按比例转向移动方向，炮塔直接吃算好的角度
      match.setPlayerIntent({
        move: mv.move,
        face: bodyAim,
        aim,
        fire,
        throttle: mv.throttle,
        dirX: mv.dirX,
        dirY: mv.dirY,
        snapAim: true,
      })
    }
    match.update(h)
    const flyingAfter = new Set(match.bullets)

    for (const u of match.units) {
      if (u.shots > (shotsBefore.get(u.id) ?? 0)) {
        muzzle.set(u.id, { t: 0.07 })
        if (u.isPlayer) sfx('shoot')
      }
      if (!reloadBefore.get(u.id) && u.reloading && u.isPlayer) sfx('reload')
    }
    for (const b of flyingBefore) {
      if (flyingAfter.has(b)) continue
      spark(b.x, b.y, b.splash ? 12 : 5)
      // 只有自己的炮弹才发声：队友 / 对面的爆炸音全部静音，免得听成一堆乱响
      if (me && b.ownerId === me.id) sfx(b.splash ? 'bomb' : 'impact')
    }
    for (const u of match.units) {
      const before = hpBefore.get(u.id) ?? 0
      if (before > u.hp) {
        spark(u.x, u.y, 8)
        if (u.isPlayer) {
          hurtFlash = 1
          sfx('hurt')
        } else {
          sfx('hit')
        }
      }
    }
    for (const e of match.drainEvents()) {
      if (e.type === 'kill') handleKill(e, me)
      else if (e.type === 'over') {
        feed.unshift({ text: e.winner ? `${e.winner} 队达成目标` : '时间到', t: 5, tone: 'self' })
      }
    }
    if (bannerT > 0) {
      bannerT -= h
      if (bannerT <= 0 && el.banner) el.banner.classList.add('hidden')
    }
    for (let i = feed.length - 1; i >= 0; i--) {
      feed[i].t -= h
      if (feed[i].t <= 0) feed.splice(i, 1)
    }
    for (let i = fx.length - 1; i >= 0; i--) {
      const p = fx[i]
      p.t += h
      if (p.t >= p.life) {
        fx.splice(i, 1)
        continue
      }
      p.x += p.vx * h
      p.y += p.vy * h
      p.vx *= 0.9
      p.vy *= 0.9
    }
    hurtFlash = Math.max(0, hurtFlash - h * 2.2)
    hintCool = Math.max(0, hintCool - h)
    for (const [id, m] of muzzle) {
      m.t -= h
      if (m.t <= 0) muzzle.delete(id)
    }
  }

  // ---------- 绘制（全部使用世界坐标，镜头在 drawFrame 里统一变换） ----------
  // 竞技场图块直接复用关卡模式的美术：墙 / 地面 / 箱子 / 坑 / 门
  function tileTypeOf(k) {
    if (!tileTypes) return null
    if (k === KIND.WALL) return tileTypes.WALL
    if (k === KIND.BOX) return tileTypes.BOX
    if (k === KIND.COVER) return tileTypes.CRATE
    if (k === KIND.PIT) return tileTypes.PIT
    return tileTypes.FLOOR
  }

  function drawArena(time) {
    for (let y = 0; y < arena.h; y++) {
      for (let x = 0; x < arena.w; x++) {
        const k = match.world.kindAt(x, y)
        const t = tileTypeOf(k)
        if (drawTile && t !== null) {
          drawTile(t, x, y, time)
          continue
        }
        // 没接主游戏画法时的兜底
        const px = x * TILE
        const py = y * TILE
        if (k === KIND.WALL) {
          ctx.fillStyle = '#3f4959'
          ctx.fillRect(px, py, TILE, TILE)
          ctx.strokeStyle = '#333c49'
          ctx.lineWidth = 2
          ctx.strokeRect(px + 1, py + 1, TILE - 2, TILE - 2)
        } else {
          ctx.fillStyle = (x + y) % 2 ? '#252c37' : '#232a34'
          ctx.fillRect(px, py, TILE, TILE)
        }
      }
    }
    // 出生点标记：用关卡模式起点那套细圈
    ctx.lineWidth = 2
    for (const [list, color] of [
      [arena.spawnA, 'rgba(120, 220, 140, 0.3)'],
      [arena.spawnB, 'rgba(230, 120, 120, 0.3)'],
    ]) {
      ctx.strokeStyle = color
      for (const s of list) {
        ctx.beginPath()
        ctx.arc((s.tx + 0.5) * TILE, (s.ty + 0.5) * TILE, TILE * 0.34, 0, Math.PI * 2)
        ctx.stroke()
      }
    }
  }

  function drawAimLine(p) {
    if (!p || !p.alive) return
    const w = TDM_WEAPONS[p.weaponIndex]
    const range = (p.charging ? w.chargeRange || w.range : w.range) * TILE
    ctx.save()
    ctx.setLineDash([6, 8])
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(p.x, p.y)
    ctx.lineTo(p.x + Math.cos(p.turret) * range, p.y + Math.sin(p.turret) * range)
    ctx.stroke()
    ctx.restore()
  }

  function drawUnit(u) {
    if (!u.alive) return
    const me = u.isPlayer
    const ally = u.team === match.config.playerTeam
    const look = lookOf(u)
    const m = muzzle.get(u.id)

    // 队伍光圈：皮肤颜色可能和敌人撞色，用脚下的圈来分辨敌我
    ctx.strokeStyle = ally ? 'rgba(110, 220, 160, .5)' : 'rgba(230, 110, 110, .5)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(u.x, u.y, 17, 0, Math.PI * 2)
    ctx.stroke()

    if (drawTank) {
      drawTank({
        x: u.x,
        y: u.y,
        bodyAngle: u.angle,
        turret: u.turret,
        pal: look.pal,
        skin: look.skin,
        muzzleFlash: m ? m.t : 0,
      })
    } else {
      ctx.save()
      ctx.translate(u.x, u.y)
      ctx.rotate(u.angle)
      ctx.fillStyle = '#2b3138'
      ctx.fillRect(-14, -12, 28, 7)
      ctx.fillRect(-14, 5, 28, 7)
      ctx.fillStyle = look.pal.body
      ctx.fillRect(-13, -8, 26, 16)
      ctx.restore()
      ctx.save()
      ctx.translate(u.x, u.y)
      ctx.rotate(u.turret)
      ctx.fillStyle = look.pal.barrel
      ctx.fillRect(6, -3, 17, 6)
      ctx.beginPath()
      ctx.arc(0, 0, 7, 0, Math.PI * 2)
      ctx.fillStyle = look.pal.turret
      ctx.fill()
      ctx.restore()
    }

    const hpW = 30
    const ratio = Math.max(0, u.hp / u.maxHp)
    ctx.fillStyle = 'rgba(0, 0, 0, .55)'
    ctx.fillRect(u.x - hpW / 2 - 1, u.y - 29, hpW + 2, 6)
    ctx.fillStyle = ally ? (me ? '#7cf0b0' : '#57a184') : '#e07575'
    ctx.fillRect(u.x - hpW / 2, u.y - 28, hpW * ratio, 4)
    if (match.time < u.invulnUntil) {
      ctx.strokeStyle = 'rgba(160, 220, 255, .8)'
      ctx.beginPath()
      ctx.arc(u.x, u.y, 21, 0, Math.PI * 2)
      ctx.stroke()
    }
    if (u.charging) {
      ctx.strokeStyle = 'rgba(255, 226, 138, .9)'
      ctx.beginPath()
      ctx.arc(u.x, u.y, 23, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (u.chargeT / 0.7))
      ctx.stroke()
    }
    if (u.reloading) {
      ctx.fillStyle = 'rgba(255, 255, 255, .75)'
      ctx.font = '11px system-ui'
      ctx.textAlign = 'center'
      ctx.fillText('换弹', u.x, u.y + 34)
      ctx.textAlign = 'left'
    }
  }

  function drawFrame() {
    updateCamera()

    ctx.fillStyle = '#070a0f'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.save()
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.scale(ZOOM, ZOOM)
    ctx.translate(-cam.x, -cam.y)

    drawArena(performance.now())
    const me = match.player
    drawAimLine(me)
    for (const u of match.units) drawUnit(u)
    for (const p of fx) {
      ctx.globalAlpha = 1 - p.t / p.life
      ctx.fillStyle = '#ffd98a'
      ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3)
    }
    ctx.globalAlpha = 1
    ctx.fillStyle = '#ffe28a'
    for (const b of match.bullets) {
      ctx.beginPath()
      ctx.arc(b.x, b.y, 3.2, 0, Math.PI * 2)
      ctx.fill()
    }
    if (hurtFlash > 0) {
      ctx.fillStyle = `rgba(200, 50, 50, ${hurtFlash * 0.18})`
      ctx.fillRect(0, 0, mapW, mapH)
    }
    ctx.restore()

    // ---- 屏幕坐标层：击杀信息 / 复活倒计时 ----
    ctx.textAlign = 'right'
    ctx.font = '12px system-ui'
    let y = 96
    for (const line of feed) {
      const a = Math.min(1, line.t)
      // 金色 = 自己的击杀，绿色 = 队友，红色 = 敌方，灰色 = 系统提示
      const rgb =
        line.tone === 'self'
          ? '255, 226, 138'
          : line.tone === 'ally'
            ? '150, 224, 184'
            : line.tone === 'note'
              ? '210, 220, 228'
              : '240, 150, 150'
      ctx.fillStyle = `rgba(${rgb}, ${a})`
      ctx.fillText(line.text, canvas.width - 16, y)
      y += 18
    }
    ctx.textAlign = 'left'
    if (me && !me.alive) {
      ctx.textAlign = 'center'
      ctx.font = 'bold 18px system-ui'
      ctx.fillStyle = 'rgba(230, 240, 235, .92)'
      ctx.fillText(
        `${Math.max(0, me.respawnAt - match.time).toFixed(1)} 秒后复活`,
        canvas.width / 2,
        canvas.height / 2 + 70,
      )
      ctx.textAlign = 'left'
    }

    const score = match.score
    el.sa.textContent = score.A
    el.sb.textContent = score.B
    const left = Math.max(0, Math.ceil(match.timeLeft))
    el.clock.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
    // 下方状态栏（复用关卡模式的 HUD 元素）
    if (onHud && me) {
      const w = TDM_WEAPONS[me.weaponIndex]
      onHud({
        hp: me.hp,
        maxHp: me.maxHp,
        ammo: me.ammo,
        mag: w.mag,
        weaponName: w.name,
        reloading: me.reloading,
        timeLeft: match.timeLeft,
        score,
      })
    }
    if (match.over && el.over.classList.contains('hidden')) {
      overAt = performance.now()
      el.title.textContent = match.winner ? `${match.winner} 队胜` : '平局'
      const win = !!(match.winner && match.winner === match.config.playerTeam)
      lastReward = win ? WIN_COINS : LOSE_COINS
      if (onResult) onResult({ win, draw: !match.winner, reward: lastReward, winner: match.winner, score: { ...score } })
      el.over.classList.remove('hidden')
    }
    if (match.over) {
      const wait = overWaitLeft()
      const rewardText = lastReward > 0 ? ` · 金币 +${lastReward}` : ''
      const sub =
        wait > 0
          ? `比分 ${score.A} : ${score.B}${rewardText} · ${wait.toFixed(1)} 秒后可再来一局 · Esc 返回主菜单`
          : `比分 ${score.A} : ${score.B}${rewardText} · 按任意键 / 点击屏幕再来一局 · Esc 返回主菜单`
      if (el.sub.textContent !== sub) el.sub.textContent = sub
    }
  }

  return {
    // 由 game.js 的主循环每帧调用
    frame(dt) {
      if (destroyed) return
      if (paused) {
        // 暂停时冻结战斗，只刷新画面与 HUD
        drawFrame()
        return
      }
      acc = Math.min(acc + dt, 0.25)
      while (acc >= STEP) {
        acc -= STEP
        simulate(STEP)
      }
      drawFrame()
    },
    // 手机端按钮
    reloadPlayer() {
      match.reload()
    },
    nextWeapon() {
      tryCycleWeapon(1)
    },
    // 手机端「暂停」按钮：和 Esc 一样开关暂停菜单
    togglePause() {
      setPaused(!paused)
    },
    // 手机方案一松手：补一发（和关卡模式「松手射击」一致）
    onTouchRelease() {
      pendingShot = true
    },
    restart,
    destroy,
  }
}
