# Shadowrocket 个人去广告模块合集

自用的 Shadowrocket iOS 去广告与增强模块仓库，包含一键聚合总模块 `all.sgmodule`、独立按需订阅的 `Bilibili增强模块` / `百度贴吧增强模块` 与各 App 独立去广告模块，配套经过真机抓包验证的响应体改写脚本，支持直接通过 GitHub Raw 链接订阅更新。

---

## 一、支持模块一览

### 1. 去广告总合集与子模块

| 模块文件 | 名称 | 主要拦截范围 |
| --- | --- | --- |
| `all.sgmodule` | 个人去广告合集（推荐） | 自动聚合下方 9 个去广告与链接修复模块（**不含**独立增强模块 `bilibili_enhance.sgmodule`、`tieba_enhance.sgmodule`） |
| `modules/bilibili.sgmodule` | Bilibili 去广告 | B 站开屏广告（覆盖本地缓存）、视频播放页条幅广告、暂停广告、相关推荐流商业广告及阿里云 HTTPDNS |
| `modules/common_ad_redirect.sgmodule` | 通用防误点广告跳转（安全版） | 常见纯广告点击跳板与联盟域名，不影响正常淘宝/京东购物 |
| `modules/tieba.sgmodule` | 百度贴吧 去广告 | 贴吧开屏、信息流、吧内帖子列表（`frs/page`）与帖子内楼层 Protobuf 推广广告及 HTTPDNS |
| `modules/twitter.sgmodule` | Twitter(X) Safari 拉起应用修复 | 修复 iOS Safari 打开推特/X 帖子点击「打开应用」被踢去 App Store 的问题，302 直达 X App |
| `modules/weibo.sgmodule` | 微博 去广告 | 微博开屏预加载（主动覆盖本地缓存）、首页悬浮红包/广告浮窗、首页/关注/最新微博时间线、评论区与热搜推广 |
| `modules/qqmusic.sgmodule` | QQ 音乐 去广告 | QQ 音乐 TME 自有开屏、启动全屏网赚签到/运营弹窗、素材 CDN、优量汇/Tangram 广告及腾讯 HTTPDNS |
| `modules/neteasemusic.sgmodule` | 网易云音乐 去开屏广告 | 网易云开屏加密接口、素材 CDN 与 HTTPDNS |
| `modules/baidunetdisk.sgmodule` | 百度网盘 去开屏广告 | 百度自有 AFD 开屏域名级拦截（`afd.baidu.com` `REJECT`）、官方活动开屏弹窗（脚本清除 `pan.baidu.com/act/api/activityentry`）与 12+ 家竞价 SDK |
| `modules/zhihu.sgmodule` | 知乎 去广告 | 知乎开屏、第三方竞价 SDK 预加载、问题页回答列表广告、回答下方推荐广告、首页推荐流广告及 HTTPDNS |

### 2. 独立功能增强模块（不合入 `all.sgmodule`，按需单独订阅）

| 模块文件 | 名称 | 功能范围 |
| --- | --- | --- |
| `modules/bilibili_enhance.sgmodule` | Bilibili增强模块 | 视频内三连/关注/充电/投票/评分互动去弹窗与云视听活动角标清理、视频/动态/直播与评论分享链接去隐私化（替换 `b23.tv` 追踪短链）、直播间去个人 UID 水印、已注销账号主页残存公开数据还原（可与 `all.sgmodule` 同时开启，互不冲突） |
| `modules/tieba_enhance.sgmodule` | 百度贴吧增强模块 | 在百度贴吧他人个人主页原位注入「回帖」Tab 与回帖流面板（未隐藏用户走官方接口，隐藏动态用户自动切换第三方数据源并富化贴吧名/楼层/图片），支持按贴吧筛选、关键词全文过滤、持续获取、引用原帖展示及点击直达目标楼层并保留主页返回栈（可与 `all.sgmodule` 同时开启，互不冲突） |

---

## 二、订阅地址

### 1. 个人去广告合集（推荐必装）
- **GitHub Raw**：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/all.sgmodule`
- **jsDelivr 加速（可选）**：`https://cdn.jsdelivr.net/gh/virtualobserver/Shadowrocket-Adblock-Personal@main/all.sgmodule`

