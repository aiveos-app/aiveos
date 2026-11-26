# Hub 与 runner 的 WS / WSS 配置

三种模式共用同一套 runner ID + token 认证。Hub 原生 TLS 默认关闭；runner 根据 `AIVEOS_HUB_URL` 的 `ws://` 或 `wss://` 自动选择传输方式。

以下部署教程以 Linux 为例。手动部署命令在已构建的项目目录执行，一键安装的 Hub 使用安装目录中的 `aiveos.env` 保存配置。

| 部署方式 | Hub 原生 TLS | 浏览器地址 | runner 连接 |
| --- | --- | --- | --- |
| 局域网明文 | `off` | `http://机器A:5900` | `ws://机器A:5900` |
| 局域网程序直接加载证书 | `on` | `https://机器A:5900` | `wss://机器A:5900`，配置私有 CA |
| 公网 Nginx 提供证书 | `off` | `https://vibe.example.com` | `wss://vibe.example.com`，受信任证书无需 CA 配置 |

## 1. 局域网不使用 TLS

Hub：

```bash
export AIVEOS_HUB_TLS=off
export PORT=5900
export AIVEOS_PUBLIC_ORIGIN=http://192.168.1.10:5900
export AIVEOS_SECURE_COOKIE=0
npm run start:hub
```

另一台机器上的 runner：

```bash
export AIVEOS_HUB_URL=ws://192.168.1.10:5900
export AIVEOS_RUNNER_ID=runner-b
export AIVEOS_RUNNER_TOKEN='<该 runner 的 token>'
npm run start:runner
```

## 2. 局域网由 Hub 直接提供 TLS

准备 PEM 格式的 Hub 证书、私钥和签发 CA 的公钥证书。服务器证书文件可包含完整证书链。自签名服务器证书也可直接用作信任锚。

Hub：

```bash
export PORT=5900
export AIVEOS_HUB_TLS=on
export AIVEOS_HUB_TLS_CERT_FILE=/srv/aiveos/certs/hub-cert.pem
export AIVEOS_HUB_TLS_KEY_FILE=/srv/aiveos/certs/hub-key.pem
export AIVEOS_HUB_CA_FILE=/srv/aiveos/certs/ca.pem
export AIVEOS_PUBLIC_ORIGIN=https://192.168.1.10:5900
npm run start:hub
```

程序直接提供 HTTPS 和 WSS，无需 Nginx，也无需第二个监听端口。启用原生 TLS 后自动为登录 Cookie 设置 Secure。关闭原生 TLS 则恢复 HTTP/WS；通过重启进程切换，证书更新也需要重启。

runner：

```bash
export AIVEOS_HUB_URL=wss://192.168.1.10:5900
export AIVEOS_HUB_CA_FILE=/srv/aiveos/certs/ca.pem
export AIVEOS_RUNNER_ID=runner-b
export AIVEOS_RUNNER_TOKEN='<该 runner 的 token>'
npm run start:runner
```

显式指定 CA 后，该连接只使用此文件中的信任锚，不附加公共 CA 列表。始终校验证书链、有效期及地址，不提供跳过证书验证的开关。CA 文件只需分发公钥证书；CA 私钥不放到 runner。

证书 SAN 必须包含 runner 实际连接的 IP 或域名。默认 runner 连接 `wss://127.0.0.1:<PORT>`，因此证书还应包含 `IP:127.0.0.1`。若证书仅包含 `hub.lan`，可在 Hub 上设置 `AIVEOS_DEFAULT_RUNNER_HUB_URL=wss://hub.lan:5900`，确保此域名能从 Hub 本机解析并访问。

默认 runner 自动继承 Hub 的 CA 文件配置；未指定 CA 时，尝试使用 Hub 证书文件作为信任锚，适用于自签名证书。使用私有 CA 签发的证书时应明确提供 CA 文件。

浏览器访问 HTTPS 时，也需要在浏览器所在设备信任私有 CA；runner 的 CA 配置不会改变浏览器的信任设置。

## Hub 与默认 runner 的原生 TLS

一键安装可通过 `--tls` 启用 Hub 原生 TLS，实际端口见安装目录的 `aiveos.env`。
手动部署时也可以由 Linux systemd 托管 Hub。以下示例假设项目位于 `/srv/aiveos`，
已有 `aiveos-hub.service` 单元，监听端口为 `5900`，入口为 `https://aiveos.lan:5900`。

证书由 `scripts/generate-hub-certs.mjs` 生成到 `certs/`。该目录已在 `.gitignore` 中，**私钥和 CA 私钥都不会入库**：

```bash
cd /srv/aiveos
npm run gen:hub-certs -- --san=aiveos.lan --san=192.168.1.10
# 换了网段/机器，或者要额外的主机名：
node scripts/generate-hub-certs.mjs --san=192.168.1.20 --san=aiveos.lan --force
```

