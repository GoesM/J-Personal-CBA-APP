# J人-记账APP 私人同步服务

每台设备独立授权，一个授权码只对应一个账本。一个服务可托管多个账本。未启用同步的客户端无需连接此服务。

客户端在本机按单笔记录合并，校验账目后压缩并加密整个同步快照。后端通过 HTTPS 收发密文，使用 SQLite 保存每个账本的最新版本及授权信息。设备名、随机账本和设备 ID、授权状态、修订号、密文大小和访问时间等元数据并未加密，请避免在设备名中填写敏感信息。服务不接收恢复密钥或 AI API 凭据。

**恢复密钥须由用户单独保存。** 即使能管理整台服务器，也无法用设备授权码找回恢复密钥。授权码持有人可下载或改写密文、增加设备和撤销同账本的其他设备。请分开传递授权码与恢复密钥。设备丢失后应立即撤销授权，撤销不会清除它已保存的本地记录。若密钥也已泄露，请用可信本地备份重新创建独立账本并生成新密钥。

## 部署

本服务运行在已有 Nginx HTTPS 站点上。要求 Python 3.10+、Gunicorn、systemd、curl 和使用 www-data 组的 Nginx。业务代码仅依赖 Python 标准库。下列命令在服务端源码目录中执行，示例路径和域名需换成实际值。

1. 核对服务器容量、现有监听和站点配置，确保 `/cba/` 未被占用。多站点环境要确认所选文件只含目标 HTTPS 块。先检查 `nginx -T` 的当前配置和变更差异，输出留在受信终端。
2. 检查源码，运行测试和安装。脚本复用既有证书和 443 端口，插入独立的 include，保留同一站点的其他路由。脚本将文件备份至 `/etc/jcba/before-*`，已有数据库会另存安装前快照，重载前会执行 `nginx -t`。若文件含多个 server 块，须先备份，再在正确的 TLS 块内手动加入四个空格缩进的 `include /etc/nginx/snippets/jcba.conf;`。首次手动加入前先创建同名空片段，避免原站点配置检查失败。

```bash
python3 -B -m unittest -v test_api
sudo bash install.sh /etc/nginx/sites-available/ledger
sudo systemctl is-active jcba.service jcba-backup.timer
sudo systemctl list-timers jcba-backup.timer
```

3. 核实健康检查返回 200，匿名访问账本返回 401，原有站点仍可用。默认采用公共 CA 验证，私有证书请向 curl 提供 `--cacert /path/to/leaf.crt`。

```bash
curl -fsS https://ledger.example.org/cba/health
curl -sS -o /dev/null -w '%{http_code}\n' https://ledger.example.org/cba/state
```

部署后的应用代码在 `/opt/jcba`。服务以 jcba 专用账户运行，内部接口仅使用 `/run/jcba/api.sock`。遇到问题可在本机查看 `sudo journalctl -u jcba -u jcba-backup -n 50`。再次部署前，先检查与上次部署版本的差异及配置备份。

## 设备与账本

在私有管理员终端运行。不要将凭据输出到聊天、构建日志、工单或仓库。

```bash
manage() { sudo -u jcba python3 -B /opt/jcba/manage.py "$@"; }
manage create Windows
manage list
```

`create` 创建一个空账本与首台设备，返回 JSON 中的 `bookId`、`id` 和 `token`。只有签发时能取到该设备的原始 token。对同一账本添加第二台设备时，使用应用中的设备管理或 `manage issue BOOK_ID Android`，不要重复 create。管理员可执行 `manage revoke DEVICE_ID` 撤销指定授权。测试时可用 `manage create --test TestWindows` 创建独立账本，结束后 `manage drop-test BOOK_ID` 仅可清除显式标记的测试账本。

客户端下载时填写服务根地址 `https://ledger.example.org/cba/` 和设备授权码。公共 CA 模式使用 `cba1.ca.TOKEN`。若使用私有证书，格式为 `cba1.FINGERPRINT.TOKEN`，其中 FINGERPRINT 为可信服务器端叶证书 DER 的 SHA-256 小写十六进制指纹。更换证书前请核对所有依赖同一证书的已配对客户端。

```bash
openssl x509 -in /path/to/leaf.crt -outform DER | sha256sum
```

首次创建空账本时在设备上生成恢复密钥并另行备份。接入已有账本时需使用同一把恢复密钥。

## 备份与恢复

数据库为 `/var/lib/jcba/ledger.sqlite3`。定时器按服务器本地时间每日 03:15 后 15 分钟内执行一次 SQLite 在线备份，包括已提交的 WAL 数据。通过完整性及外键检查后，保留 `backups/` 目录中最近 14 份 `daily-*` 快照。安装前快照和手工快照须自行管理。可随时触发一次备份。

```bash
sudo systemctl start jcba-backup.service
manage backup "/var/lib/jcba/backups/manual-$(date -u +%Y%m%dT%H%M%SZ).sqlite3"
```

建议将验证过的快照另存到独立的受保护位置。恢复前暂停所有客户端同步，停止服务和备份定时器，保留原数据库及相应 WAL/SHM 文件，再将经校验的快照恢复至数据库路径，确保旧 WAL/SHM 未与新库混用。数据库属主 jcba，权限 0600。快照也会恢复旧的授权状态，开放服务前须重新核实并撤销已过期授权。重启后校验健康状态、设备列表和账本版本。若客户端提示版本回退，请先保留本机数据，核对差异，再重新配对。

## 协议

接口均位于 `/cba/` 下，写入使用 `application/json`。除健康检查外都需 `Authorization: Bearer TOKEN`，由令牌确定所属账本。

| 方法和路径 | 说明 |
| --- | --- |
| GET health | 返回 `{"ok":true}` |
| GET status | 仅返回 bookId 和 revision，供客户端轮询 |
| GET state | 返回 bookId、revision、blob，初始版本为 0，blob 为空值 null |
| PUT state | 提交 baseRevision 和 blob，成功返回递增后的 revision，版本过期返回 409，客户端应重新拉取再合并 |
| GET devices | 返回当前账本的有效设备列表 devices，包含 id、name、current |
| POST devices | 提交 name，返回 id、token，最多 32 台有效设备 |
| POST revoke | 提交 id，仅能撤销同账本的其他设备 |

blob 是客户端生成的标准 Base64 字符串，含随机 IV 和带认证标签的密文，编码后最多 32 MiB。密文与账本 ID 及目标版本绑定，客户端负责验证与解密。服务端禁用访问日志与响应缓存，数据库只保存随机设备授权码的 SHA-256 摘要。
