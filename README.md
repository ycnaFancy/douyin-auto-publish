# douyin-auto-publish · 抖音创作者中心自动发布（CDP 直驱）

用纯 node 内置模块走 CDP 驱动一个**真实 Edge**，把本地视频自动上传到抖音创作者中心，填好标题、简介、4:3 横封面、3:4 竖封面、合集与集号，**默认停在发布按钮前由人确认**；用户在当轮明确说「发」时才点下去并核对结果。

不装任何依赖，不用 puppeteer，不碰你日常那个 Edge profile。

## 它解决的是什么

抖音创作者中心的上传页是一套 React + Ace 编辑器的 SPA，直接 `el.value = x` 写不进去，`execCommand` 也不认；封面上传藏在弹窗里，横竖两个槽位 className 完全一样；点封面块必须用页内合成 click，点弹窗里的「完成」必须用真鼠标 —— 反过来就「点了没反应」。

这个 skill 把这些都摸清并写成了判据：每一步都有「世界变了」的读回，不是「命令没报错」。封面成不成，用**像素指纹**说话（本地 png 与平台槽位缩略图各算 64 位 dHash，汉明距离 ≤ 8 才算同图），而不是「弹窗关了」「按钮亮了」「尺寸对了」这三种已被实测证伪的判据。

## 里面有什么

```
SKILL.md                      主文档：核心原则 + 七步流程 + 判据表 + 硬纪律
CHANGELOG.md                  版本与每次真机跑通的实测记录（含耗时）
references/
  flow.md                       完整调用层与页面实况（SKILL 只留骨架，细的在这）
  pitfalls.md                   20 个真踩过的坑，每条含症状 / 错误归因 / 真根因 / 判据
  bootstrap.md                  从零起浏览器：profile、cookie 搬运、扩展链历史
  session-and-timing.md         会话寿命与每个动作的实测耗时窗口
scripts/
  launch-edge.ps1               起独立 profile + CDP 9311 的 Edge，直开上传页
  template-publish.mjs          一体化模板：备场→上传→填表→封面→合集→机检→停手
  cdp.mjs                       唯一执行通道（读页/点击/注入/截图/revive）
  doctor.mjs                    环境体检（只读，登录态会给假阴性）
  cookies.mjs                   cookie 落盘 / 注入 / 监听
  gate.mjs                      单步命令闸门（cdp.mjs 依赖）
  bootstrap-browser.mjs         旧的扩展装载链（已停用，留作 cookie 搬运参考）
  bskdo.mjs                     bsk 命令行包装器（已停用，留作历史检索）
state/                        运行期状态，全部被 .gitignore 排除（见下）
```

`state/` 里三样东西都是**首跑自动生成、绝不入库**：

| 文件 | 是什么 | 大小 |
|---|---|---|
| `state/edge-profile/` | 本 skill 专用的 Edge 用户数据目录（含登录态、缓存、本地存储） | 约 1 GB |
| `state/cookies.json` | 从浏览器导出的 cookie 备份，含明文 `sessionid` / `sessionid_ss` / `sid_tt` | 约 23 KB |
| `state/gate.json` | 单步命令闸门的计数 | 几百字节 |

## 快速开始

前置：Windows + Microsoft Edge + Node.js 18+。抖音账号自己登录一次（这个仓库不带任何登录态）。

```powershell
# 1) 起浏览器（独立 profile，端口 9311，直接打开上传页）
powershell -ExecutionPolicy Bypass -File scripts\launch-edge.ps1 -Port 9311
# 输出：[edge] CDP 就绪 Edg/xxx

# 2) 体检（doctor 的登录态那行会给假阴性，忽略它，看下一句）
node scripts\doctor.mjs
node scripts\cdp.mjs page        # 能读到内容管理页正文与作品数 = 登录态有效
```

第一次跑会弹出抖音的扫码/短信登录，**人工登录一次**即可；登录态留在 `state/edge-profile/` 里，之后不再需要扫码。

然后：

```powershell
# 3) 把模板复制到工作区，改 7 个常量再跑
copy scripts\template-publish.mjs .tmp\publish.mjs
# 编辑 .tmp\publish.mjs 顶部的 VIDEO / TITLE / DESC / C43 / C34 / COLLECT / PUBLISH
node .tmp\publish.mjs
```

七个常量的意思：

| 常量 | 填什么 |
|---|---|
| `VIDEO` | 视频绝对路径 |
| `TITLE` | 标题文本文件的路径（读第一行），或直接写字符串 |
| `DESC` | 简介文件路径或字符串；空行会被 Ace 折叠，脚本自动用 U+00A0 占位 |
| `C43` | 4:3 横封面 png（必填） |
| `C34` | 3:4 竖封面 png；没有就 `null`，脚本跳过 |
| `COLLECT` | 合集名关键字；不要合集就 `null` |
| `PUBLISH` | `false` = 停在发布按钮前（默认）；用户当轮明确说「发」才改 `true` |

