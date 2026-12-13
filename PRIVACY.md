# 隐私说明

这个 skill 会在你本机产生登录态，但**仓库里不含任何登录态**。

## 会产生什么

| 位置 | 内容 | 为什么有 |
|---|---|---|
| `state/edge-profile/` | Edge 用户数据目录：cookie、缓存、localStorage、IndexedDB。约 1 GB | 独立 profile 让登录态不被你日常浏览器清掉，也让本 skill 碰不到你日常浏览数据 |
| `state/cookies.json` | 从该 profile 导出的 cookie（`scripts/cookies.mjs dump`）。约 78 条，含 `sessionid`、`sessionid_ss`、`sid_tt`、`uid_tt`、`csrf_session_id` | 浏览器假死重建 profile 时不用重新扫码 |
| `state/gate.json` | 单步命令闸门的计数与时间戳 | 防止脚本在一轮里无节制连点 |

三者的父目录 `state/` 在 `.gitignore` 里整片排除，CI 还会额外断言它们没被 `git add -f` 带上来。

## 数据去哪了

**只在你本机与抖音服务器之间。** 这个 skill 没有任何自建后端、没有遥测、没有把内容发到第三个地方。

所有请求都是浏览器自己发的 —— 脚本只是通过 CDP 在本机操作你已经登录的那个 Edge 窗口。它不拦截、不改写、不外传请求体。

## 别人的机器上跑

clone 下来什么登录态都没有，第一次跑会弹出抖音登录，**人工登录一次**即可。不存在「用作者的 cookie 跑别人的账号」这回事 —— 因为仓库里根本没有 cookie。

## 想彻底清干净

```powershell
Remove-Item -Recurse -Force state\edge-profile    # 登录态与缓存
Remove-Item -Force state\cookies.json             # cookie 备份
```

删掉后再跑会回到「需要人工登录一次」的状态，功能不受影响。

## 不要提交的东西

`state/` 下三样都是运行期状态。任何时候都不要 `git add -f` 它们，也不要把 `edge-profile` 打包发给别人 —— 那等于把自己的抖音登录态送出去。
