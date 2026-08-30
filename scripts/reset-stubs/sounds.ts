/** Sfx 记录桩 */
export const sfxLog: string[] = [];

export const Sfx = {
  play(name: string, _vol?: number): void {
    sfxLog.push(name);
  },
};
