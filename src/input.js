// Keyboard, touch and gamepad input merged into one state.
export class Input {
  constructor() {
    this.keys = new Set();
    this.touch = { left: false, right: false, gas: false, brake: false, drift: false, nitro: false };
    this.autoGas = false;
    this.onPause = null;
    addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) this.onPause?.();
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); Object.keys(this.touch).forEach((k) => (this.touch[k] = false)); });
  }
  bindTouch(root) {
    root.querySelectorAll('[data-touch]').forEach((el) => {
      const k = el.dataset.touch;
      const on = (e) => { e.preventDefault(); this.touch[k] = true; el.classList.add('down'); };
      const off = (e) => { e.preventDefault(); this.touch[k] = false; el.classList.remove('down'); };
      el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off); el.addEventListener('pointerleave', off);
    });
  }
  read() {
    const k = this.keys, t = this.touch;
    let steer = 0;
    if (k.has('ArrowLeft') || k.has('KeyA') || t.left) steer -= 1;
    if (k.has('ArrowRight') || k.has('KeyD') || t.right) steer += 1;
    let throttle = k.has('ArrowUp') || k.has('KeyW') || t.gas || this.autoGas;
    let brake = k.has('ArrowDown') || k.has('KeyS') || t.brake;
    let drift = k.has('Space') || k.has('ShiftLeft') || k.has('ShiftRight') || t.drift;
    let nitro = k.has('KeyN') || k.has('KeyE') || k.has('ControlLeft') || k.has('ControlRight') || t.nitro;
    const gp = navigator.getGamepads?.()[0];
    if (gp) {
      const ax = gp.axes[0] || 0;
      if (Math.abs(ax) > 0.15) steer = ax;
      if (gp.buttons[7]?.value > 0.2 || gp.buttons[0]?.pressed) throttle = true;
      if (gp.buttons[6]?.value > 0.2 || gp.buttons[1]?.pressed) brake = true;
      if (gp.buttons[5]?.pressed || gp.buttons[2]?.pressed) drift = true;
      if (gp.buttons[4]?.pressed || gp.buttons[3]?.pressed) nitro = true;
    }
    if (brake && this.autoGas && !k.size) throttle = false;
    return { steer: Math.max(-1, Math.min(1, steer)), throttle, brake, drift, nitro };
  }
}
