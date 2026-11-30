# RUNBOOK — 2026-11-30 存储与 OCR 迁移发布（无 DDL）

> 目标：把线上从 `67815dd…`（CloudBase 存储 + 腾讯 OCR）切到 `eef3c39…`（阿里云 OSS + 文档智能）。
> 本版本**没有数据库变更**，不含迁移脚本，回滚只需切回上一个 release。
> 切流只能走 `/usr/local/sbin/jiuchen-promote`，它会强校验所有权、服务用户可读性、健康门。

| 项 | 值 |
|---|---|
| 候选 SHA | `eef3c39104370ba60f0e2109afedac3a505207f5` |
| 归档文件 | `_release_out/jiuchen-api-eef3c39104370ba60f0e2109afedac3a505207f5-readonly.tar.gz` |
| 归档 sha256 | `81abe95cc42ecf5cc31c526267bf8a76b59c13851b5cf3b0d38092d793e78902` |
| 归档大小 | 469841 字节，270 文件 |
| 新增运行时依赖 | `@alicloud/docmind-api20220711` |
| 新增环境变量 | 无（复用 `OSS_*`，可选 `DOCMIND_ENDPOINT` / `DOCMIND_TIMEOUT_MS`） |

---

## 阶段 0 — 预检（只读）

```bash
SHA=eef3c39104370ba60f0e2109afedac3a505207f5
BASE=/opt/jiuchen-api

echo "== 当前 release =="; readlink -f "$BASE/current"; cat "$BASE/shared/previous-release" 2>/dev/null
echo "== 服务状态 =="; systemctl is-active jiuchen-api.service
echo "== 运行时 node 版本（必须 >= 18，代码使用内置 fetch） =="; "$BASE/runtime/node/bin/node" -v
echo "== 磁盘 =="; df -h /opt
echo "== env 键名（不打印值） =="; grep -oE '^(OSS|DOCMIND)_[A-Z_]+=' /etc/jiuchen-api/production.env
echo "== env 权限 =="; stat -c '%U:%G %a' /etc/jiuchen-api/production.env
```

**检查点**
- node 版本 ≥ 18（低于 18 立即停止，`fetch` 不可用会直接崩）
- `OSS_REGION / OSS_BUCKET / OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET / OSS_PUBLIC_BASE_URL` 五项齐全
- env 属主 root:root、权限 600
- 根分区剩余 ≥ 2GB（构建期需要）

---

## 阶段 A — 上传归档（本地执行）

```powershell
scp .\_release_out\jiuchen-api-eef3c39104370ba60f0e2109afedac3a505207f5-readonly.tar.gz <账号>@121.40.168.181:/tmp/
```

上传后在 ECS 上校验，**哈希不一致立即停止**：

```bash
sha256sum /tmp/jiuchen-api-eef3c39104370ba60f0e2109afedac3a505207f5-readonly.tar.gz
# 期望 81abe95cc42ecf5cc31c526267bf8a76b59c13851b5cf3b0d38092d793e78902
```

---

## 阶段 B — 解压为不可变 release 并构建

```bash
SHA=eef3c39104370ba60f0e2109afedac3a505207f5
BASE=/opt/jiuchen-api
[ -d "$BASE/releases/$SHA" ] && echo "目标目录已存在，先确认不是半成品再继续" && exit 1

mkdir -p "$BASE/releases/$SHA"
tar -xzf /tmp/jiuchen-api-$SHA-readonly.tar.gz -C "$BASE/releases/$SHA"
echo "$SHA" > "$BASE/releases/$SHA/COMMIT_SHA"

cd "$BASE/releases/$SHA/services/api"
export NODE_OPTIONS=--max-old-space-size=768
npm install --no-audit --no-fund
npm run build
npm test 2>&1 | tail -n 12
```

**检查点**
- `npm run build` 退出码 0，`dist/server.js` 存在
- `npm test` 输出 `tests 372 / pass 372 / fail 0`
- 若 build 因内存失败，确认 `NODE_OPTIONS` 已生效（历史经验：192MB 会 OOM）

然后收紧属主与权限（promote 会强校验）：

```bash
# 必须同时做 chmod：root shell 的 umask 通常是 027，
# tar 解压会得到 750/640，服务用户 jiuchen-api 将无法读取。
# 现网历史基线为 目录 755 / 文件 644 / root:root，此处按基线还原。
chmod -R a+rX "$BASE/releases/$SHA"
chown -R root:root "$BASE/releases/$SHA"
find "$BASE/releases/$SHA" -xdev ! -type l \( -perm -0020 -o -perm -0002 \) -print
# 应无任何输出
```

---

## 阶段 C — 服务用户可读性自检（promote 前置条件，提前人工确认）

