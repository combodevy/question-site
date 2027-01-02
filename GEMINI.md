# Project Operating Guidelines: question-site

> 本文件供本仓库内所有开发会话自动加载，**严禁在本文件或仓库内写入任何密码、密钥或 Token**。

## 1. 当前架构与生产环境（Monorepo v3）
- **本地代码目录**: `C:\Users\22636\.gemini\antigravity\scratch\question-site`
- **GitHub 远端**: `https://github.com/combodevy/question-site.git`（主分支 `main`）
- **Monorepo 结构**:
  - `packages/shared`: 共享 Zod 契约、SM-2 / FSRS 调度算法、填空判分与题型规范化
  - `apps/api`: Node 22 + TypeScript + Hono + Drizzle ORM + `better-sqlite3`（esbuild 打包至 `apps/api/dist/server.mjs`）
  - `apps/web`: React 19 + TypeScript + Vite 6 + Tailwind CSS + Dexie (IndexedDB 离线优先) + Workbox PWA（3 入口：`index.html` 主站、`lab.html` 科学精练、`admin.html` 管理后台）
- **独立生产服务器**:
  - 服务器 IP: `47.111.142.133`（Ubuntu 24.04 LTS，用户 `root`，认证凭据见用户全局规则）
  - 线上域名: `https://quiz.devy.cc.cd`（及同源别名 `https://quiz.combodevy.cv`）
  - 网页标题: `Question Bank` / `精练模式 - Question Bank` / `管理控制台 - Question Bank`
  - 服务器路径:
    - 代码目录: `/opt/question-site/app`
    - SQLite 数据库: `/opt/question-site/data/app.db`
    - 前端原子发布软链: `/opt/question-site/current -> /opt/question-site/releases/<commit_sha>`
    - 用户上传题目图片（方案 A）: `/opt/question-site/shared/media/u/<16hex-user-bucket>/<32hex-sha256>.<ext>`
    - 备份目录: `/opt/question-site/backups/`
    - 运维脚本与服务: `/opt/question-site/manage.sh`（systemd: `question-site-api.service`，监听 `127.0.0.1:8787`）
  - Nginx 关键路由（`/etc/nginx/snippets/question-site-common.conf`）:
    - `/api/` -> `127.0.0.1:8787`（含合并后的 `/api/admin/server-ops` 与 `/api/media/upload`）
    - `location ~ "^/media/u/[0-9a-f]{16}/[0-9a-f]{32}\.(?:png|jpg|webp|gif)$"` -> 直接从 `/opt/question-site/shared` 静态输出，1 年不可变缓存；其余 `/media/u/` 返回 `404`
    - `/admin.html` 与 `/api/admin` 仅允许中国大陆 IP（`$admin_allowed`）

---

## 2. 产品红线与 UI/UX 铁律（必须严格遵守）

1. **站内绝不集成 AI**：
   - 平台自身不调用任何 AI 模型；导入中心左下角仅保留单个 **「复制提示词」** 按钮，供用户复制到自己的外部 AI（ChatGPT / Claude / Gemini / Kimi / DeepSeek 等）把原题一条龙整理为 `.zip` 图文包（`questions.json` + `images/`）、`.docx` Word、`.html`、`.json` 或 `.md`。
2. **图片方案 A（不设独立图库页）**：
   - 题目配图通过 `POST /api/media/upload`（登录鉴权、魔数校验仅放行 PNG/JPEG/WebP/GIF、5MB 上限、SHA-256 内容寻址去重、单账号 2000 张 / 200MB 上限）直接存本服务器 `/media/u/...`，同时兼容外部 `https://` 链接；
   - 导入 `.zip` / `.docx` / `.html` / 内联 Base64 / AI 矢量 SVG（前端安全净化并 2× 光栅化为 PNG）时自动上传并改写为 `/media/u/...`，**严禁将原始 Base64 写入 IndexedDB 或 SQLite**；
   - 题干、选项、问答题参考答案、解析、阅读短文均通过 `<MediaContent>` 渲染并支持点击放大；未写占位符的配图经 `getUnreferencedMedia` 自动兜底显示在题干下方，解析专用图绝不在作答前泄露。
