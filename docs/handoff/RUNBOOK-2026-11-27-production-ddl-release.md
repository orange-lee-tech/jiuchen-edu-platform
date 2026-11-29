# 现场执行清单｜2026-11-27｜生产 DDL + API 切流 + 小程序体验版上传

> **用途**：在 ECS 现场手动执行本次发布。agent 因 ECS SSH 认证失败无法代为执行，故输出本清单供现场照做。
> **代码状态**：`main` 已推送至 `67815dd`（含 codex 合并 + 身份解绑测试修复）。本地 API 368/368、admin、小程序、tools/testing 全部通过。
>
> **本清单不含任何 secret**。`DATABASE_URL` 等一律从 ECS 现有 env 文件读取，全程不要 `echo`/`cat` 任何 env 值。

## 0. 固定参数（先设置，后续命令引用）

| 项 | 值 |
|---|---|
| 候选 SHA（目标发布版本） | `67815dd6dbe825faa4f736fad7a964229e676900` |
| 当前生产 current（回滚锚点） | `ef59cfb6172bdc37e72659f869bed12619614422` |
| 上一版 previous | `cfb0f85c39b44b8a8a2726c26108e465da6f9a45` |
| ECS 主机 | `121.40.168.181` |
| API 内网地址 | `172.25.80.203:3100` |
| 服务名 | `jiuchen-api.service` |
| 生产 env 文件 | `/etc/jiuchen-api/production.env`（root:root 0600） |
| 部署基目录 | `/opt/jiuchen-api` |

## 红线（全程不可违反）

- 不修改/重启 Nginx Proxy Manager、Harbor、Portainer、Docker、官网 `jiuchenedu.com`、`:8088`、`:80`/`:443` 既有监听。
- API 只绑 `172.25.80.203:3100`，**不得**绑 80/443/8088。
- 只允许重启 `jiuchen-api.service`，其它 systemd 单元只读。
- 切流**只用** `/usr/local/sbin/jiuchen-promote`，不得手动改 `current`、不得绕过 READY/approved-release/健康回滚。
- 不打印任何 env 值、数据库密码、密钥。

---

## 阶段 A — 只读预检（无风险，先做）

SSH 登录 ECS 后执行（全部只读）：

```bash
echo "== current ==";  readlink /opt/jiuchen-api/current
echo "== previous =="; cat /opt/jiuchen-api/shared/previous-release 2>/dev/null
echo "== approved ==";  cat /etc/jiuchen-api/approved-release
echo "== releases ==";  ls -1 /opt/jiuchen-api/releases/
echo "== service ==";   systemctl is-active jiuchen-api.service
echo "== env file ==";  ls -l /etc/jiuchen-api/production.env
echo "== runtime.conf =="; ls -l /etc/jiuchen-api/runtime.conf
echo "== live ==";  curl -s -o /dev/null -w '%{http_code}\n' http://172.25.80.203:3100/health/live
echo "== ready =="; curl -s http://172.25.80.203:3100/health
```

**检查点**：`current` 指向 `releases/ef59cfb…`；服务 `active`；`/health/live` 返回 `200`；`/health` 返回 `database` 为 `ok`。
若任一项不符，**停止**，先排查现场，不要继续。

---

## 阶段 B — 本地打包候选归档（在你本地 Windows 执行）

打包脚本里硬编码的生产祖先基线是旧值 `8cc4bb85…`，需先对齐到当前生产 `ef59cfb`，否则 `changeFiles` 不准。

1. 编辑 `tools/release/package-isolated-api.mjs` 第 7 行：
   ```js
   const production='ef59cfb6172bdc37e72659f869bed12619614422'
   ```
2. 在仓库根目录执行（`services/api` 等依赖已装好）：
   ```powershell
   cd C:\Users\yulia\Documents\Trae-CN\default\jiuchen-edu-platform
   node tools/release/package-isolated-api.mjs . 67815dd6dbe825faa4f736fad7a964229e676900 .\_release_out
   ```
3. 预期输出 JSON 含 `"status":"REVIEW_ARTIFACT_ONLY_NOT_PRODUCTION_APPROVED"`，并生成：
   - `_release_out\jiuchen-api-67815dd…-readonly.tar.gz`
   - `_release_out\manifest.json`（内含归档 `sha256`，请记录）

> 说明：归档只含源码（`services/api` 等），**不含** `node_modules`/`dist`/`.env`/密钥；依赖与构建在 ECS 上完成。

### B 已执行回执（2026-11-27，本机 Windows 终端）

未改动受版本控制的打包脚本；改用临时副本（基线常量替换为 `ef59cfb…`）执行，仓库保持 clean。

