// CFnew 4.0 - Home Broadband Chain
// Cloudflare Worker -> SOCKS5 residential egress -> destination
import { connect } from "cloudflare:sockets";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
function uuidBytes(value) {
  const hex = String(value || "").replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return Uint8Array.from(hex.match(/.{2}/g), x => parseInt(x, 16));
}
function bytesEqual(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
function concat(...parts) {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}
function parseProxy(value) {
  if (!value) throw new Error("缺少 HOME_PROXY：请设置可用的住宅 SOCKS5 代理");
  const u = new URL(value.includes("://") ? value : "socks5://" + value);
  if (!["socks5:", "socks:"].includes(u.protocol)) throw new Error("HOME_PROXY 目前只支持 socks5://");
  const port = Number(u.port || 1080);
  if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("HOME_PROXY 地址或端口无效");
  return {
    hostname: u.hostname,
    port,
    username: decodeURIComponent(u.username || ""),
    password: decodeURIComponent(u.password || "")
  };
}
function parseVless(data, expectedUuid) {
  if (data.length < 24) throw new Error("VLESS 请求头不完整");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (!bytesEqual(data.slice(1, 17), expectedUuid)) throw new Error("UUID 不正确");
  const addonLength = data[17];
  let p = 18 + addonLength;
  if (data.length < p + 4) throw new Error("VLESS 请求头不完整");
  const command = data[p++];
  if (command !== 1) throw new Error("当前版本只支持 TCP");
  const port = view.getUint16(p); p += 2;
  const atyp = data[p++];
  let host;
  if (atyp === 1) {
    if (data.length < p + 4) throw new Error("IPv4 地址不完整");
    host = [...data.slice(p, p + 4)].join(".");
    p += 4;
  } else if (atyp === 2) {
    const n = data[p++];
    if (data.length < p + n) throw new Error("域名地址不完整");
    host = decoder.decode(data.slice(p, p + n));
    p += n;
  } else if (atyp === 3) {
    if (data.length < p + 16) throw new Error("IPv6 地址不完整");
    const a = [];
    for (let i = 0; i < 16; i += 2) a.push(((data[p + i] << 8) | data[p + i + 1]).toString(16));
    host = a.join(":");
    p += 16;
  } else throw new Error("不支持的目标地址类型");
  if (!host || !port) throw new Error("目标地址无效");
  return { host, port, payload: data.slice(p), version: data[0] };
}
function encodeSocksAddress(host) {
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) return concat(Uint8Array.of(1), Uint8Array.from(host.split(".").map(Number)));
  if (host.includes(":")) {
    const groups = host.split(":");
    if (groups.length === 8 && groups.every(x => /^[0-9a-f]{1,4}$/i.test(x))) {
      const b = new Uint8Array(16);
      groups.forEach((x, i) => { const n = parseInt(x, 16); b[i * 2] = n >> 8; b[i * 2 + 1] = n & 255; });
      return concat(Uint8Array.of(4), b);
    }
  }
  const name = encoder.encode(host);
  if (name.length > 255) throw new Error("目标域名过长");
  return concat(Uint8Array.of(3, name.length), name);
}
async function socks5Connect(proxy, targetHost, targetPort) {
  const socket = connect({ hostname: proxy.hostname, port: proxy.port });
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  let buffered = new Uint8Array(0);
  async function readExact(n) {
    while (buffered.length < n) {
      const { value, done } = await reader.read();
      if (done) throw new Error("住宅 SOCKS5 提前关闭连接");
      buffered = concat(buffered, value);
    }
    const out = buffered.slice(0, n);
    buffered = buffered.slice(n);
    return out;
  }
  try {
    const auth = proxy.username || proxy.password;
    await writer.write(auth ? Uint8Array.of(5, 1, 2) : Uint8Array.of(5, 1, 0));
    const method = await readExact(2);
    if (method[0] !== 5 || method[1] === 255) throw new Error("住宅 SOCKS5 不接受认证方式");
    if (method[1] === 2) {
      const u = encoder.encode(proxy.username), p = encoder.encode(proxy.password);
      if (!u.length || u.length > 255 || p.length > 255) throw new Error("SOCKS5 用户名或密码长度无效");
      await writer.write(concat(Uint8Array.of(1, u.length), u, Uint8Array.of(p.length), p));
      const result = await readExact(2);
      if (result[0] !== 1 || result[1] !== 0) throw new Error("住宅 SOCKS5 用户名或密码错误");
    } else if (method[1] !== 0) throw new Error("住宅 SOCKS5 返回了不支持的认证方式");
    const address = encodeSocksAddress(targetHost);
    await writer.write(concat(Uint8Array.of(5, 1, 0), address, Uint8Array.of(targetPort >> 8, targetPort & 255)));
    const head = await readExact(4);
    if (head[0] !== 5 || head[1] !== 0) throw new Error("住宅 SOCKS5 连接目标失败，状态码：" + head[1]);
    const tailLength = head[3] === 1 ? 6 : head[3] === 4 ? 18 : head[3] === 3 ? 1 : 0;
    if (!tailLength) throw new Error("住宅 SOCKS5 返回了未知地址类型");
    const tail = await readExact(tailLength);
    if (head[3] === 3) await readExact(tail[0] + 2);
    return {
      readable: reader,
      writable: writer,
      socket,
      buffered
    };
  } catch (error) {
    try { await writer.close(); } catch {}
    try { reader.releaseLock(); } catch {}
    try { socket.close(); } catch {}
    throw error;
  }
}
function makeVlessLink(request, env) {
  const host = new URL(request.url).host;
  const id = env.UUID;
  const path = encodeURIComponent(env.WS_PATH || "/ws");
  return `vless://${id}@${host}:443?encryption=none&security=tls&sni=${host}&type=ws&host=${host}&path=${path}#CFnew-Home-Chain`;
}
function clashConfig(request, env) {
  const host = new URL(request.url).host;
  const id = env.UUID;
  const path = env.WS_PATH || "/ws";
  return `mixed-port: 7890
allow-lan: false
mode: rule
log-level: warning
proxies:
  - name: CFnew-住宅出口
    type: vless
    server: ${host}
    port: 443
    uuid: ${id}
    network: ws
    tls: true
    servername: ${host}
    ws-opts:
      path: "${path}"
      headers:
        Host: ${host}
proxy-groups:
  - name: 节点选择
    type: select
    proxies:
      - CFnew-住宅出口
      - DIRECT
rules:
  - MATCH,节点选择
`;
}
async function handleWebSocket(request, env) {
  const pair = new WebSocketPair();
  const client = pair[0], server = pair[1];
  server.accept();
  const expectedUuid = uuidBytes(env.UUID);
  if (!expectedUuid) {
    server.close(1011, "请在 Worker 环境变量中设置有效 UUID");
    return new Response(null, { status: 101, webSocket: client });
  }
  let upstream = null;
  let writeQueue = Promise.resolve();
  let initialized = false;
  let closed = false;
  const closeAll = () => {
    if (closed) return;
    closed = true;
    try { upstream?.socket.close(); } catch {}
    try { server.close(); } catch {}
  };
  server.addEventListener("message", event => {
    writeQueue = writeQueue.then(async () => {
      if (closed) return;
      const chunk = typeof event.data === "string" ? encoder.encode(event.data) : new Uint8Array(event.data);
      if (!initialized) {
        const req = parseVless(chunk, expectedUuid);
        const proxy = parseProxy(env.HOME_PROXY);
        upstream = await socks5Connect(proxy, req.host, req.port);
        initialized = true;
        server.send(Uint8Array.of(req.version, 0));
        if (upstream.buffered.length) server.send(upstream.buffered);
        if (req.payload.length) await upstream.writable.write(req.payload);
        (async () => {
          try {
            while (!closed) {
              const { value, done } = await upstream.readable.read();
              if (done) break;
              if (value?.length) server.send(value);
            }
          } catch {}
          closeAll();
        })();
      } else if (upstream) {
        await upstream.writable.write(chunk);
      }
    }).catch(() => closeAll());
  });
  server.addEventListener("close", closeAll);
  server.addEventListener("error", closeAll);
  return new Response(null, { status: 101, webSocket: client });
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const wsPath = env.WS_PATH || "/ws";
    if (request.headers.get("Upgrade") === "websocket" && url.pathname === wsPath) {
      return handleWebSocket(request, env);
    }
    if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    if (url.pathname === "/health") {
      return json({ ok: true, version: "4.0.0", homeProxyConfigured: Boolean(env.HOME_PROXY), uuidConfigured: Boolean(uuidBytes(env.UUID)) });
    }
    if (!uuidBytes(env.UUID)) return new Response("请先设置 Worker 环境变量 UUID", { status: 503 });
    if (url.pathname === "/" || url.pathname === "/info") {
      return new Response(`CFnew 4.0.0 - Home Broadband Chain\n\n住宅出口代理：${env.HOME_PROXY ? "已配置" : "未配置"}\nVLESS 订阅：/sub\nClash 配置：/clash\n健康检查：/health\n\n请设置 UUID、HOME_PROXY，并将 WS_PATH（可选）设为 /ws。\n`, {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
      });
    }
    if (url.pathname === "/sub" || url.pathname === "/vless" || url.pathname === "/" + env.UUID) {
      const link = makeVlessLink(request, env);
      return new Response(btoa(link), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    }
    if (url.pathname === "/clash") {
      return new Response(clashConfig(request, env), { headers: { "content-type": "text/yaml; charset=utf-8", "cache-control": "no-store" } });
    }
    return new Response("Not Found", { status: 404 });
  }
};