> 若阶段 B 漏了 `chmod -R a+rX`，这里会表现为 `node --check` 报 `Cannot find module`，实际原因是目录不可穿越，而非文件缺失。

```bash
SHA=eef3c39104370ba60f0e2109afedac3a505207f5
TARGET=/opt/jiuchen-api/releases/$SHA
runuser -u jiuchen-api -- test -r "$TARGET/services/api/dist/server.js" && echo READ_OK
runuser -u jiuchen-api -- /opt/jiuchen-api/runtime/node/bin/node --check "$TARGET/services/api/dist/server.js" && echo SYNTAX_OK
```

---

## 阶段 D — 切流

```bash
SHA=eef3c39104370ba60f0e2109afedac3a505207f5
mkdir -p /opt/jiuchen-api/staging
printf '%s\n' "$SHA" > /opt/jiuchen-api/staging/READY
chown root:root /opt/jiuchen-api/staging/READY; chmod 600 /opt/jiuchen-api/staging/READY
printf '%s\n' "$SHA" > /etc/jiuchen-api/approved-release
chown root:root /etc/jiuchen-api/approved-release; chmod 600 /etc/jiuchen-api/approved-release

/usr/local/sbin/jiuchen-promote
```

**检查点**：命令自行完成健康校验；失败会自动切回旧 release 并报错。

---

## 阶段 E — 切后验证（只读）

```bash
echo "== current =="; readlink -f /opt/jiuchen-api/current
echo "== 服务 =="; systemctl is-active jiuchen-api.service
echo "== 存活 =="; curl -fsS --max-time 5 http://127.0.0.1:3100/health/live
echo "== 配置健康（关键：ossConfigured 必须为 true） =="
curl -fsS --max-time 10 http://127.0.0.1:3100/health/config
echo
echo "== 近期错误日志（不应出现 OSS_/docmind/cloudbase 相关报错） =="
journalctl -u jiuchen-api.service --since "-5min" --no-pager | grep -iE "error|oss|docmind|cloudbase" | tail -n 20 || echo "无匹配"
```

**检查点**
- `current` 指向 `eef3c39…`
- `/health/live` 返回正常
- `/health/config` 中 `ossConfigured: true`
- 日志无 `cloudbase` 初始化告警（新版应不再依赖它）

---

## 阶段 F — 回滚（任一检查点失败时）

```bash
PREV=$(tr -d '[:space:]' < /opt/jiuchen-api/shared/previous-release)
echo "回滚目标：$PREV"
[ -d "/opt/jiuchen-api/releases/$PREV" ] || { echo "上一 release 目录不存在，停止"; exit 1; }

printf '%s\n' "$PREV" > /opt/jiuchen-api/staging/READY
printf '%s\n' "$PREV" > /etc/jiuchen-api/approved-release
/usr/local/sbin/jiuchen-promote
curl -fsS --max-time 5 http://127.0.0.1:3100/health/live && echo ROLLBACK_OK
```

> 旧代码仍依赖 `CLOUDBASE_*` 环境变量，所以**本次不要去删这些变量**。清理属于下一阶段，必须等真机验收通过。

---

## 阶段 G — 小程序体验版重传与真机验收

为什么必须重传：fileID 由 `cloud://` 改为 `oss://<bucket>/<key>`，旧体验版调新接口会被拒。

1. 微信开发者工具打开 `apps/miniprogram`（必须是含 `project.config.json` 的根目录），版本号在 0.0.20 基础上前置或自增（如 0.0.21），上传体验版
2. 真机逐项验收：

| # | 项目 | 判定标准 |
|---|---|---|
| 1 | 课表导入（重点） | 选图/表格 → 上传成功 → 解析出课程，无 4xx/5xx |
| 2 | 评估材料导入（重点） | PDF/图片上传 → 返回预填结果，`parser` 为文档智能解析，无明显内容错位 |
| 3 | 原生分享 | 封面为新图，卡片标题与描述正常 |
| 4 | 四 Tab 导航 | 切换无白屏 |
| 5 | AI 评估 | 正常返回（长尾可能 60–90s，超时阈值 240s） |
| 6 | 权限边界 | 非本人课程事实/成长档案不可见 |

任一项失败：先看 `/health/config` 与 `journalctl`，必要时按阶段 F 回滚，**不要在生产上反复试**。

---

## 发布后记录

| 项 | 期望值 |
|---|---|
| 活跃 release | `eef3c39104370ba60f0e2109afedac3a505207f5` |
| 回滚目标 | `/opt/jiuchen-api/shared/previous-release` 中的 SHA |
| 未完成项 | 阶段四清理（CloudRun/CynosDB/静态托管、`@cloudbase/node-sdk`、`CLOUDBASE_*`/`TENCENTCLOUD_*`） |
| 风险 | `docmind:*` 权限绑在 MCP 账号上，后续拆分独立 API 账号 |
