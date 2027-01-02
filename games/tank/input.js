/* 统一输入规则层
 *
 * 这里只放「规则」，不放监听器：谁产生事件无所谓（关卡模式 / 团竞 / 以后的模式），
 * 只要最后都调用这里的函数，操作行为就不会各自漂移。
 *
 * ── 监听绑定的统一约定（新增模式必须照抄）──
 *   · 鼠标 mousemove / mousedown / mouseup：绑在 window 上
 *     这样鼠标移出画布（甚至移出画面边缘）仍然按坐标外推继续瞄准、继续开火
 *   · 滚轮：绑在 canvas 上，preventDefault 后交给模式的「切下一把/上一把」
 *   · Esc：绑在 window 的 keydown 上，交给各模式自己的暂停逻辑（不直接退出）
 *
 * ── 输入 → 意图 ──
 *   readMove   键盘 WASD 八方向 / 触屏摇杆 → { move, throttle, fromStick, dirX, dirY, heading }
 *   readAim    触屏瞄准杆 / 鼠标 → 炮塔角度
 *   readFire   开火键/自动开火/蓄力 → { hold, autoRelease, single }
 *   rayHits    自动开火用的射线命中判定（各模式传入自己的遮挡检测）
 */

export const STICK_DEAD_ZONE = 0.12
export const STICK_PUSH_DEAD_ZONE = 0.08
// 推到 85% 就算满速：手机上手不可能每次都推到边缘，
// 原来要推满才满速，导致玩家实际速度总比对面慢一截
export const STICK_FULL_PUSH = 0.85

// 摇杆推杆曲线：0.08 死区，85% 满速，中间 smoothstep
export function stickCurve(mag) {
  const dz = STICK_PUSH_DEAD_ZONE
  if (mag <= dz) return 0
  const t = Math.min(1, (mag - dz) / (STICK_FULL_PUSH - dz))
  return t * t * (3 - 2 * t)
}

/**
 * 移动：摇杆优先，其次键盘/按键（WASD 组合出八方向）
 * dirX / dirY 是单位方向向量，车体朝向就朝这个方向
 * @param {Set} keys 当前按住的按键 code
 * @param {Set} mouseHeld 当前按住的鼠标键（bindings 可能绑到鼠标上）
 * @param {{forward:string, backward:string, left:string, right:string}} bindings
 * @param {{active:boolean, x:number, y:number, aim:number}} touchMove
 */
export function readMove({ keys, mouseHeld, bindings, touchMove }) {
  const stickMag = touchMove ? Math.hypot(touchMove.x, touchMove.y) : 0
  const fromStick = !!(touchMove && touchMove.active && stickMag > STICK_DEAD_ZONE)
  if (fromStick) {
    return {
      move: 1,
      throttle: stickCurve(stickMag),
      fromStick: true,
      stickMag,
      stickAngle: touchMove.aim,
      dirX: Math.cos(touchMove.aim),
      dirY: Math.sin(touchMove.aim),
      heading: touchMove.aim,
    }
  }
  const held = (code) => !!(code && (keys.has(code) || (mouseHeld && mouseHeld.has(code))))
  const ax = (held(bindings.right) ? 1 : 0) - (held(bindings.left) ? 1 : 0)
  const ay = (held(bindings.backward) ? 1 : 0) - (held(bindings.forward) ? 1 : 0)
  const len = Math.hypot(ax, ay)
  const active = len > 0
  // 斜向也走单位向量，八个方向速度一致
  const dirX = active ? ax / len : 0
  const dirY = active ? ay / len : 0
  return {
    move: active ? 1 : 0,
    throttle: 1,
    fromStick: false,
    stickMag,
    stickAngle: touchMove ? touchMove.aim : 0,
    dirX,
    dirY,
    heading: active ? Math.atan2(dirY, dirX) : 0,
  }
}

// 炮塔朝向：拖过瞄准杆就用杆的方向，否则回落到调用方给的兜底角（桌面=鼠标，触屏=车体）
export function readAim(touchAim, fallbackAngle) {
  return touchAim && touchAim.used ? touchAim.angle : fallbackAngle
}

// 是否触屏设备：触屏上炮塔跟右摇杆（没拖过就跟车体），桌面端炮塔跟鼠标
export function isTouchDevice() {
  try {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(pointer: coarse)').matches
    }
  } catch {
    /* 忽略 */
  }
  return false
}

/**
 * 开火：把「按住开火键 / 自动开火压枪 / 松手补一发 / 蓄满自动释放」拆成三个信号
 * @param {boolean} firingHold 按住开火键（鼠标左键 / 方案二右半屏 / 键盘开火键）
 * @param {boolean} aimActive 右摇杆是否按住
 * @param {boolean} aimUsed 右摇杆是否拖动出方向
 * @param {number} scheme 触屏方案（1 松手射击 / 2 按住连发）
 * @param {boolean} isCharge 当前武器是否蓄力武器
 * @param {boolean} autoFire 自动开火开关
 * @param {boolean} autoTargetOk 准星是否压住目标（rayHits 的结果）
 * @param {number} chargeT 当前蓄力时长
 * @param {number} chargeTime 满蓄力所需时长
 * @param {boolean} single 本帧是否需要补一发（方案一松手）
 * @returns {{hold:boolean, autoRelease:boolean, single:boolean}}
 */
export function readFire(o = {}) {
  const {
    firingHold = false,
    aimActive = false,
    aimUsed = false,
    scheme = 1,
    isCharge = false,
    autoFire = false,
    autoTargetOk = false,
    chargeT = 0,
    chargeTime = 0.7,
    single = false,
  } = o
  let hold = !!firingHold
  // 方案一：按住只瞄准；开了自动开火且准星压住敌人就连发。
  // 蓄力武器：按住右摇杆即持续蓄力（不瞄准敌人也一直保持蓄力，可对空蓄力、松手发射）；
  // 开启自动开火时，只有准星压住敌人且蓄满才自动发射
  if (scheme === 1 && aimActive) {
    if (isCharge) hold = true
    else hold = !!(autoFire && aimUsed && autoTargetOk)
  }
  if (single) hold = true
  const autoRelease = !!(isCharge && hold && autoFire && autoTargetOk && chargeT >= chargeTime - 1e-4)
  return { hold, autoRelease, single: !!single }
}

/**
 * 射线命中判定（自动开火用）
 * @param {number} x 起点
 * @param {number} y 起点
 * @param {number} angle 射线方向
 * @param {number} range 射程
 * @param {Array<{x:number,y:number,radius:number}>} targets 候选目标
 * @param {(dist:number)=>boolean} blockedAt 从起点到该距离是否被挡
 * @param {number} pad 横向容差（像素）
 */
export function rayHits({ x, y, angle, range, targets, blockedAt, pad = 3 }) {
  const ax = Math.cos(angle)
  const ay = Math.sin(angle)
  for (const t of targets) {
    const dx = t.x - x
    const dy = t.y - y
    const proj = dx * ax + dy * ay
    if (proj < 0 || proj > range + t.radius) continue
    if (Math.abs(dx * ay - dy * ax) > t.radius + pad) continue
    // 只检查到目标靠近自己的一侧，墙后的目标不算压住
    const surface = proj - t.radius
    if (blockedAt && surface > 0 && blockedAt(surface)) continue
    return true
  }
  return false
}

// 换武器下标：dir = +1 下一把 / -1 上一把
export function cycleIndex(index, dir, length) {
  if (!length) return 0
  return (index + (dir >= 0 ? 1 : -1) + length) % length
}
