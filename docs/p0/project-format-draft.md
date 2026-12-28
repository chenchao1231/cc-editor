# P0 工程格式草案（`.ccproject` v0.1.0）

## 1. 版本三维分离

| 版本字段 | 含义 | 存储位置 |
| --- | --- | --- |
| `manifest.formatVersion` | 工程数据结构格式版本（当前 `0.1.0`） | `manifest.json`、`project.format_version` |
| `manifest.revision` | 单调递增的保存修订号（用于乐观锁防覆盖） | `manifest.json`、`project.current_revision` |
| `manifest.lockedAssets` | 工程修订锁定的素材版本映射 `{ assetId: assetVersion }` | `manifest.json`、`project_asset_ref` |

## 2. ZIP 容器结构（已由 `ProjectPackageService` 验证生成）

```text
<projectId>.ccproject
├── manifest.json
├── project.json
├── scenes/
│   └── default.json         # objects3D[]
├── displays/
│   └── default.json         # nodes2D[]
├── effects/
│   └── default.json         # effects[]
├── events/
│   └── linkages.json        # linkageRules[]
├── shaders/
│   └── <effectId>.vert.glsl
│   └── <effectId>.frag.glsl
└── scripts/
    ├── editor/<scriptId>.js
    └── runtime/<scriptId>.js
```

## 3. 核心对象标识分离策略

| 字段 | 责任 | 示例 |
| --- | --- | --- |
| `id` | 工程内部唯一对象 ID（改名、换模型不影响） | `obj-dev-a` / `node-dev-a` |
| `businessId` | 外部设备/业务编号（可关联 1 个 3D 对象和 1 个 2D 图元） | `DEV-A` / `DEV-B` / `DEV-C` |
| `floorId` | 所属逻辑楼层（解决同 XZ 平面坐标异层设备独立定位） | `floor-f1` / `floor-f2` |
| `assetId` / `assetVersion` | 锁定公共素材及版本，避免文件名匹配歧义 | `asset-device-generic` / `1.0.0` |

## 4. 三类状态隔离边界

1. **设计态（`ProjectDocument`）**：楼层校准、坐标、初始材质、脚本源码、GLSL 默认参数、联动规则。唯一允许落库的内容。
2. **实时态（`RuntimeStateStore`）**：当前告警、级别、来源版本号（防乱序回退）。退出预览或保存时**绝不写入** `ProjectDocument`。
3. **回放态（P5 扩展）**：历史查询区间、轨迹片段与游标倍速。独立于实时态。

## 5. 楼层平面坐标校准

每个 `FloorDefinition` 包含：
- `elevation`（米，3D 世界 Y 高度）
- `widthMeters` / `depthMeters`（楼层板尺寸，米）
- `origin2D`（2D 画布中心像素坐标）
- `scalePxPerMeter`（像素/米）
- `rotationDeg`（平面旋转偏角）

转换函数 `worldXZToCanvas2D` 与 `canvas2DToWorldXZ` 已通过往返误差 `< 1e-6` 的单元测试。
