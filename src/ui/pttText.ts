/** The name of a key code as printed on the keyboard: "KeyB" is "B", "ControlLeft" is "Left Ctrl". */
export function keyName(code: string): string {
  const plain = code.replace(/^(Key|Digit)(?=.$)/, '').replace('Control', 'Ctrl');
  const side = /^(\w+?)(Left|Right)$/.exec(plain);
  return side && side[1] !== 'Arrow' ? `${side[2]} ${side[1]}` : plain.replace(/([a-z])([A-Z0-9])/g, '$1 $2');
}

/** Hints say "hold Space": put in the push-to-talk key the player chose. */
export const pttText = (text: string, code: string): string =>
  text.replace(/\b([Hh])old Space\b/g, (_all, h: string) => `${h}old ${keyName(code)}`);
