/** viewfinder-system 的重扫回归桩：只记录调用，检测由脚本直接驱动 detection 信号。 */
export const viewfinderLog: string[] = [];

export const viewfinder = {
  setOpacity(v: number): void {
    viewfinderLog.push(`opacity:${v}`);
  },
};

export const pauseViewfinder = (): void => {
  viewfinderLog.push('pause');
};

export const resumeViewfinder = (): void => {
  viewfinderLog.push('resume');
};
