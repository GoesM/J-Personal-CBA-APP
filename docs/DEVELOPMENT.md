# 开发指引

[返回首页](../README.md) · [使用说明](USAGE.md) · [版本记录](CHANGELOG.md)

## 目录结构

| 路径                                   | 用途                                                                         |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| `src/`                                 | 账目、分析、理财与类别界面；无外部前端框架                                   |
| `src/cloud-core.js`、`src/cloud-ui.js` | 端到端加密、三方合并、冲突核对与设备管理                                     |
| `src/ledger-schema.js`                 | 三端共享的账本校验                                                           |
| `android/`                             | 移动端系统桥、存储和凭据保护                                                 |
| `server/`                              | 私有云服务、测试与运维                                                       |
| `src/accounting.js`                    | 前后端共用的标签规则、拆分计算、关联结算校验和往来余额计算                   |
| `desktop/main.cjs`                     | Electron 窗口、受限 IPC、导入导出原生对话框、关闭前等待写入                  |
| `desktop/storage.cjs`                  | 分日 JSON 存储、负余额校验、写入恢复记录与备份                               |
| `desktop/location.cjs`                 | 当前账本路径设置、迁移与切换                                                 |
| `desktop/preload.cjs`                  | 只向界面暴露必要的账本 API                                                   |
| `schemas/`                             | 公开的账本 JSON Schema                                                       |
| `tests/`                               | 持久化、无效备份和主要交互测试                                               |
| `demo与设计/`                          | 本机保留的早期交互 demo 和讨论约定，不上传公开仓库；正式程序不读取这里的数据 |
| `release/`                             | 本地打包输出和版本说明；ZIP 不提交到 Git                                     |

## 本地开发

桌面开发使用 Node.js 24 和 npm。三端完整构建使用 Windows、Python 3.10+、JDK 和 Android SDK，详见[签名与构建](ANDROID.md)。

```powershell
npm ci
npm test
npm start
```

正常 `npm start` 会打开真实本机账本。**不要用真实账本做自动测试。** `node_modules/electron/dist/electron.exe . --smoke-test` 使用隔离临时目录和空白数据，适合打包前检查。

## 三端打包和发布

统一更新 package.json 和 lockfile 中的版本号。完成 [Android 签名配置](ANDROID.md) 后执行 `npm run release:build`，运行前端与后端测试，生成三端产物并校验内容。可分开运行 `package:win`、`package:linux`、`package:android`，最后执行 `npm run release:verify`。

[发布规范](../release/README.md)说明发布前的手动验证。CI 在临时环境生成一次性 Android 测试签名，只检查构建，不上传产物。正式 APK 必须使用原有签名。后端部署遵循[服务说明](../server/README.md)，与客户端发版独立。

## 数据格式与限制

当前格式是 `schemaVersion: 2` 的目录式 JSON，完整定义见[账本数据规范](DATA_FORMAT.md)及[JSON Schema](../schemas/ledger-v2.schema.json)。类别、账目、资金划转、理财项目使用稳定 ID；账目引用类别 ID。理财项目当前只支持一次投入、一次完整赎回；追加投入和部分赎回需要未来改为项目流水模型。金额保留两位小数，存储前校验。

备份导入在切换前验证类别引用、日期、金额、项目状态与资金池历史余额。若读取现有数据失败，界面停止初始化，避免误建空账本覆盖原数据。日常保存先写未完成操作记录，再按日原子替换相关文件；每天首次覆盖每个文件前保留旧版。账本目录路径单独记录在应用用户数据目录的 `storage-location.json`；迁移先写好新目录，再更新位置设置。本版不兼容 v1 单文件格式。