### 2. 独立增强模块（按需额外订阅，可与个人去广告合集同时开启）
- **Bilibili增强模块（GitHub Raw）**：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/bilibili_enhance.sgmodule`
- **Bilibili增强模块（jsDelivr 加速）**：`https://cdn.jsdelivr.net/gh/virtualobserver/Shadowrocket-Adblock-Personal@main/modules/bilibili_enhance.sgmodule`
- **百度贴吧增强模块（GitHub Raw）**：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/tieba_enhance.sgmodule`
- **百度贴吧增强模块（jsDelivr 加速）**：`https://cdn.jsdelivr.net/gh/virtualobserver/Shadowrocket-Adblock-Personal@main/modules/tieba_enhance.sgmodule`

### 3. 各 App 独立去广告模块订阅（不装总合集、按需单选时使用）
- Bilibili 去广告：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/bilibili.sgmodule`
- 通用防误点：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/common_ad_redirect.sgmodule`
- 百度贴吧：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/tieba.sgmodule`
- Twitter(X) Safari 拉起应用修复：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/twitter.sgmodule`
- 微博：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/weibo.sgmodule`
- QQ 音乐：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/qqmusic.sgmodule`
- 网易云音乐：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/neteasemusic.sgmodule`
- 百度网盘：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/baidunetdisk.sgmodule`
- 知乎：`https://raw.githubusercontent.com/virtualobserver/Shadowrocket-Adblock-Personal/main/modules/zhihu.sgmodule`

> **仓库可见性提醒**：Shadowrocket 直接订阅 `raw.githubusercontent.com` 链接需要将该 GitHub 仓库设为 **Public（公开）**。如果仓库为 Private（私有），Shadowrocket 直接请求会因缺少授权返回 `404`，需要改用 GitHub Personal Access Token 构造带认证头的链接，或保持公开仓库（本仓库仅包含通用域名规则与通用脚本，不含任何个人隐私或账号信息）。

---

## 三、第一次使用模块的注意事项（必看）

第一次在 iPhone 上使用 Shadowrocket 模块时，请**严格逐条确认以下设置**；漏掉任意一项，都会导致去广告不生效或网页报错：

### 1. 添加并开启模块
1. 打开 Shadowrocket → 底部 **「配置」** → **「模块」** → 右上角 **「+」**。
2. 粘贴上方的 `all.sgmodule` 订阅地址（如需 B 站视频去弹窗/分享去隐私/注销主页还原或贴吧个人主页「回帖」Tab，可再点 **「+」** 按需添加 `modules/bilibili_enhance.sgmodule`、`modules/tieba_enhance.sgmodule`）。
3. 确认模块列表中的 **「个人去广告合集」**（及可选的 **「Bilibili增强模块」**、**「百度贴吧增强模块」**）右侧开关已打开。

### 2. 开启 HTTPS 解密并安装、完全信任 CA 证书（最关键）
开屏与信息流接口几乎全部走 HTTPS，**不开启 HTTPS 解密或不在系统里信任证书，所有 `[URL Rewrite]` 与 `[Script]` 都不会生效**。

1. **找准入口位置**：在 Shadowrocket 底部 **「配置」** 页面 → 点击你当前正在使用配置文件右侧的 **`(i)`** 图标 → 找到 **「HTTPS 解密」**（注意：该开关**不在**底部「设置」页面里）。
2. 打开 **「HTTPS 解密」** 并确认 **「HTTP/2」** 开关开启（以支持 B 站 gRPC 播放页去广告与弹窗净化） → 点击 **「生成新的 CA 证书」** → 点击 **「安装证书」**。
3. 打开 iPhone 系统 **「设置」** → 点顶部的 **「已下载描述文件」**（或进入 **通用 → VPN 与设备管理**）完成安装。
4. **切勿遗漏系统完全信任**：打开 iPhone 系统 **「设置」→「通用」→「关于本机」→ 最底部「证书信任设置」** → 打开 Shadowrocket 根证书右侧的开关。
   > 若只安装了描述文件但忘记打开「证书信任设置」，访问相关网页会提示「此连接非私人连接」，同时 App 内的脚本改写也会全部失效。

### 3. 「全局路由」必须选择「配置」
- 打开 Shadowrocket **「首页」** → **「全局路由」** 务必选为 **「配置」**。
- **不要选「代理」或「直连」**：选成「代理」会跳过模块的 `[Rule]` 拦截规则，导致广告 SDK 域名和广告接口直接穿透放行。

