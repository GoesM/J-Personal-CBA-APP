# Windows Release

最新版下载地址：<https://github.com/GoesM/J-Personal-CBA-APP/releases/latest>

本地执行 `npm run package:win` 后，`release/` 会生成 `win-unpacked/` 和 Windows ZIP。ZIP 在 GitHub Release 页面分发，不提交到源码仓库。解压后运行 `拾光账本.exe`；账本默认保存在 Windows 用户数据目录下的 `data/ledger/`，也可在“数据与备份”中迁移到指定文件夹。详细格式见 [`docs/DATA_FORMAT.md`](../docs/DATA_FORMAT.md)。

0.5.0 新增 MBTI 形象选择及个性化桌面快捷方式，操作入口位于‘数据与备份’。

0.5.1 修复已有桌面、开始菜单和任务栏快捷方式的形象自动同步。

0.6.0 新增债务与报销三组独立金钱流饼图，普通收支仅统计拆分后的实际金额。

0.6.1 调整收支分析为普通收支左栏、债务报销右栏。

0.10.0 支持在 AI 智填时边对话边编辑草稿，确认所选项后写入账本。

0.10.1 修复截图智填的 HTTP 400 兼容问题，支持 DeepSeek 长图分页和保留附件重试。

0.11.0 新增年度每月净额与累计结余折线，可与实际收入、支出双柱联动查看。

0.12.0 支持按组展开与收起债务和报销、管理多个聊天、清空当前聊天的账目草稿，顶栏统一使用「AI 助手」入口。
