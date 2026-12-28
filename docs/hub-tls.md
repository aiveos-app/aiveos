# Hub TLS 与反向代理配置

Hub 与 Runner 共用 `Runner ID + Token` 认证；Runner 按 `AIVEOS_HUB_URL` 的 `ws://` 或 `wss://` 自动切换协议。根据网络环境选一种模式：

| 模式 | Hub 原生 TLS | 浏览器入口 | Runner 连接 |
|---|---|---|---|
| **1. 局域网明文** | `off` | `http://hub-ip:5900` | `ws://hub-ip:5900` |
| **2. 局域网原生 TLS** | `on` | `https://hub.lan:5900` | `wss://hub.lan:5900`（配私有 CA） |
| **3. 公网 Nginx 反代** | `off` | `https://hub.example.com` | `wss://hub.example.com`（公开证书免配 CA） |

> 一键安装的 Hub 端口以安装目录 `aiveos.env` 为准（默认 `24770`）；手动部署默认 `5900`。

## 1. 局域网明文（无 TLS）

```bash
# Hub
export AIVEOS_HUB_TLS=off PORT=5900 AIVEOS_SECURE_COOKIE=0
export AIVEOS_PUBLIC_ORIGIN=http://192.168.1.10:5900
npm run start:hub

# 远程 Runner
export AIVEOS_HUB_URL=ws://192.168.1.10:5900 AIVEOS_RUNNER_ID=runner-b AIVEOS_RUNNER_TOKEN='<token>'
npm run start:runner
```

## 2. 局域网原生 TLS（Hub 直接加载证书）

一键安装首次执行时传 `--tls` 即可自动生成并启用。手动部署可用内置脚本签发私有 CA 与服务器证书（有效期分别为 10 年 / 825 天，产物在已 gitignore 的 `certs/`）：

```bash
npm run gen:hub-certs -- --san=aiveos.lan --san=192.168.1.10
# 换网段重签追加 --force
```

| 产物 | 用途与分发范围 |
|---|---|
| `certs/ca.pem` | 私有 CA 公钥，分发给 Hub 与远程 Runner 作为信任锚 |
| `certs/ca.crt` | DER 格式 CA 公钥，供 iOS / Android 手机安装信任 |
| `certs/hub-cert.pem` | 服务器证书链（SAN 须包含实际访问 IP/域名与 `127.0.0.1`） |
| `certs/hub-key.pem` / `ca-key.pem` | 私钥，**仅留在 Hub 本机，绝不分发** |

### 启动配置

```bash
# Hub（启用原生 TLS 自动开启 Secure Cookie，并替换原 HTTP/WS 端口）
export PORT=5900 AIVEOS_HUB_TLS=on
export AIVEOS_HUB_TLS_CERT_FILE=/srv/aiveos/certs/hub-cert.pem
export AIVEOS_HUB_TLS_KEY_FILE=/srv/aiveos/certs/hub-key.pem
export AIVEOS_HUB_CA_FILE=/srv/aiveos/certs/ca.pem
export AIVEOS_PUBLIC_ORIGIN=https://aiveos.lan:5900,https://127.0.0.1:5900,https://localhost:5900,https://192.168.1.10:5900
npm run start:hub

# 远程 Runner（显式 CA 仅信任该文件，不提供跳过校验开关）
export AIVEOS_HUB_URL=wss://192.168.1.10:5900
export AIVEOS_HUB_CA_FILE=/srv/aiveos/certs/ca.pem
export AIVEOS_RUNNER_ID=runner-b AIVEOS_RUNNER_TOKEN='<token>'
npm run start:runner
```

**关键注意事项**：
- **`AIVEOS_PUBLIC_ORIGIN` 每一项必须小写且无尾部 `/`**，并列出浏览器可能用到的所有主机名/IP；漏列会导致登录与 WS 报 `403 origin_not_allowed`。留空则按请求 `Host` 反推（会降低 DNS 重绑定防护）。
- **本机默认 Runner**：自动继承 Hub 的 CA 并连 `wss://127.0.0.1:<PORT>`；若证书 SAN 未含 `127.0.0.1`，设 `AIVEOS_DEFAULT_RUNNER_HUB_URL=wss://aiveos.lan:5900`。
- **手机信任私有 CA**（勿用浏览器「继续访问」绕过，否则 WS/fetch 仍失败）：
  - **iOS**：导入 `ca.crt` 安装描述文件 →「设置 → 通用 → 关于本机 → 证书信任设置」开启完全信任。
  - **Android**：「设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书」选择 `ca.crt`。
- **更新证书 / 环境变量后必须重启 Hub**。可用以下命令验证：
  ```bash
  curl --cacert certs/ca.pem https://aiveos.lan:5900/api/hub
  openssl s_client -connect 127.0.0.1:5900 -CAfile certs/ca.pem -verify_return_error -verify_ip 127.0.0.1 </dev/null
  ```

## 3. 公网 Nginx 反向代理 TLS（推荐公网方案）

Hub 仅监听本机回环明文，由 Nginx 终结 HTTPS/WSS；远程 Runner 直连 `wss://hub.example.com`（使用受信任证书时无需设置 `AIVEOS_HUB_CA_FILE`）。

### Hub 配置

一键安装修改 `<install>/aiveos.env` 并重启 PM2（手动部署设同等环境变量）：

```dotenv
AIVEOS_HOST=127.0.0.1
AIVEOS_HUB_TLS=off
AIVEOS_SECURE_COOKIE=1
AIVEOS_TRUST_PROXY=1
# 固定公网域名时建议显式配置白名单（非默认端口需保留，末尾无 /）
AIVEOS_PUBLIC_ORIGIN=https://hub.example.com
```

Linux 一键安装重载配置：

```sh
install_dir="${XDG_DATA_HOME:-$HOME/.local/share}/aiveos/hub"
export PM2_HOME="$install_dir/manager/pm2"
node "$install_dir/manager/tools/lib/node_modules/pm2/bin/pm2" restart "$install_dir/ecosystem.config.cjs" --update-env
```

### Nginx 关键代理片段

完整生产配置（含登录限流、安全响应头与预览代理）见 [nginx.example.conf](nginx.example.conf)：

```nginx
location / {
    proxy_pass http://127.0.0.1:24770;   # 替换为 Hub 实际端口
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;               # 必须用 $http_host 保留非默认端口
    proxy_set_header X-Forwarded-For $remote_addr;  # 必须覆盖，防止伪造头绕过登录限流
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 120s;
}
```

保存后执行 `sudo nginx -t && sudo systemctl reload nginx`。

## Docker 与常见故障排查

- **Docker 原生 TLS**：在 `docker-compose.hub.yml` 设 `AIVEOS_HUB_TLS=on` 并只读挂载证书目录；证书缺失或密钥不匹配时直接拒绝启动，绝不静默降级明文。
- **首页正常但 `/assets/*.js` 或登录报 `403 origin_not_allowed`**：核对 `AIVEOS_TRUST_PROXY=1`、Nginx `Host $http_host` / `X-Forwarded-Proto`，以及显式 `AIVEOS_PUBLIC_ORIGIN` 是否精确匹配浏览器地址栏 Origin。
- **Runner 报 `connection_error:<错误码>`**：核对证书 SAN、私有 CA 路径与系统时间；日志绝不打印连接令牌。
