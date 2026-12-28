# P0 接口与运行时边界规范

## 1. Vue 工作台 ↔ 渲染引擎边界

- **禁止** 将 `Scene3DEngine`（Three.js）或 `Canvas2DEngine`（Konva.js）放入 Vue `ref()` / `reactive()` 深度代理。
- `apps/studio/src/stores/studio.ts` 使用模块级普通变量持有引擎实例与 `projectDoc`，仅通过 `shallowRef` / 轻量 DTO 数组（`DeviceSummary[]`、`RenderStats3D`、`HistorySummary`）驱动界面刷新。
- 3D 变换拖动与 2D 图标拖动在过程中仅预览渲染层位置；在 `dragging-changed(false)` / `dragend` 时提交**唯一一条** `Command` 进入 `CommandStack`。

## 2. 命令栈与批量脚本边界

- `packages/editor-core` 实现 `Command` / `BatchCommand` / `CommandStack`。
- `BatchCommand.execute` 遇到异常时逆序回滚本批所有已执行命令。
- 编辑器脚本（`runEditorScript`）通过受控 `ctx.addDevice` / `ctx.updateDeviceName` 收集命令并原子化提交为单个 `BatchCommand`，确保一次撤销即可完整还原，保存重开后变更持久化保留。

## 3. 预览态隔离与运行时脚本边界

- 运行时脚本（`RuntimeScriptRunner`）仅在进入预览模式后启动，支持 `onInit` / `onLoaded` / `onClick` / `onAlarm` / `onFloorChanged` / `onUpdate` / `onDestroy`。
- 临时告警变色（`setTemporaryTint`）按设备克隆独立 `MeshStandardMaterial`，严禁修改共享/设计材质。
- 退出预览模式时执行：`scriptRunner.stop()` → `runtimeState.clearAll()` → `engine3D.clearAllTemporaryState()`（释放克隆材质与 GLSL `ShaderMaterial`）→ `engine2D.clearAllAlarms()` → 恢复编辑模式。
- **P0 安全说明**：当前内联验证采用受控本地上下文 `new Function` 跑通生命周期与直接 Three.js 对象访问边界；导入陌生工程前的 iframe `sandbox` + `postMessage` 隔离将在 P4 正式加固。

## 4. 自定义 GLSL 着色器参数契约

- `ShaderEffectSpec` 包含 `vertexShader`、`fragmentShader` 与参数描述数组 `params: ShaderParamDescriptor[]`。
- 每次编译均通过 `validateGlslProgram` 在当前 WebGL 2 上下文执行 `compileShader` / `linkProgram` 校验，直接返回 `[Vertex Shader]` / `[Fragment Shader]` / `[Program Link]` 错误定位。
- 编辑态修改参数写入 `UpdateShaderParamCommand`（可撤销、持久化）；预览态修改参数仅写入 `effectRuntimeOverrides`（退出预览后丢弃）。

## 5. 双向联动防循环契约

- `LinkageDispatcher` 按 `(propagationId, handlerKey)` 去重，防止 2D→3D→2D 无限回环。
- 开启位置同步时，仅当位移超出 `positionSyncEpsilon`（默认 `0.01m`）才生成跨端同步命令，并与原拖动命令合并为一个 `BatchCommand`。

## 6. REST API 契约（Spring Boot 4.1.4）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 返回运行模式、数据库产品/版本、存储目录、工程数量 |
| `GET` | `/api/projects` | 获取工程列表摘要 |
| `POST` | `/api/projects` | 创建工程（rev 1），原子写快照文件并写 `project_version` / `project_asset_ref` |
| `GET` | `/api/projects/{id}` | 获取工程元数据与完整设计快照 JSON |
| `PUT` | `/api/projects/{id}` | 乐观锁保存；`expectedRevision` 不一致时返回 `409 Conflict` |
| `GET` | `/api/projects/{id}/versions` | 获取修订历史列表 |
| `GET` | `/api/projects/{id}/export` | 导出 `.ccproject` ZIP 包 |

## 7. 视频播放器统一接口（`@cc-editor/video`）

- 统一支持 `mp4`、`hls`、`http-flv`、`webrtc-whep` 四类协议与 `onExternalTakeover` 外部 SDK 接管回调。
- 接管返回 `true` 时直接跳过内置拉流，避免重复弹窗与双路拉流。
- 空地址显式返回 `state: 'no-sample'`（待测，**不计为通过**）；卸载/切换/停止时统一销毁 `hlsInstance` / `flvPlayer` / `RTCPeerConnection` 并清空 `<video>` 源。
