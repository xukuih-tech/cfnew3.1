# CFnew 4.0.0 — Home Broadband Chain

这是全新整理的 Cloudflare Worker 测试版。连接路径为：

`客户端 → Cloudflare Worker (VLESS over WebSocket/TLS) → 指定 SOCKS5 住宅代理 → 目标网站`

Worker 不会自行产生住宅 IP。必须提供一个真实可用、允许远程连接的住宅 SOCKS5 出口。

## 部署

本项目使用 Wrangler Worker 部署，不是 Pages 静态站点。

1. 在 Cloudflare 创建 Worker，或从 GitHub 连接本仓库。
2. 构建/部署命令：`npm install && npx wrangler deploy`。
3. 不需要设置静态资源目录，也不需要 Pages 的 `dist`。
4. 在 Worker 设置中添加环境变量：
   - `UUID`：自定义 UUID。
   - `HOME_PROXY`：住宅 SOCKS5 地址，例如 `socks5://用户名:密码@住宅代理域名:1080`；无认证格式为 `socks5://住宅代理域名:1080`。
   - `WS_PATH`：可选，默认 `/ws`。
5. 保存后部署。

## 测试地址

- `/health`：检查 Worker 是否部署成功及必要变量是否存在（不会显示代理密码）。
- `/sub`：Base64 编码的 VLESS 订阅。
- `/clash`：Clash Meta/Mihomo YAML。
- `/ws`：VLESS WebSocket 入口。

## 当前测试版范围

- VLESS over WebSocket + TLS。
- 通过 SOCKS5（支持用户名/密码）连接住宅出口。
- VLESS 链接订阅、Clash/Mihomo 基础配置、健康检查。
- 当前仅支持 TCP；暂不包含旧版图形管理面板、KV 动态配置、Trojan、XHTTP、优选 IP 自动测速/定时任务和多语言界面。
- 不配置住宅 SOCKS5 时不会回落直连，避免意外从 Cloudflare 机房 IP 出口。

## 注意

不要把 `UUID`、`HOME_PROXY` 密码提交到 GitHub。请只在 Cloudflare Worker 的 Variables and Secrets 中设置。建议将 `HOME_PROXY` 作为 Secret 保存。
