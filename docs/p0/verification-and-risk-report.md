# P0 关键技术验证报告、性能基准与风险记录

验证日期：2026-12-28  
验证终端：HP ZHAN 66 Pro 14 inch G5 · Windows 11 · 32 GB RAM  
GPU（浏览器 WebGL 2 实测）：`ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A8) Direct3D11 vs_5_0 ps_5_0, D3D11)`（注：笔记本另配 NVIDIA GeForce MX570，浏览器默认走核显，后续 P7 需分别采集核显与独显基线）

## 1. P0 验收项逐项核查结果

状态说明：**已通过**（有实测证据）、**部分通过**（部分依赖环境未就绪）、**待验证**（缺少真实源/外部环境，不得计为通过）。

| P0 验收项 | 状态 | 实测依据 |
| --- | --- | --- |
| 三个通用设备可加载、编辑、保存、重开、分层定位，只有指定设备响应告警 | **已通过** | `DEV-A` (F1, XZ=0,0)、`DEV-B` (F2, XZ=0,0)、`DEV-C` (F1, XZ=5,2.5) 均成功加载；选中 `DEV-B` 自动切至 F2 并联动 2D/3D；点击 `告警 DEV-B` 仅 `DEV-B` 变红并显示 GLSL 波纹，A/C 不受影响；`PUT /api/projects/proj-p0-demo` 保存 `rev=2` 后重开保留。 |
| 一项脚本写入在重开后保留，一项临时着色效果退出预览后消失 | **已通过** | 执行编辑器脚本批量新增 `DEV-D`（F1）与 `DEV-E`（F2），Vitest 验证单次撤销回滚 2 项；保存 `rev=2` 后重开 5 台设备均保留。进入预览触发告警后退出预览，日志触发 `onDestroy`，临时红色材质与 GLSL 波纹全部清除并恢复设计外观。 |
| 自定义 GLSL 参数控制与编译错误定位 | **已通过** | `告警扩散波纹 (GLSL)` 支持 `uColor/uSpeed/uRadius/uOpacity` 面板及脚本调参；点击“测试编译报错”准确捕获 `[Fragment Shader] ERROR: 0:3: 'undefinedSymbol' : undeclared identifier`；恢复默认后热编译通过。 |
| 两套数据库对同一工程读写结果一致，断开原服务器仍能用本机环境加载测试资源 | **部分通过** | **H2 文件模式已通过**：Spring Boot 4.1.4 + Flyway + H2 2.4.240 集成测试与单机服务托管 `apps/studio/dist/` 均通过（含 409 乐观锁冲突检测、`.ccproject` ZIP 导出 10 个条目完整）；无外网 CDN 请求，100% 请求限定 `http://127.0.0.1:8080/`。**PostgreSQL 18 实测待验证**：本机未安装 PostgreSQL / Docker，`db/migration/postgresql/V1__init.sql` 已就绪但尚未连库实测。 |
| 四种视频输入分别记录已验证、失败或缺少样本及其影响 | **待验证（能力探测完成）** | 详见第 3 节。本机缺少 `ffmpeg` 与直播测试流，四种协议浏览器能力均检测可用，但**不得计为真实出画播放通过**。 |

## 2. 性能基准采集记录（首次 P0 基线）

工作负载：P0 单机 Java 服务（`h2-standalone`）托管生产构建 `apps/studio/dist/`，场景含 2 个逻辑楼层、5 台设备（`DEV-A` ~ `DEV-E`，加载本地 `device-generic.glb`）、1 个自定义 GLSL 波纹效果。

| 指标 | 实测值 | 备注 |
| --- | --- | --- |
| 浏览器 WebGL 2 | 支持 | 核显 Iris Xe (D3D11) |
| 首次出帧耗时 | `96.7 ms` | 含初始场景构建 |
| 本地 GLB 加载耗时 | `536.2 ms` | `./assets/models/device-generic.glb`（1628 字节，首次单机启动） |
| 稳态 FPS | `60.1` | — |
| 帧耗时（Avg / P95） | `16.65 / 17.1 ms` | 稳定 60Hz 刷新 |
| Draw Calls | `33` | 5 台设备 + 双层楼板/网格/标签 |
| Triangles | `466` | 通用低模 |
| Geometries / Textures | `27 / 9` | — |
| Shader Programs | `9` | — |
| 后端启动耗时 | `1.987 s` | Java 25.0.2 + Spring Boot 4.1.4 + Flyway + H2 |
| 前端单元测试（Vitest） | `11 / 11` 通过（376 ms） | 覆盖 `project-model`、`editor-core`、`runtime` |
| 后端集成测试（Maven） | `1 / 1` 通过（5.8 s） | 覆盖 H2 Flyway、修订保存、409 冲突、ZIP 导出 |

