/** sounds 桩：记录音效名，避免真实 AudioUtils 依赖。 */
export const sfxLog: string[] = [];
export const Sfx = {
  play(name: string, _vol?: number): void {
    sfxLog.push(name);
  },
};
