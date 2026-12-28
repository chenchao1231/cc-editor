# P0 关键技术验证报告、性能基准与风险记录

最近更新：2026-12-28（第二轮审核修复版）  
验证终端：HP ZHAN 66 Pro 14 inch G5 · Windows 11 · 32 GB RAM  
GPU（浏览器 WebGL 2 实测）：`ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A8) Direct3D11 vs_5_0 ps_5_0, D3D11)`（笔记本另配 NVIDIA GeForce MX570，浏览器默认走核显，后续 P7 需分别采集核显与独显基线）

## 1. P0 验收项逐项核查结果

| P0 验收项 | 状态 | 实测依据 |
| --- | --- | --- |
| 三个通用设备可加载、编辑、保存、重开、分层定位，只有指定设备响应告警 | **已通过** | `DEV-A` (F1, XZ=0,0)、`DEV-B` (F2, XZ=0,0)、`DEV-C` (F1, XZ=5,2.5) 统一加载本地 GLB；双向联动切换楼层；仅 `DEV-B` 响应告警；改名保留相对高度 `Y`；并发保存 1 胜 1 负（409）且文件与数据库一致。 |
| 一项脚本写入在重开后保留，一项临时着色效果退出预览后消失 | **已通过** | 编辑器脚本通过只读快照 + 三层校验批量新增 `DEV-D`/`DEV-E`（缺 `x` 坐标或非法 `floorId` 整批拒绝）；退出预览时调用 `rebuildFromProject` 完全重建 3D 对象并恢复设计外观，包括直接修改底层 Three.js 子节点 `visible` 等行为。 |
| 自定义 GLSL 参数控制与编译错误定位 | **已通过** | `uColor/uSpeed/uRadius/uOpacity` 支持面板及脚本调参；编译错误精确返回 `[Fragment Shader] ERROR: 0:3: 'undefinedSymbol' : undeclared identifier`；`fragDraft` 在撤销/导入/切换工程时同步更新。 |
| 两套数据库读写一致、并发安全与离线单机运行 | **已通过** | H2 2.4.240（`4/4` 通过）、SSH 隧道专用 `editor` 库 **PostgreSQL 16.16**（`2/2` 通过，每次运行使用独立随机 schema `cc_editor_p0_test_<id>` 并在结束时清理）、复审亦验证了 PostgreSQL 18.7 常规读写与并发保存；前端零外网 CDN 请求。 |
| 本地 Draco 压缩模型解码 | **已通过** | `GLTFLoader` 已注册 `DRACOLoader('./decoders/draco/gltf/')`，复审已使用真实 Draco 压缩 GLB 实测 `draco_decoder.wasm`（HTTP 200）成功解码加载。 |
| 四种视频输入最小播放路径 | **已通过（本地媒体）** | 复审已使用本地测试媒体与 Chrome 验证 MP4、HLS、HTTP-FLV、WebRTC（本地双端 + 模拟 WHEP）全部实际出画（352×200），并验证 WHEP 停止后忽略过期 HTTP 503；真实流媒体平台、长期直播和多路并发留待 P5 验收。 |

## 2. 性能与测试基准

| 指标 | 实测值 | 备注 |
| --- | --- | --- |
| 浏览器 WebGL 2 | 支持 | Intel Iris Xe (D3D11) |
| 首次空帧 / 场景就绪 | `42.6 / 89.1 ms` | 已区分空帧与 GLB 就绪口径 |
| 本地 GLB 加载耗时（含 Draco 注册） | `40.2 ms` | 复核加载 `./assets/models/device-generic.glb` |
| 稳态 FPS | `60.1` | 5 台设备 + 双层场景 |
| 帧耗时（Avg / P95） | `16.65 / 17.1 ms` | — |
| Draw Calls / Triangles | `33 / 466` | 通用低模 |
| 后端启动耗时 | `1.659 s` | Java 25.0.2 + Spring Boot 4.1.4 + Flyway + H2 |
| 前端主入口构建体积 | `112.28 kB` | Vite 8.4.6 拆分为 `vue-vendor`、`konva`、`three`、`video`、`index` |
| 前端类型检查 | `8 / 8` 包通过 | 含 `vue-tsc --noEmit` |
| 前端单元测试（Vitest） | `5` 文件，`31 / 31` 通过 | 含会话隔离、校验、命令栈容量淘汰、告警墓碑、异步视频取消 |
| 后端集成测试（Maven） | `6 / 6` 通过 | H2 `4/4` + 专用 `editor` 库 PG 16.16 `2/2`（独立随机 schema 自动清理） |

## 3. 视频协议验证矩阵