## 七步与判据

| 步骤 | 判据 | 退出码 |
|---|---|---|
| 备场 | `titleLen===0 && descLines===0 && slotImg===0 && !hasCheck`；脏页自动开新页 + 关旧页 + 放弃草稿后复核 | 20 |
| 上传 | URL 含 `/content/post/video`（轮询 8s） | 4 / 5 |
| 标题 | 回读 `value` === 期望（超 30 字按平台截断值），稳定 300ms | 6 |
| 简介 | innerText 去零宽后逐行长度数组 === 期望，字面换行计数 0 | 7 |
| 收浮层 | 话题联想面板 `offsetParent === null` | 8 |
| 横封面 | 槽位 `nw/nh > 1.2` **且 dHash 距离 ≤ 8** | 9–13 |
| 竖封面 | 槽位 `nw/nh < 0.85` **且 dHash 距离 ≤ 8** | 9–13 |
| 完成之后 | `location.href` 仍含 `/content/post/video` | 13 |
| 合集 | 下拉选项含合集名，选中后回读一致 | 15 / 16 |
| 机检 | 无「低质 / 异常 / 失败」（须排除否定式「暂未发现…低质…」）；读到任一结论才判，最多等 24s | 17 |
| 可发布 | 发布按钮存在、可见、`disabled=false`（先 scrollIntoView） | 18 |
| 已发布（仅 `PUBLISH=true`） | URL 变 `/content/manage?enter_from=publish` | 19 |

退出码全表：3 连不上浏览器 / 4 无文件输入 / 5 未跳编辑页 / 6 标题不符 / 7 简介不符 / 8 浮层未收 / 9 封面弹窗未就绪 / 10 注入失败 / 11 画布空白 / 12 完成不可点 / 13 缩略图不符 / 14 弹窗清不掉 / 15 无合集 / 16 未选中 / 17 机检异常 / 18 发布按钮不可点 / 19 未跳转 / 20 备场失败。

## 三条最容易踩回去的坑

1. **页面必须 visible。** `document.hidden === true`（Edge 窗口不在前台时就是这样，即便没最小化）时，`Input.dispatchMouseEvent` 全部被丢弃，但每次调用都返回 success。表现是「点了没反应」，和「选择器不对」长得一样。`connect()` 里已经内置 `Page.setWebLifecycleState` + `Emulation.setFocusEmulationEnabled`，别绕开它另写连接。
2. **不要在旧编辑页上修补，换页。** 封面组件是 SPA 单例，走完一次提交流程就死（DOM 正常、点击永不开弹窗）。模板的备场步已经自动换页；真要调试旧页用 `DOUYIN_NO_PREP=1`。
3. **点块用合成 click，点「完成」用真鼠标。** 块中心被装饰层盖住，真鼠标点不动；弹窗里反过来，合成 click 不被 React 认。

更细的 20 个坑在 `references/pitfalls.md`，每条都有「症状 / 错误归因 / 真根因 / 决定性判据」。

## 硬纪律

- **不点发布**，除非用户在**当轮消息**里明确要求。历史对话里的「以后都自动发」不算。
- **不用用户日常的 Edge profile**。只用 `state/edge-profile/`；不关用户窗口、不拷用户 cookies。
- 封面点下去之前必须过两道门：话题浮层已收（`offsetParent === null`）、横竖两块中心 `cx` 不同。任一不过就停手。

## 隐私

仓库里**没有任何登录态**。

- 不带 `state/edge-profile/`（约 1 GB，里面有 cookie、缓存、localStorage）
- 不带 `state/cookies.json`（78 条会话凭据）
- CI 每跑一次都会检查这两项有没有被 `git add -f` 带上来，带了就 fail

所有 cookie 都只在本机运行期产生、由 `scripts/cookies.mjs` 落盘到被忽略的 `state/cookies.json`。

## CI

`.github/workflows/check.yml` 做三件不需要登录态的事：`scripts/*.mjs` 全部过 `node --check`、`launch-edge.ps1` 过 PowerShell Parser、确认 `state/edge-profile` 与 `state/cookies.json` 没进仓库。

真机跑一遍需要登录态，CI 里做不了 —— 所以**每次改动都应在本地完整干跑一次**（`PUBLISH=false`），看退出码是不是 0、封面 dHash 距离是不是 ≤ 8。

## License

MIT。见 [LICENSE](LICENSE)。