## 3. 四种视频协议验证矩阵

| 协议 | 适配方案 | 浏览器能力探测 | 真实出画验证 | 状态 | 缺失条件与影响 |
| --- | --- | --- | --- | --- | --- |
| MP4 | HTML5 Video | 可用 | 空地址返回 `no-sample` | **待验证** | 本机无 `ffmpeg` 或本地样片；P5 补齐 `.mp4` 样片测试进度拖动与关闭释放 |
| HLS | `hls.js` 1.7.5 (MSE) | 可用 | 未接入测试源 | **待验证** | 需提供 `.m3u8` 直播/点播测试流 |
| HTTP-FLV | `mpegts.js` 1.8.2 (MSE) | 可用 | 未接入测试源 | **待验证** | 需提供 `.flv` 直播流并实测编码兼容性与断流恢复 |
| WebRTC (WHEP) | `RTCPeerConnection` + HTTP POST SDP | 可用 | 未接入测试源 | **待验证** | 需部署 MediaMTX/WHEP 或目标平台信令端点验证协商与连接释放 |
| 外部 SDK 接管 | `onExternalTakeover` | 已实现 | 勾选模拟接管返回 `external-takeover` | **已通过（模拟）** | 跳过内置拉流，避免重复弹窗与双路拉流 |

## 4. P0 实测发现与风险处置记录

1. **Flyway 与 H2 版本提示**：Spring Boot 4.1.4 引入 `H2 2.4.240`，Flyway 启动日志提示 `Using H2 2.4.240 which is newer than the version Flyway has been verified with (2.3.232)`。当前 DDL 迁移与读写均正常；P1 需评估锁定 Flyway 或 H2 验证版本并持续关注升级兼容性。
2. **TypeScript 7.x 兼容规避**：npm 源最新 `typescript` 为 `7.1.2`，P0 显式锁定 `^5.9.3` 以保证 `vue-tsc 3.4.5` 与 Vite 8 稳定协同。
3. **2D/3D 异步模型加载竞态（已修复）**：首次实测发现 `Viewport2D` 同步触发 `syncEngines()` 时 `engine3D.preloadGenericGlb` 尚未完成，导致先建的 A/B/C 使用回退几何体而脚本后建的 D/E 使用 GLB。已在 `mountEngine3D` 中改为先完成 `preloadGenericGlb` 再注册 `engine3D` 并同步，统一所有设备渲染源。
4. **2D 画布自适应居中（已修复）**：窄分栏下 Konva 平面图左边缘略微裁切；已在 `Canvas2DEngine` 新增 `fitFloorToViewport()` 并在 `syncProject` / `setActiveFloor` / `resize` 时自动缩放居中。
5. **脚本沙箱边界（待 P4 加固）**：P0 使用受控本地 `new Function` 验证编辑/运行时脚本生命周期与 Three.js 对象边界；导入陌生工程前的 `iframe sandbox` + `postMessage` 隔离将在 P4 正式落地。
6. **PostgreSQL 18 双库验证待补齐**：当前仅完成 H2 实测与 PG SQL 迁移脚本编写，后续部署 Docker 或 PostgreSQL 18 实例后需执行 `spring.profiles.active=pg` 回归测试。
7. **`.ccproject` 离线 ZIP 导出已实测**：`GET /api/projects/proj-p0-demo/export` 成功输出 10 个条目（`manifest.json`、`project.json`、`scenes/default.json`、`displays/default.json`、`effects/default.json`、`events/linkages.json`、`scripts/{editor,runtime}/*.js`、`shaders/*.glsl`）。
## 5. P0 代码审核问题修复与回归记录（2026-12-28 修订）

针对 P0 代码审核报告提出的全部阻断/高/中优先级问题已完成修复并通过自动化与浏览器回归验证：