| 项 | 值 |
|---|---|
| 归档绝对路径 | `C:\Users\yulia\Documents\Trae-CN\default\_release_out\jiuchen-api-67815dd6dbe825faa4f736fad7a964229e676900-readonly.tar.gz` |
| 归档 SHA-256 | `de3e7250732f66beb22f2bac2f7853ca24d7dc6c25022cb3ac342229406396bb` |
| 字节数 | 463500 |
| 文件数 | 267 |
| manifest 基线 | `ef59cfb6172bdc37e72659f869bed12619614422` |
| 私有 env / node_modules / dist | false / false / false |
| 状态 | `REVIEW_ARTIFACT_ONLY_NOT_PRODUCTION_APPROVED` |

---

## 阶段 C — 上传并在 ECS 构建候选 release

1. 上传归档到 ECS（用你现场可用的通道，例如 scp）：
   ```powershell
   scp .\_release_out\jiuchen-api-67815dd….tar.gz <你现场可用的账号>@121.40.168.181:/tmp/
   ```
2. 在 ECS 上解压为不可变 release 并构建：

   ```bash
   SHA=67815dd6dbe825faa4f736fad7a964229e676900
   BASE=/opt/jiuchen-api
   mkdir -p "$BASE/releases/$SHA"
   # 校验上传归档 sha256 与 manifest.json 中记录一致后再解压
   tar -xzf /tmp/jiuchen-api-$SHA-readonly.tar.gz -C "$BASE/releases/$SHA"
   echo "$SHA" > "$BASE/releases/$SHA/COMMIT_SHA"

   cd "$BASE/releases/$SHA/services/api"
   # 安装（含 dev，tsx/tsc 需要）；限制内存
   export NODE_OPTIONS=--max-old-space-size=192
   npm install --no-audit --no-fund
   npm run build          # 生成 dist/server.js
   npm test               # 期望 368/368
   ```

   **检查点**：`npm run build` 成功且存在 `dist/server.js`；`npm test` 全绿。

3. 设置属主与权限（promote 会强校验）：
   ```bash
   chown -R root:root "$BASE/releases/$SHA"
   find "$BASE/releases/$SHA" -xdev ! -type l \( -perm -0020 -o -perm -0002 \) -print
   # 上面应无输出（无 group/world 可写）
   ```

---

## 阶段 D — 生产 DDL（核心·高危·先只读核对再执行）

> 迁移脚本 `services/api/src/db/upgrade-personal-workspace.ts`，blob sha256 `4741148f…`，与演练版本逐字节一致，**幂等、纯加性**。已在真实备份隔离容器演练 PASS（56→56 表，8 张关键表行数不变）。
> 变更内容：`user_profiles` 加 `current_stage`/`current_stage_mode`；`student_plans` 加 `owner_user_id`+索引+外键、`student_id` 改可空；`schedule_imports.source_type` 枚举加 `'manual'`；从 `students` 回填 `user_profiles`。**向后兼容**，旧代码（current=ef59cfb）在 DDL 后、切流前仍可正常运行。

1. **只读核对现状**（在候选 release 内，用生产 env，不打印凭证）：
   ```bash
   SHA=67815dd6dbe825faa4f736fad7a964229e676900
   cd /opt/jiuchen-api/releases/$SHA/services/api
   set -a; . /etc/jiuchen-api/production.env; set +a
   node --input-type=module -e "import mysql from 'mysql2/promise'; const db=await mysql.createConnection(process.env.DATABASE_URL); const [r]=await db.query(\"SELECT TABLE_NAME,COLUMN_NAME,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND ((TABLE_NAME='user_profiles' AND COLUMN_NAME IN('current_stage','current_stage_mode')) OR (TABLE_NAME='student_plans' AND COLUMN_NAME IN('owner_user_id','student_id')) OR (TABLE_NAME='schedule_imports' AND COLUMN_NAME='source_type')) ORDER BY TABLE_NAME,COLUMN_NAME\"); console.table(r); await db.end();"
   ```
   记录哪些列缺失（决定本次会执行哪些 ALTER）。

2. **执行迁移（连续两次，第二次验证幂等）**：
   ```bash
   npm run db:upgrade:personal-workspace   # 第 1 次 → 期望 PERSONAL_WORKSPACE_UPGRADE_PASS
   npm run db:upgrade:personal-workspace   # 第 2 次 → 期望 PERSONAL_WORKSPACE_UPGRADE_PASS（幂等）
   ```
   若脚本报错退出码非 0，**停止**，不要重试蛮干，把报错（不含凭证）记录下来。

3. **只读验证新结构生效**：
   ```bash
   node --input-type=module -e "import mysql from 'mysql2/promise'; const db=await mysql.createConnection(process.env.DATABASE_URL); const [c]=await db.query(\"SELECT TABLE_NAME,COLUMN_NAME,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND ((TABLE_NAME='user_profiles' AND COLUMN_NAME IN('current_stage','current_stage_mode')) OR (TABLE_NAME='student_plans' AND COLUMN_NAME='owner_user_id')) ORDER BY TABLE_NAME\"); console.table(c); const [i]=await db.query(\"SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='student_plans' AND INDEX_NAME='student_plans_owner_stage_type_idx'\"); console.log('owner_idx', i.length); const [t]=await db.query('SHOW TABLES'); console.log('tables', t.length); await db.end();"
   ```
   **检查点**：`current_stage`/`current_stage_mode`/`owner_user_id` 均存在；`owner_idx` ≥ 1；表数仍为 56。