| 文件 | 用途 |
| --- | --- |
| `certs/ca.pem` | 私有 CA 公钥；Hub 与默认 runner 的信任锚 |
| `certs/ca.crt` | 同一 CA 的 DER 编码，给手机安装 |
| `certs/hub-cert.pem` | 服务器证书 + 完整链；SAN 含主机名、回环和生成时所有非回环 IP |
| `certs/hub-key.pem` | 服务器私钥，不要分发 |
| `certs/ca-key.pem` | CA 私钥，只留在 Hub 机器；不放到 runner |

运行 `sudo systemctl edit aiveos-hub.service`，在服务的 drop-in 配置中添加以下环境变量，证书路径和 Origin 按实际部署调整。服务运行账户需要能够读取证书及私钥。

```ini
[Service]
Environment=PORT=5900
Environment=AIVEOS_HUB_TLS=on
Environment=AIVEOS_HUB_TLS_CERT_FILE=/srv/aiveos/certs/hub-cert.pem
Environment=AIVEOS_HUB_TLS_KEY_FILE=/srv/aiveos/certs/hub-key.pem
Environment=AIVEOS_HUB_CA_FILE=/srv/aiveos/certs/ca.pem
Environment=AIVEOS_PUBLIC_ORIGIN=https://aiveos.lan:5900,https://127.0.0.1:5900,https://localhost:5900,https://[::1]:5900,https://192.168.1.10:5900
```

`PUBLIC_ORIGIN` 是**逗号分隔的允许列表**，浏览器实际发来的 `Origin` 必须逐字节命中其中一项。回环和局域网主机名是不同的 origin，所以都要列出来；只写一个的话，从其他地址打开页面能加载（顶层导航没有 Origin 头），但登录 POST 和 WS 会得到 403 `origin_not_allowed`。

**每一项的主机名必须小写、结尾不能有斜杠。** `hubApp.ts` 用字符串比较 `new URL(origin).origin`，而 URL 规范会把主机名小写化 —— 写成 `https://AIVEOS.LAN:5900` 会在启动时抛 `PUBLIC_ORIGIN entries must be lowercase origins without trailing slashes`。真实 Origin 头也总是小写。

删掉这个变量则按 `https://<Host 头>` 反推，任何地址都能进，但也失去对 DNS 重绑定的保护。

**`http://` 不再可用是预期行为**：原生 TLS 是在同一个端口上替换 HTTP/WS，不是在旁边再开一个；要同时保留明文入口只能前面加反代或另起进程。

只改环境变量或换证书都需要重启进程（`dist` 已含 TLS 时无需重建）：

```bash
sudo systemctl daemon-reload
sudo systemctl restart aiveos-hub.service
sudo systemctl status aiveos-hub.service
```

默认 runner 自动继承 Hub 的 CA 配置并连接 `wss://127.0.0.1:5900`，不需要单独设置。

手机信任私有 CA（只需一次）：

- iOS：把 `certs/ca.crt` 传到手机，安装描述文件，再到「设置 → 通用 → 关于本机 → 证书信任设置」为该 CA 打开完全信任。
- Android：设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书，选择 `ca.crt`。Chrome 信任用户安装的 CA；部分第三方 WebView 不信任。
- 不装 CA 时浏览器会报证书错误，不要用「继续访问」绕过 —— WS 和 fetch 仍然会失败。

在 Linux 上使用 curl 和 OpenSSL 验证证书信任及 Hub 响应。

```bash
curl --cacert certs/ca.pem https://aiveos.lan:5900/api/hub
openssl s_client -connect 127.0.0.1:5900 -CAfile certs/ca.pem -verify_return_error -verify_ip 127.0.0.1 </dev/null
openssl s_client -connect 127.0.0.1:5900 -servername aiveos.lan -CAfile certs/ca.pem -verify_return_error -verify_hostname aiveos.lan </dev/null
```

`-verify_hostname` 不检查 IP SAN，验 IP 要用 `-verify_ip`。

Hub 模式的健康判据在认证代理之后：先 `POST /api/auth/login` 拿 cookie，再 `GET /r/local/api/health`，确认 `build` 与 `buildOnDisk` 相等。

服务器证书默认有效期 825 天，CA 为 10 年。到期或换网段前重跑生成脚本并重启服务。

## 3. 公网由 Nginx 提供 TLS

Hub 保持 HTTP/WS，Nginx 负责 HTTPS/WSS，runner 连接 Nginx 的域名。

### 一键安装的 Hub

打开安装目录中的 `aiveos.env`。Linux 的默认路径为 `${XDG_DATA_HOME:-$HOME/.local/share}/aiveos/hub/aiveos.env`。Nginx 与 Hub 同机时，修改或添加以下配置（域名替换为实际浏览器访问地址）。

```dotenv
AIVEOS_HOST=127.0.0.1
AIVEOS_HUB_TLS=off
AIVEOS_SECURE_COOKIE=1
AIVEOS_TRUST_PROXY=1
# 可选，固定公网域名时推荐配置
AIVEOS_PUBLIC_ORIGIN=https://hub.example.com
```