| # | 问题 | 修复措施 | 验证证据 |
| --- | --- | --- | --- |
| 1 | 并发保存覆盖已提交快照（阻断） | `FileStorageService` 改为每次保存写入不可变唯一文件名 `rev-{rev}-{uuid}.json`（原子移动）；`ProjectService` 在 `afterCompletion` 及冲突分支清理失败请求产生的孤儿文件 | `ProjectPersistenceDualDbTest`（H2）与 `ProjectPersistencePostgresTest`（**PostgreSQL 16.16**，SSH 隧道 `127.0.0.1:15432/qme` 隔离 schema `cc_editor_p0_test`，结束后已删除）双线程并发保存均严格 1 胜 1 负（409），重开读取胜方内容，目录仅保留 2 个文件 |
| 2 | 不同工程 ID 折叠为同一目录（阻断） | 严格白名单校验 `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`，非法/Unicode ID 直接返回 `400 Bad Request` | H2 测试验证 `车站甲`、`车站乙`、`../escape`、`a/b`、`with space` 全部被拒 |
| 3 | 浏览器刷新后覆盖已有工程（阻断） | 引入 `projectOrigin` 状态区分；启动时自动加载服务器已有工程；非 `server-loaded` 会话禁止静默 `PUT` 覆盖同名工程；`重置样例` 生成新唯一 ID | 浏览器硬刷新自动加载 `proj-p0-demo (rev=2, 设备=5)`，新增 `另存副本` 按钮 |
| 4 | 预览模式仍可修改设计数据（高） | `CommandStack` 增加核心级 `previewLocked` 锁；`Canvas2DEngine.setEditable(false)` 禁用拖动；预览态保留备份并在退出时还原，GLSL 源码编辑仅做临时编译预览 | Vitest 验证预览锁拒绝 `execute/undo/redo/markDirty`；浏览器验证 `脚本` 面板按钮与输入框均已禁用 |
| 5 | 编辑器脚本异常无法保证完整回滚（高） | `runEditorScript` 传入深拷贝递归 `Object.freeze` 的只读快照 `ctx.project`，所有持久化修改只能通过命令 API 原子提交 | Vitest 验证脚本篡改 `ctx.project.name` 并抛错后原工程与 `dirty` 均完好无损 |
| 6 | 修改设备名称重置模型高度（高） | `UpdateObjectMetaCommand` 仅在切换楼层时平移相对高度 `y - oldFloor.elevation`，并保存完整原始 `Transform3D` 供撤销还原 | Vitest + 浏览器实测：将 `DEV-A` 高度设为 `3.2` 后仅改名，Y 保持 `3.2`；跨层后撤销恢复 `3.2` |
| 7 | 未执行脚本源码无法保存（高） | 新增 `UpdateScriptSourceCommand`，输入即同步至 `projectDoc.scripts` 并标脏，与脚本执行解耦 | Vitest + 浏览器实测：追加注释未执行即显示 `未保存变更: 是`，撤销回干净状态 |
| 8 | 未保存状态判断错误（高） | `CommandStack` 改用唯一单调递增 `token`（含 `baselineToken`）替代栈索引；`saveToServer` 记录发起时刻 `savingToken` 并在成功后仅标记该 token | Vitest 验证“保存→撤销→新分支”与“保存中继续修改”及“reload→修改→撤销”均准确判定 `dirty` |
| 9 | JSON 校验不完整与导入污染（高） | `validateProjectDetailed` 严格校验 `settings`、楼层、对象、数组字段并拒绝未知高版本（如 `0.2.0`）；导入先完成验证和渲染预同步，异常时回滚保留原工程 | Vitest 验证缺少 `settings` 和 `0.2.0` 均被拒绝，`0.0.9` 返回警告 |
| 10 | `.gitignore` 忽略 Java `storage` 源码（高） | 将 `storage/` 等规则锚定为 `/storage/`、`/server/storage/` 等 | `git check-ignore` 确认 `FileStorageService.java` 不再被忽略，运行期 `/server/storage/` 仍被忽略 |
| 11 | 告警解除后旧版本告警复活（中） | `RuntimeStateStore` 维护 `lastVersions` 墓碑表，`clearAlarm(id, version)` 后仍拒绝迟到旧版本告警 | Vitest 回归测试通过 |
| 12 | 视频停止后异步 WHEP 覆盖状态（中） | `UnifiedVideoPlayer` 增加 `activeSessionId` 与 `AbortController`，`stop()` 后所有过期异步回调均被忽略 | Vitest 回归测试通过 |
| 13 | Draco 解码器未注册 & 统计口径 & Vite 大包（中/低） | `Scene3DEngine` 注册 `DRACOLoader('./decoders/draco/gltf/')` 并新增 `sceneReadyMs`（与 `firstFrameMs` 分离）；Vite 增加 `manualChunks` 拆分 | `apps/studio` 实测 `首次空帧 / 场景就绪` 为 `42.6 / 89.1 ms`、`本地 GLB / Draco loaded (40.2 ms)`；主入口 chunk 由 `1,879 kB` 降至 `104.24 kB` |

> 说明：审核补充验证已实测 MP4（265.8 ms）、HLS（382.5 ms）、HTTP-FLV（151.1 ms）、WebRTC 本地双端（1529.3 ms）均出画（352×200），但真实流媒体平台/长期直播/多路并发仍留待 P5 验收。`.ccproject` 完整携带模型资源包仍按计划留待 P6 实现。
