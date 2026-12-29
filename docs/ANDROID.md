# J人-记账APP Android 版

## 安装与使用

从 GitHub Release 下载 `J-Personal-CBA-版本号-Android.apk`。安装后，在手机桌面或应用列表中打开「J人-记账APP」。更新时用同一签名的 APK 覆盖安装，无需卸载。

手机需运行 Android 8.0 或更高版本，建议将 Android System WebView 更新至 113 或更高版本。

- 底部「＋」记一笔，明细页的「查找与筛选」可按内容、类别和收支方向筛选。明细、分析、理财和「我的」从底栏切换。
- 在「我的 → 类别与配色」管理类别、固定类型的颜色及标记。选择 MBTI 形象会同时切换应用启动图标。部分桌面需要刷新或重新拖出快捷方式。
- 「AI 助手」打开全屏对话。「添加材料」支持系统相机、相册及 CSV、TXT，「看草稿」可检查和编辑项目，最后确认后才会写入。模型连接要求 HTTPS，Token 各设备单独配置。向模型发送材料前请先核对内容。
- 在「我的 → 云端同步」手动连接。新手机先在已连接的设备上添加设备，再粘贴该手机的授权码、服务地址及原账本恢复密钥，核对首次同步预览。切勿为已有云账本另建恢复密钥。
- 「连接并预览」按钮旁会显示当前步骤和错误原因。等待时可点「停止预览」，修改后重新连接。遇到授权、地址或解密问题，见[连接排查](SYNC.md#连接并预览没有成功)。
- 可以离线记账。网络恢复、回到前台和前台定时检查时会尝试同步，紧急时可点「立即同步」。应用被系统挂起时请在重新打开后检查状态。
- 在「我的 → 检查更新」查看版本，跳转发布页下载新的 APK。

## 数据安全

账本在应用私有 SQLite 中按日分组。写入时在一个事务内更新发生变化的日期和元数据，保留最近 14 份自动备份。导入备份前先验证账本并保留旧数据。恢复会断开此前的云端配对，避免旧状态覆盖另一份账本。

Android Keystore 保护本机云凭据、密钥、AI 连接设置、对话和用量。账目本地数据库与手工导出的 JSON 是可读数据，请保护设备及备份文件。在卸载、清除数据或换手机前请确认同步完成、单独保存恢复密钥，并将账本导出到受信任位置。手工 JSON 只包含账本数据，不含授权码、AI 连接信息或对话。Android 导入文件大小上限为 40 MiB。

与私人云的传输使用 HTTPS，按配对配置验证证书指纹或系统信任链，再由共享同步模块处理端到端加密。应用不会自动读取其他应用数据，也无需常驻后台或授予整个文件库的权限。文件选择器只读取所选内容，拍照使用系统相机和临时图片授权。

## 构建与签名

本地使用 Node.js 24、JDK 17 或 21、Android SDK Platform 36.1 和 Build Tools 36.1.0。设置 `JAVA_HOME` 和 `ANDROID_HOME`，需要替换 SDK 和工具版本时可分别设置 `CBA_ANDROID_PLATFORM` 和 `CBA_BUILD_TOOLS`。

```sh
npm ci
npm test
npm run package:android
```

版本从 `package.json` 读取。签名后会运行 apksigner 校验，在 `release/` 输出 APK。构建脚本只复制网页所引用的资源、固定图标、开源许可说明及静态打包的 AI 引擎。发布包关闭 WebView 调试。

1. 首次创建全新、独立发行身份时才可在 Windows 运行 `node scripts/android.cjs --init-signing`。已有发行版本必须沿用原 APK 的签名密钥，默认构建在密钥缺失时会停止。
2. 默认密钥位于 `env/android-signing/release.p12`，口令由 Windows DPAPI 加密保存在同目录的 `password.dpapi`。两者均禁止提交或上传发行页。DPAPI 文件只供原 Windows 用户环境使用，单独复制它到另一台电脑无法恢复口令。
3. 维护者应将签名文件及其口令分别保存在可信的加密备份和密码管理器中。原 Windows 账户可以在本机交互式 PowerShell 中用 `Get-Content -Raw env/android-signing/password.dpapi | ConvertTo-SecureString` 获取受保护的 SecureString，再导入密码管理器。不要在终端、命令参数或构建日志中输出明文。
4. 在另一台可信构建主机上，可通过受保护的本地凭据注入 `CBA_ANDROID_KEYSTORE`（密钥库路径，别名为 `release`）和 `CBA_ANDROID_PASSWORD`。请核对签名证书 SHA-256 与已发布版本一致。
5. `node scripts/android.cjs --smoke` 在 `env/Android-qa/` 生成启用调试的测试包，只能安装在隔离的模拟器上，不得在个人手机上安装或对外分发。