---

## 阶段 E — 切流（只用 jiuchen-promote）

1. 准备 READY 与 approved-release（两者必须同为候选 SHA）：
   ```bash
   SHA=67815dd6dbe825faa4f736fad7a964229e676900
   mkdir -p /opt/jiuchen-api/staging
   printf '%s\n' "$SHA" > /opt/jiuchen-api/staging/READY
   chown root:root /opt/jiuchen-api/staging/READY; chmod 600 /opt/jiuchen-api/staging/READY
   printf '%s\n' "$SHA" > /etc/jiuchen-api/approved-release
   chown root:root /etc/jiuchen-api/approved-release; chmod 600 /etc/jiuchen-api/approved-release
   ```
2. 执行切流（无参数；内部会校验权限、服务用户可读性、健康门）：
   ```bash
   /usr/local/sbin/jiuchen-promote
   ```
   **预期**：输出 `PROMOTE_OK active=67815dd… previous=ef59cfb…`。
   若健康门失败，脚本会**自动回滚**到 `ef59cfb` 并非零退出——按提示排查，不要手动改 `current`。

---

## 阶段 F — 切流后验证

```bash
readlink /opt/jiuchen-api/current                      # 应指向 releases/67815dd…
systemctl is-active jiuchen-api.service               # active
curl -s -o /dev/null -w '%{http_code}\n' http://172.25.80.203:3100/health/live   # 200
curl -s http://172.25.80.203:3100/health              # database: ok
curl -s -o /dev/null -w '%{http_code}\n' https://api.jiuchenedu.com/health/live    # 200（公网 HTTPS）
cat /opt/jiuchen-api/shared/previous-release          # 应为 ef59cfb…（回滚锚点）
```

---

## 阶段 G — 回滚预案（仅出问题时）

```bash
/usr/local/sbin/jiuchen-rollback
```
回滚后复核 `current` 指回 `ef59cfb`、`/health/live` 200、`/health` database ok。
> 注意：DDL 是纯加性，回滚代码不影响新 schema；如需回滚 schema 须单独评估，本清单不自动回滚 DDL。

---

## 阶段 H — 小程序体验版上传（微信开发者工具）

1. 用微信开发者工具导入项目根：`apps/miniprogram`（**含 `project.config.json`，`miniprogramRoot=miniprogram/`**），**不要**导入子目录 `apps/miniprogram/miniprogram`。
2. 确认用的是合并后的代码（本地 main/merge 分支工作树）。
3. 编译通过后「上传」为新体验版（版本号沿用 0.0.19 系列或按登记递增）。
4. 真机/体验版验收（开发版预览会禁用转发/朋友圈/复制链接，**分享功能必须用体验版扫码验收**）：
   - 四 Tab 导航正常
   - AI 评估不再 60s 超时（新超时 120s）
   - 原生分享可用（转发/朋友圈/复制链接）
   - 周课表修复生效
   - 个人工作台（账号/正式学员规划合并、解绑快照）
   - 课程事实/成长档案权限边界正确

---

## 验收通过后的备份演练

待真机验收全部通过后，再单独进行备份演练（不在本清单范围）。

## 执行记录（现场填写）

| 阶段 | 执行人 | 时间 | 结果 | 证据/输出 |
|---|---|---|---|---|
| A 预检 | 现场 root | 2026-11-27 | PASS | current=ef59cfb；previous=cfb0f85；active；env 0600；live 200；health database ok |
| B 打包 | 本机 | 2026-11-27 | PASS | sha256=de3e7250…；463500B；267 文件；基线 ef59cfb |
| C 构建 | 现场 root | 2026-11-27 | PASS | build 192MB 堆 OOM → 改 768MB 后 exit 0；npm test 368/368；DIST_OK |
| C 权限 | 现场 root | 2026-11-27 | PASS | chmod -R a+rX；SERVICE_USER_READ_OK / NODE_CHECK_OK；无组/其他可写 |
| D DDL | 现场 root | 2026-11-27 | PASS | upgrade×2 PASS；新增 3 列；student_id 可空；owner_idx 3 列；enum 含 manual；tables 56；8 表行数前后一致 |
| E 切流 | 现场 root | 2026-11-27 | PASS | RUNTIME_USER_GATE_PASS；PROMOTE_OK active=67815dd… previous=ef59cfb… |
| F 验证 | 现场 + 本机 | 2026-11-27 | PASS | current=releases/67815dd…；active；内网 live 200；health database ok；公网 HTTPS live 200；新路由 401、不存在路由 404 |
| H 上传验收 | | | PENDING | 体验版号= |