### 4. 添加或更新模块后的生效步骤（清缓存）
每次新添加或点「更新」模块后，请按以下顺序操作：

1. 将 Shadowrocket 顶部的**连接总开关关闭再重新打开一次**，强制刷新本地脚本与 MITM 列表。
2. **开屏广告需要彻底划掉 App 后台重开 2 次**：
   - 微博、百度网盘等 App 会将开屏广告提前缓存在手机本地磁盘。
   - **第 1 次**重开：脚本拦截预加载接口并返回空广告列表，强制覆盖清空手机本地旧缓存。
   - **第 2 次**重开：旧缓存已被清除，开屏广告彻底消失。
3. **信息流广告需下拉刷新**：
   - 打开微博或贴吧时，首屏可能先展示上次退出前残留在本地的时间线缓存，**手动下拉刷新一次**获取新响应即可过滤广告。

### 5. 隐私、安全与离线说明
- **仅解密必要接口**：`[MITM]` 仅列出各 App 广告与信息流 API 域名，不涉及微信、支付宝、网银或系统敏感服务。
- **支持离线生效**：Shadowrocket 更新完模块后会将规则与脚本缓存在手机本地，日常断开梯子（或处于仅规则匹配环境）及外出无电脑时仍可正常生效；仅在点击模块「更新」拉取 GitHub 新版时需要联网。

---

## 四、仓库结构

```text
Shadowrocket-Adblock-Personal/
├── .gitignore
├── README.md
├── all.sgmodule                           # 一键聚合去广告总模块（不含独立增强模块）
├── modules/                               # 独立模块（含独立增强模块与各 App 单模块）
│   ├── baidunetdisk.sgmodule
│   ├── bilibili.sgmodule                  # Bilibili 纯去广告模块
│   ├── bilibili_enhance.sgmodule          # Bilibili增强模块（独立订阅，不合入 all.sgmodule）
│   ├── common_ad_redirect.sgmodule
│   ├── neteasemusic.sgmodule
│   ├── qqmusic.sgmodule
│   ├── tieba.sgmodule                     # 百度贴吧 纯去广告模块
│   ├── tieba_enhance.sgmodule             # 百度贴吧增强模块（独立订阅，不合入 all.sgmodule）
│   ├── twitter.sgmodule
│   ├── weibo.sgmodule
│   └── zhihu.sgmodule
└── scripts/                               # 配套响应体改写 JS 脚本（均已配置 max-size=-1）
    ├── baidunetdisk_splash_adblock.js
    ├── bilibili_grpc_enhance.js
    ├── bilibili_live_adblock.js
    ├── bilibili_share_clean.js
    ├── bilibili_space_restore.js
    ├── bilibili_splash_adblock.js
    ├── bilibili_view_adblock.js
    ├── qqmusic_popup_adblock.js
    ├── tieba_frs_adblock.js
    ├── tieba_personalized_adblock.js
    ├── tieba_profile_replies.js
    ├── weibo_adblock.js
    ├── weibo_launch_adblock.js
    ├── weibo_popup_adblock.js
    ├── zhihu_adblock.js
    └── zhihu_launch_adblock.js
```

---

## 五、常见问题排查

| 现象 | 常见原因 | 解决方法 |
| --- | --- | --- |
| Shadowrocket 添加/更新提示 `404` 或超时 | 仓库是 Private 私有状态，或网络直连 GitHub Raw 受阻 | 确认仓库设为 **Public**；更新时保持代理连通，或改用 jsDelivr 加速链接 |
| 开启模块后广告完全没变化 | 首页「全局路由」误选成「代理」，或未开启 HTTPS 解密 / 未信任 CA 证书 | 将首页 **全局路由** 改为 **配置**；按第三节第 2 步核对 **证书信任设置** |
| 访问网页提示「此连接非私人连接」 | 安装了证书描述文件但忘了打开系统完全信任 | 前往 iPhone **设置 → 通用 → 关于本机 → 证书信任设置** 开启信任 |
| 微博 / 百度网盘开屏依然出现 | 手机本地磁盘保留着上次缓存的开屏素材 | 更新模块并开关一次 Shadowrocket 后，划掉 App 后台**重开 2 次** |
| 微博 / 贴吧时间线仍有推广卡片 | 展示的是旧缓存，或正在走 HTTP/3 QUIC 未重连 | 开关一次 Shadowrocket 总连接后，在 App 内**下拉刷新**页面 |
