/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { defineAssets } from '@iwsdk/core';

// 魔方助手的全部 3D 内容（虚拟魔方、取景器、提示与控制面板）由应用系统
// 程序化创建（详见 src/systems/），音频通过 AudioSource 的 src 路径直接引用，
// 因此资产清单为空。此模块仍被编辑器独立求值，必须保持无副作用。
export default defineAssets({});
