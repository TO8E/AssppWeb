# 商店下载协议与历史版本兼容处理

## 2026-10：ent/download 与 kbsync

苹果公开 Bag 的 `volumeStoreDownloadProduct` 现指向 `/WebObjects/DownloadDispatch.woa/wa/ent/download`。旧 redownload/updateProduct 可能直接返回空 HTTP 403，增加重试或改登录接口无法补齐新协议要求的 FairPlay `kbsync`。

`fetchStoreProduct()` 优先使用 Bag 广告且通过固定 host/path 校验的新接口。当前版本 ID 仍按账号商店查询；显式历史 ID 原样保留。请求包含绑定账号 DSID 和设备 GUID 的 kbsync、对应序列号及认证请求头，禁止跟随重定向。认证/许可证错误保持原样，401 和 429 停止请求；只有被空 403 拒绝的缓存 blob 会重建一次。其他可恢复失败使用原有备用链路，最终错误保留新接口原因。

生成器在浏览器 Worker 中运行，不向后端发送 DSID、Cookie、Token 或 kbsync。按 DSID/GUID 缓存结果，并合并同账号并发请求、串行执行不同账号的生成任务。浏览器存储不可用时使用内存。现有四项登录资源和登录签名器保持兼容，新增的 storeagent 由原 `/api/sap/assets` 服务下载并校验。登录准备仍只要求原四项资源。

来源及版权说明见 [kbsync/README.md](../frontend/src/apple/kbsync/README.md)。

### 本次验证

- 使用真实苹果更新包提取五项资源，所有原始 SHA-256 校验通过。
- 在 Node 中运行同一 WASM 生成器，使用虚构 DSID/GUID 生成 196 字节数据，实测约 30 秒。未打印或使用真实账号信息。
- 首次查询需要等待资源就绪及生成；后续同账号/设备复用缓存。
- 上述验证不代表真实账号的下载或历史查询成功；仍需部署后验收。

## 2026-09：旧接口兼容处理

### 依据

- [ipatool #538](https://github.com/majd/ipatool/issues/538)：同账号部分已购应用的 volumeStore 返回 HTTP 200、空 songList、无 failureType/customerMessage。参与者实测补 Store-Front 和 X-Token 均无效。
- [ipatool #547](https://github.com/majd/ipatool/issues/547#issuecomment-5565552375)：Karing 未指定版本的 redownload 返回空 HTTP 500，指定目录中的当前外部版本 ID 后成功返回历史列表。
- [HaughtyEyes/ipatool 1ecaec4](https://github.com/HaughtyEyes/ipatool/commit/1ecaec4)：未指定版本的 redownload 还可能选到 tvOS，需先确定 iOS 版本。
- [da5ad04](https://github.com/HaughtyEyes/ipatool/commit/da5ad0471ddb36bcb5c94ce56933ec714b470766)：MDM 成功但缺少条目时，从同地区 App Store 网页 API 读取当前 iOS 版本 ID。
- [741049d](https://github.com/HaughtyEyes/ipatool/commit/741049d90d4c5c8b49aa67a6d022cbf7e901272c)：固定版本的 redownload 仍返回空 HTTP 500 时，使用相同版本和会话请求 `/up/updateProduct`；验证返回的应用、bundle 和版本。

本项目以 TypeScript 实现上述兼容策略。Swift ApplePackage 的原有 volumeStore → redownload 流程和两接口的版本字段映射也已对照。上述 Go 补丁是社区 fork 的修复，不是 Apple 官方协议保证。

### 行为

历史列表、版本详情、下载信息共享 `fetchStoreProduct`，避免三套流程出现差异。主接口正常时没有额外查询。主接口需要备用路径时：

1. 保留用户明确指定的外部版本 ID；否则读取账号地区目录的当前 iOS ID。
2. 请求带 `appExtVrsId` 的 redownload。
3. 仅对空 HTTP 500 尝试一次带相同版本 ID 的 updateProduct。
4. 返回条目必须匹配应用 ID、bundle ID 和请求的外部版本 ID。

目录查询没有账号请求头和 Cookie，不会调用购买或认证接口。历史列表仍来自下载元数据的 `softwareVersionExternalIdentifiers`，不以网页的有限 versionHistory 冒充完整列表。目录 HTTP/网络错误直接报错，不跨地区或退回未指定版本请求。

### 验证边界

2026-09-12 实查高德中国区 MDM：应用 `461703208`，bundle `com.autonavi.amap`，当前显示版本 `17.0.0`，外部版本 ID `890933327`。这些值只作当时的查询记录，不写死在程序中。

同次本机网页 API 查询返回 HTTP 429；因此网站备用来源只能说明实现对照了社区代码并有模拟测试，不能声称此次已实测可用。高德当次 MDM 结果完整，不需要网站备用来源。

模拟测试覆盖版本 ID 保持、目录缺失、错误停止、请求数量、响应身份校验和 Cookie/重定向衔接。它们不证明用户账号下高德历史列表已恢复；尚需同账号真实请求验证。