| 协议 | 适配方案 | 本地出画验证 | 实测首帧（复审环境） | 后续待验证（P5） |
| --- | --- | --- | --- | --- |
| MP4 | HTML5 Video | **通过**（352×200） | `357.2 ms` | 大文件进度拖动与断连 |
| HLS | `hls.js` 1.7.5 (MSE) | **通过**（352×200） | `238.4 ms` | 真实 `.m3u8` 直播流 |
| HTTP-FLV | `mpegts.js` 1.8.2 (MSE) | **通过**（352×200） | `123.6 ms` | 真实直播与编码兼容性 |
| WebRTC (WHEP) | `RTCPeerConnection` + HTTP POST SDP | **通过**（本地双端） | `325.7 ms` | 真实流媒体平台/信令/多路并发 |
| 外部 SDK 接管 | `onExternalTakeover` | **已通过（模拟）** | — | 与业务宿主系统联调 |

## 4. 两轮代码审核问题闭环汇总

### 第一轮审核修复（提交 `fb72bcb`）
- 不可变唯一快照路径 `rev-{rev}-{uuid}.json` + 原子移动 + 失败回滚清理，解决 H2/PG 并发保存覆盖问题。
- 严格项目 ID 白名单 `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`，杜绝 Unicode 折叠为同一目录。
- `.gitignore` 锚定 `/storage/`、`/server/storage/`，避免忽略 Java `storage` 源码包。
- `UpdateObjectMetaCommand` 仅在切层时平移相对高度，改名保留 `Y` 坐标。
- 脚本源码通过 `UpdateScriptSourceCommand` 与执行解耦，未执行即可保存。
- `UnifiedVideoPlayer` 增加 `activeSessionId` 与 `AbortController`，`stop()` 后忽略过期 async 错误。
- 注册本地 `DRACOLoader`、增加 `sceneReadyMs`、Vite 分包、增加 `previewLocked` 与 `ctx.project` 深拷贝递归冻结。

### 第二轮审核修复（本次）
1. **工程会话隔离与异步竞态（阻断）**：`apps/studio/src/stores/studio.ts` 引入 `activeSessionId` 与 `lastProjectId`（`localStorage` 记忆）；`saveToServer`、`saveAsNewProjectOnServer`、`probeBackend(true)` 与 `loadProjectById` 返回前校验会话与变更 token，切换工程或已开始编辑时忽略迟到响应；保存期间进入预览时同步更新 `previewBackupDoc` 修订号防止回退 409。
2. **三层一致工程校验（阻断）**：
   - 脚本层：`validateAddDeviceInput` 严格校验 `businessId`、`name`、`type`、`floorId`（禁止回退到 F1）、有限数值 `x`/`z`。
   - 命令层：`runEditorScript` 在独立副本上预执行整批命令并通过 `validateProjectDetailed`（含 `rotation`、`scale`、`2D width/height`、`effects.params`、`scripts`、`linkageRules`、`settings` 与版本上限）。
   - 后端层：新增 `ProjectSnapshotValidator.java`，在写盘和写库前规范化 `id`/`name`/`description`/`revision`/`updatedAt` 并执行同标准校验（拒绝 `0.2.0`、缺 `settings`、缺 `position.x` 等）。
3. **底层 Three.js 对象完整恢复（高）**：`Scene3DEngine.rebuildFromProject(doc)` 在 `exitPreviewMode()` 时销毁并按设计快照重建全部楼层与设备对象，还原直接修改子节点 `visible` 等底层操作。
4. **告警状态与显示同步 + 跨工程版本隔离（高）**：`clearAlarm` 严格检查 `runtimeState.clearAlarm()` 返回值，旧版本解除指令不再清除渲染效果；切换/导入/重置工程时执行 `clearAll(true)` 清空上一工程的版本墓碑。
5. **CommandStack 容量淘汰与设置命令化（高）**：`togglePositionSync` 改为 `UpdateSyncPositionCommand`；超出 `maxSize` 淘汰最早命令时推进 `baselineToken`；`markDirty()` 维护 `untrackedDirty` 直至提交保存。
6. **GLSL 编辑框同步（中）**：`PropertyPanel.vue` 监听 `[projectId, fragmentShader]`，撤销/重做/导入/重置后自动刷新编辑框。
7. **PostgreSQL 测试隔离（高）**：`ProjectPersistencePostgresTest` 每次运行生成唯一随机 schema（`cc_editor_p0_test_<12hex>`），支持并行测试与共享库安全运行。

## 5. 保留至后续阶段的已知项

- Flyway 启动时提示 `H2 2.4.240` 高于已验证版本 `2.3.232`（当前迁移与读写正常，P1 关注）。
- 脚本 `iframe sandbox` + `postMessage` 强隔离按计划在 P4 落地。
- 四类视频真实流媒体平台、长期直播与多路并发按计划在 P5 验收。
- `.ccproject` 完整携带 GLB/贴图/本地视频等二进制资源包按计划在 P6 实现。
