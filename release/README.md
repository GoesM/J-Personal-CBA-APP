# 三端发布

[GitHub 最新正式版](https://github.com/GoesM/J-Personal-CBA-APP/releases/latest) · [使用指南](../docs/USAGE.md) · [版本记录](../docs/CHANGELOG.md)

三个客户端使用同一版本号、同一个 Git 标签和同一条 GitHub Release。本地验收目录为 `release/v版本号/`，仅包含下列四项。

| 产物                                     | 使用方式                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------- |
| `J-Personal-CBA-版本号-win-x64.zip`      | 完整解压，运行拾光账本.exe                                                         |
| `J-Personal-CBA-版本号-linux-x64.tar.gz` | 解压后运行 `./j-personal-cba`                                                      |
| `J-Personal-CBA-版本号-Android.apk`      | 使用正式签名 APK 覆盖安装                                                          |
| `SHA256SUMS.txt`                         | 在同一目录执行 `sha256sum -c SHA256SUMS.txt`，或用 PowerShell 的 Get-FileHash 核对 |

## 发布验收

1. 更新 package.json、package-lock.json 和版本记录。按 [Android 说明](../docs/ANDROID.md)准备原签名，在项目目录执行 `npm run release:build`。
2. 运行 Windows 和 Ubuntu 解压目录内的程序，加 `--smoke-test` 检查独立空账本。用 Android 测试设备验证签名及覆盖安装。只在专用测试账本上验证配对、离线修改、冲突与撤销。
3. 确认三端版本、包内资源、可执行权限和签名。运行 `npm run release:verify` 生成验收目录，确认不含任何私人资料。自动化构建的测试签名不能用于正式发行。
4. 依项目约定分别获准后提交、推送和创建 Release。按版本标签一次上传四个文件，发布后复核文件名、下载和校验值。任一平台缺件时先修复再发布。安装包不加入 Git 源码历史。

首次配对、备份及换机见[私人云同步](../docs/SYNC.md)。服务安装和备份按[后端说明](../server/README.md)独立维护。
