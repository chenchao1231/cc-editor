# P0 工具与依赖版本清单（实测锁定）

验证日期：2026-12-28  
验证环境：Windows 11 · HP ZHAN 66 Pro 14 inch G5（32 GB RAM · NVIDIA GeForce MX570 + Intel Iris Xe Graphics）

## 1. 开发与运行工具链

| 工具 | 实测版本 | 说明 |
| --- | --- | --- |
| Node.js | `v24.22.1` | 符合计划建议的 Node.js 24 LTS |
| npm | `11.19.1` | 系统随附 |
| pnpm | `10.21.0` | Workspace 依赖管理与锁文件（`pnpm-lock.yaml`） |
| Java (Corretto) | `25.0.2` LTS | `F:\JDKs\jdk25.0.2_10` |
| Apache Maven | `3.8.8` | 后端构建与测试 |
| Git | `2.43.0.windows.1` | — |
| 浏览器 | Chrome / Edge | 本机已安装，用于 WebGL 2 与渲染验证 |
| PostgreSQL / Docker | 本机未安装 | 已编写独立 `db/migration/postgresql/V1__init.sql`；实时联调待具备 PG 18 环境后补测 |
| ffmpeg | 本机未安装 | 未用于生成测试 MP4；视频协议实测状态按实际情况单列 |

## 2. 前端核心依赖（Workspace 实测版本）

| 包名 | 版本 | 用途 |
| --- | --- | --- |
| `vue` | `3.5.48` | 编辑工作台 UI |
| `pinia` | `4.1.1` | 会话摘要状态（不深度代理 Three.js / Konva 对象） |
| `typescript` | `^5.9.3`（锁定 5.9.3） | 避免 TS 7.1 与 `vue-tsc` 潜在兼容性风险，后续 P1 单独评估升级 |
| `vue-tsc` | `3.4.5` | SFC 严格类型检查 |
| `vite` | `8.4.6` | 开发服务器与生产构建（`base: './'` 支持子目录与离线） |
| `@vitejs/plugin-vue` | `6.1.2` | Vue SFC 编译 |
| `vitest` | `5.1.2` | 工程模型、命令栈与运行时单元测试 |
| `three` | `0.188.0` | WebGL 2 三维渲染、OrbitControls、TransformControls、GLTFLoader |
| `@types/three` | `0.188.0` | Three.js 类型声明 |
| `konva` | `10.14.0` | 2D 分层画布、图元事件与拖动 |
| `hls.js` | `1.7.5` | HLS (MSE) 播放适配 |
| `mpegts.js` | `1.8.2` | HTTP-FLV (MSE) 播放适配 |

### 选型版本备注
- npm 源上 `typescript` 最新已到 `7.1.2`，P0 刻意锁定 `^5.9.3` 以确保与 `vue-tsc 3.4.5` 稳定协同；所有 8 个前端包严格 `typecheck` 通过。
- `three/examples/jsm/libs/draco/gltf/*` 已复制到 `apps/studio/public/decoders/draco/gltf/`，离线环境不访问外网 CDN。

## 3. 后端核心依赖（`server/pom.xml`）

| 依赖 | 版本 | 说明 |
| --- | --- | --- |
| `spring-boot-starter-parent` | `4.1.4` | Spring Boot 4.1.x 最新补丁（模块化 starter） |
| `spring-boot-starter-webmvc` | BOM 管理 | 替代 Spring Boot 3.x 的 `spring-boot-starter-web` |
| `spring-boot-starter-jdbc` | BOM 管理 | `JdbcClient` 显式 SQL 与事务控制 |
| `spring-boot-starter-flyway` | BOM 管理 | Spring Boot 4 必须显式引入 Flyway starter |
| Jackson 3 (`tools.jackson.*`) | BOM 管理 | Spring Boot 4 默认 JSON 引擎，使用 `JsonMapper` |
| `com.h2database:h2` | BOM 管理 | 单机文件模式嵌入式持久化 |
| `org.postgresql:postgresql` | BOM 管理 | 服务端 PostgreSQL 18 驱动 |
| `org.flywaydb:flyway-database-postgresql` | BOM 管理 | Flyway PostgreSQL 方言模块 |
| `spring-boot-starter-test` | BOM 管理 | JUnit 5 + AssertJ 集成测试 |
