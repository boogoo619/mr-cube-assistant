/**
 * ECS 标签组件 — 仅用于系统间按查询定位单例实体。
 * 本模块必须保持无系统/渲染器依赖（编辑器与运行时双 Realm 求值）。
 */

import { createComponent } from '@iwsdk/core';

export const VirtualCubeTag = createComponent('VirtualCubeTag', {});
export const ViewfinderTag = createComponent('ViewfinderTag', {});