3. **文案克制、专业、无废话**：
   - 杜绝口语化表达（如“随机来 20 题”、“保持手感”）、营销/引导长段，也**不要在界面上向用户解释底层算法**（如“SM-2 间隔记忆调度”、抽题加权说明等）。
   - **严禁在前端/共享源码中出现禁用字符**：`·`、`「`、`」`、`『`、`』`、`研习书桌`、`Study Atelier`、`按遗忘临界时间`（由 `apps/web/tests/no-forbidden-symbols.test.ts` 强制拦截）。
4. **交互与组件铁律**：
   - **所有下拉框必须带记忆功能**（通过 `readSelectMemory` / `writeSelectMemory` 且与科目相关的键名必须按 `user.id` 隔离）。
   - **严禁使用原生 `<datalist>`**（Chrome 预填值会锁死下拉展开）；可编辑下拉统一使用 `ComboSelect`，纯选择统一使用 `CustomSelect`（Portal `z-[80]` + 移动端底部磨砂抽屉），`ToastHost` 保持 `z-[90]`。
   - 判断题正误符号统一使用手绘矢量 `<TrueFalseMark />`（不用 Unicode `✗`/`✓`/`√`/`×`），题库列表直接展示 `[矢量图标] 正确 / 错误`（不带“答案”前缀）。
   - 吸顶章节栏与底部浮动操作栏保持 iOS 磨砂玻璃风格，数字变化沿用 `<RollingNumber />` 老虎机式垂直动态模糊滚动动画。
   - 抽题引擎统一使用 `apps/web/src/lib/sampler.ts`（`crypto.getRandomValues` 真随机 + 温和错题权重上限 `2.25x` + ID 与规范化内容双重去重 + 末尾无偏洗牌）。
5. **PWA 与安全护栏**：
   - `admin.html` 与 `assets/admin-*` 必须保持排除在 Workbox precache 之外（由 `apps/web/tests/pwa-config.test.ts` 强制校验）；
   - `/media/u/` 配置 Workbox `CacheFirst` 缓存（`qs-user-media`）；
   - 异步改判/同步回调必须校验会话与用户身份（防串号与旧回调覆盖新答案）。

---

## 3. 交付、部署与一键回滚工作流

每次修改 `question-site` 代码后，**必须严格按顺序执行**：

1. **创建回滚基线标签**：
   ```bash
   git tag -f backup-pre-<short-name> HEAD
   ```
2. **运行全量校验（类型检查 + API/Web 构建 + 全部单测 + i18n/DOM/keys 契约 + 冒烟测试）**：
   ```bash
   npm run test:full
   ```
3. **提交并推送 GitHub（含回滚标签）**：
   ```bash
   git add <files>
   git commit -m "<type>: <summary>"
   git push origin main
   git push -f origin backup-pre-<short-name>
   ```
4. **同步部署生产服务器并验收**：
   - 本地固定运维脚本：`C:\Users\22636\.gemini\antigravity\scratch\question-site-ops\deploy_release.py`
   - 用法：`python "C:\Users\22636\.gemini\antigravity\scratch\question-site-ops\deploy_release.py" <NEW_HEAD_SHA> backup-pre-<short-name>`
   - 该脚本自动完成：本地打包 bundle/dist、SFTP 上传、VPS 备份 `app.db` 与旧 `api/dist`、打服务器端回滚标签、原子切换 `/opt/question-site/current`、重启 `question-site-api.service`、校验并 reload Nginx、以及全路由 `200`/`401`/`404` + `/sw.js` + `/media/u/` 线上验收。
5. **秒级回滚**：
   - 若用户要求回退：本地与 GitHub `reset` 至目标 `backup-pre-*` 标签，服务器端切换 `/opt/question-site/current` 指向旧 release 目录并还原 `api_dist` / 重启服务即可秒级恢复。