**`AIVEOS_PUBLIC_ORIGIN` 是可选配置。** 未配置时，Hub 会根据请求的协议和 `Host` 推导 Origin。开启 `AIVEOS_TRUST_PROXY=1` 后，Nginx 必须按下面的示例覆盖 `X-Forwarded-Proto`、`X-Forwarded-For`，并通过 `Host $http_host` 保留实际域名和端口。Hub 应仅允许可信反向代理访问。

公网域名固定时推荐显式配置 `AIVEOS_PUBLIC_ORIGIN`，以限制允许访问的 Origin。配置后以白名单为准，多个 Origin 用逗号分隔，非默认端口须保留（例如 `https://hub.example.com:8443`），末尾不加 `/`。

Nginx 的 `proxy_pass` 使用 `aiveos.env` 中的实际 `PORT`（首次安装默认 `24770`）。如果需要使用 HTTP 直连 Hub，请同时考虑 Origin 白名单和 Cookie 的 HTTPS 要求。

用安装时的用户重新加载 PM2 配置。Linux 默认安装目录的命令如下。

```sh
install_dir="${XDG_DATA_HOME:-$HOME/.local/share}/aiveos/hub"
export PATH="$HOME/.local/bin:$PATH"
export PM2_HOME="$install_dir/manager/pm2"
pm2_cli="$install_dir/manager/tools/lib/node_modules/pm2/bin/pm2"
node "$pm2_cli" restart "$install_dir/ecosystem.config.cjs" --update-env
node "$pm2_cli" save
```

如果首页能够打开，但 `/assets/*.js` 和 `/assets/*.css` 返回 `403 origin_not_allowed`，说明 Hub 的同源校验拒绝了浏览器发送的 `Origin`。采用自动推导时，检查 `AIVEOS_TRUST_PROXY` 是否开启及 Nginx 转发的协议、域名和端口是否正确。采用显式白名单时，确认 `AIVEOS_PUBLIC_ORIGIN` 包含浏览器实际使用的 Origin。重新加载 Hub 配置后，刷新页面检查静态资源是否返回 `200` 或 `304`。

### 手动启动的 Hub 和 Runner

Hub：

```bash
export PORT=5900
export AIVEOS_HOST=127.0.0.1
export AIVEOS_HUB_TLS=off
export AIVEOS_SECURE_COOKIE=1
export AIVEOS_TRUST_PROXY=1
# 可选，固定公网域名时推荐配置
export AIVEOS_PUBLIC_ORIGIN=https://vibe.example.com
npm run start:hub
```

runner：

```bash
export AIVEOS_HUB_URL=wss://vibe.example.com
unset AIVEOS_HUB_CA_FILE
export AIVEOS_RUNNER_ID=runner-b
export AIVEOS_RUNNER_TOKEN='<该 runner 的 token>'
npm run start:runner
```

Nginx 使用正常受信任的证书时，runner 不需要保存或配置该证书。若 Nginx 使用私有 CA，仍通过 `AIVEOS_HUB_CA_FILE` 指定 CA。

Nginx 现有 HTTPS server 中增加代理配置，覆盖 `/runner/connect`、`/r/.../ws` 和普通 HTTP：

```nginx
location / {
    proxy_pass http://127.0.0.1:5900;
    proxy_http_version 1.1;
    # $http_host 保留非默认端口；直接用 $host 会丢掉 :3443 这类端口。
    proxy_set_header Host $http_host;
    # 必须覆盖。Hub 开启 TRUST_PROXY 后取 X-Forwarded-For 的最左值，
    # $proxy_add_x_forwarded_for 会让客户端伪造的地址留在最左边，
    # 登录限流随之失效。
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 120s;
}
```

完整的生产配置（登录限流、安全响应头、大文件上限）见
[nginx.example.conf](nginx.example.conf)。

对于一键安装的 Hub，替换 `proxy_pass` 为安装目录 `aiveos.env` 中的 `PORT`。默认 runner 在此模式仍通过本机 WS 连接 Hub，无需绕行公网 Nginx。

保存 Nginx 站点配置后，校验并重新加载服务。

```bash
sudo nginx -t && sudo systemctl reload nginx
```

## Docker 配置与校验

- 原生 TLS：Hub Compose 设 `AIVEOS_HUB_TLS=on`，开启示例证书目录只读挂载，将 `HUB_TLS_CERT_FILE`、`HUB_TLS_KEY_FILE`、`HUB_CA_FILE` 设置为容器内路径；`AIVEOS_PUBLIC_ORIGIN` 使用 HTTPS。
- 独立 runner：开启 CA 文件只读挂载，设 `RUNNER_HUB_CA_FILE=/app/certs/ca.pem`。公网受信任证书场景不配置此变量。
- 局域网直接连接 Hub 容器时设 `HUB_BIND=0.0.0.0`；默认宿主机端口为 5900。
- `AIVEOS_HUB_TLS=on` 缺少证书/私钥、文件不可读、密钥不匹配时启动失败，不会自动退回明文连接。
- runner 加载错误 CA 或遇到证书不匹配时，日志输出 `connection_error:<错误码>` 并重连；不会打印 token。
