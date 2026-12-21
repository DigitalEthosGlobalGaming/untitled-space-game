import { describe, expect, it } from 'vitest';
import { InputManager, UiActionSource } from './actions';

describe('UiActionSource', () => {
  it('a toolbar tap reads exactly like a one-frame hotkey press', () => {
    const input = new InputManager();
    const ui = new UiActionSource();
    input.add(ui);
    ui.tap('overlayPower');
    let s = input.poll(0.016);
    expect(s.pressed('overlayPower')).toBe(true);
    input.endFrame();
    s = input.poll(0.016);
    expect(s.pressed('overlayPower')).toBe(false);
    expect(s.released('overlayPower')).toBe(true);
    expect(s.isDown('overlayPower')).toBe(false);
    input.endFrame();
  });
});
