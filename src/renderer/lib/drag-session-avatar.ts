import {
  avatarPhysicsSettled,
  grabAvatarPhysics,
  releaseAvatarPhysics,
  restingAvatarPhysics,
  stepAvatarPhysics,
} from "./avatar-physics";

/** As in avatar-physics.ts, so a leap can be aimed. */
const GRAVITY = 1800;
const LEAP_CLEARANCE = 56;

/** Sent to the character as `avatar-leap`: one throw that ends on another perch. */
export interface AvatarLeap {
  readonly dx: number;
  readonly dy: number;
  /** He passed the top of the jump: move his perch by dx, dy now. */
  onPerch(): void;
  /** First contact with the new perch. Also called when he does not get there. */
  onLand(): void;
}
/** Sent as `avatar-shift`: his perch moved sideways under him, and the spring closes the gap. */
export interface AvatarShift {
  readonly dx: number;
}
/** Sent when he has to stand still now, wherever he was going. */
export const avatarRestEvent = "avatar-rest";

/** Disposable, avatar-local pointer/animation state; no workflow state or persistence. */
export function dragSessionAvatar(
  host: HTMLElement,
  feedback: { onGrab: () => void; onImpact: (speed: number) => void; onReset: () => void },
) {
  const trigger = host.closest("button");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let state = restingAvatarPhysics();
  let pointer: { id: number; x: number; y: number; startX: number; startY: number } | undefined;
  let held: { x: number; y: number } | undefined;
  let pressedAt = { x: 0, y: 0 };
  let leap: (AvatarLeap & { perched: boolean; landed: boolean }) | undefined;
  let origin: DOMRect | undefined;
  let bounds: DOMRect | undefined;
  let frame = 0;
  let lastTime = 0;
  let holdTimer = 0;
  let suppressClick = false;

  const render = () => {
    host.style.translate = `${state.x}px ${state.y}px`;
    host.style.rotate = `${state.angle}deg`;
    host.style.scale = `${1 + state.squash} ${1 - state.squash}`;
  };
  const tick = (now: number) => {
    frame = 0;
    const impact = stepAvatarPhysics(state, (now - lastTime) / 1000, held);
    lastTime = now;
    if (state.vy >= 0) perch();
    render();
    if (impact > 65) feedback.onImpact(impact);
    if (impact > 65 && leap?.perched) land();
    if (held || !avatarPhysicsSettled(state)) frame = requestAnimationFrame(tick);
    else {
      state = restingAvatarPhysics();
      host.style.removeProperty("translate");
      host.style.removeProperty("rotate");
      host.style.removeProperty("scale");
      delete host.dataset.physics;
      settle();
    }
  };
  const start = () => {
    if (frame) return;
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  };
  const startLeap = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail: AvatarLeap = event.detail;
    land();
    release();
    feedback.onGrab();
    // Over the higher of the two floors, then down to the new one, bounces included.
    const { x, y } = state;
    const top = Math.min(y, detail.dy) - LEAP_CLEARANCE;
    const vy = -Math.sqrt(2 * GRAVITY * (y - top));
    let impact = Math.sqrt(2 * GRAVITY * (detail.dy - top));
    let seconds = (impact - vy) / GRAVITY;
    for (let friction = 0.72; impact > 65; friction *= 0.72) {
      impact *= 0.38;
      seconds += (friction * 2 * impact) / GRAVITY;
    }
    state = { ...restingAvatarPhysics(), x, y, vx: (detail.dx - x) / seconds, vy, squash: -0.12 };
    leap = { ...detail, perched: false, landed: false };
    host.dataset.rising = "true";
    host.dataset.physics = "falling";
    start();
  };
  const perch = () => {
    if (!leap || leap.perched) return;
    leap.perched = true;
    delete host.dataset.rising;
    state.x -= leap.dx;
    state.y -= leap.dy;
    leap.onPerch();
  };
  const land = () => {
    if (!leap || leap.landed) return;
    leap.landed = true;
    leap.onLand();
  };
  const settle = () => {
    perch();
    land();
    leap = undefined;
  };
  const shift = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail: AvatarShift = event.detail;
    state.x -= detail.dx;
    host.dataset.physics ??= "falling";
    render();
    start();
  };
  const updateTarget = () => {
    if (!pointer || !origin || !bounds) return;
    // The original perch is the floor. Keep the character inside its surface.
    held = {
      x: Math.max(
        bounds.left - origin.left + 4,
        Math.min(bounds.right - origin.right - 4, pointer.x - pointer.startX),
      ),
      y: Math.max(bounds.top - origin.top + 4, Math.min(-8, pointer.y - pointer.startY - 8)),
    };
  };
  const grab = () => {
    if (!pointer || held || !trigger) return;
    feedback.onGrab();
    grabAvatarPhysics(state);
    trigger.setPointerCapture(pointer.id);
    host.dataset.physics = "held";
    trigger.dataset.avatarHeld = "true";
    updateTarget();
    start();
  };
  const down = (event: PointerEvent) => {
    if (
      !trigger ||
      trigger.disabled ||
      !event.isPrimary ||
      event.button !== 0 ||
      pointer ||
      reduced.matches ||
      document.hidden
    )
      return;
    suppressClick = false;
    const box = host.getBoundingClientRect();
    origin = new DOMRect(box.x - state.x, box.y - state.y, box.width, box.height);
    bounds =
      host.closest("[data-avatar-bounds]")?.getBoundingClientRect() ??
      new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    pressedAt = { x: event.clientX, y: event.clientY };
    pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX - state.x,
      startY: event.clientY - state.y,
    };
    holdTimer = window.setTimeout(grab, 180);
  };
  const move = (event: PointerEvent) => {
    if (!pointer || pointer.id !== event.pointerId) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    // Only a drag takes the click away, not a slow press.
    if (Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) > 4)
      suppressClick = true;
    if (Math.hypot(pointer.x - pointer.startX - state.x, pointer.y - pointer.startY - state.y) > 4)
      grab();
    if (held) {
      event.preventDefault();
      updateTarget();
    }
  };
  const release = () => {
    window.clearTimeout(holdTimer);
    const id = pointer?.id;
    pointer = undefined;
    if (held) {
      held = undefined;
      releaseAvatarPhysics(state);
      host.dataset.physics = "falling";
      start();
    }
    if (trigger) {
      delete trigger.dataset.avatarHeld;
      if (id !== undefined && trigger.hasPointerCapture(id)) trigger.releasePointerCapture(id);
    }
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId === pointer?.id) release();
  };
  const click = (event: MouseEvent) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const reset = () => {
    release();
    cancelAnimationFrame(frame);
    frame = 0;
    state = restingAvatarPhysics();
    host.style.removeProperty("translate");
    host.style.removeProperty("rotate");
    host.style.removeProperty("scale");
    delete host.dataset.physics;
    settle();
    feedback.onReset();
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape") reset();
  };
  trigger?.addEventListener("pointerdown", down);
  trigger?.addEventListener("click", click, true);
  trigger?.addEventListener("lostpointercapture", release);
  host.addEventListener("avatar-leap", startLeap);
  host.addEventListener("avatar-shift", shift);
  host.addEventListener(avatarRestEvent, reset);
  window.addEventListener("pointermove", move, { passive: false });
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  window.addEventListener("keydown", key);
  window.addEventListener("blur", reset);
  window.addEventListener("resize", reset);
  document.addEventListener("visibilitychange", reset);
  reduced.addEventListener("change", reset);
  return {
    active: () => Boolean(host.dataset.physics),
    dispose: () => {
      reset();
      trigger?.removeEventListener("pointerdown", down);
      trigger?.removeEventListener("click", click, true);
      trigger?.removeEventListener("lostpointercapture", release);
      host.removeEventListener("avatar-leap", startLeap);
      host.removeEventListener("avatar-shift", shift);
      host.removeEventListener(avatarRestEvent, reset);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", reset);
      window.removeEventListener("resize", reset);
      document.removeEventListener("visibilitychange", reset);
      reduced.removeEventListener("change", reset);
    },
  };
}
