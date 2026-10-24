# 浏览器端 kbsync

本目录移植自 [linusxiong/AssppWeb PR #98](https://github.com/Lakr233/AssppWeb/pull/98)，源版本为 `67338e316679572de7433573d86a0671c62b9fdd`，作者 Linus Xiong。Unicorn WASM 引擎和 Mach-O/系统调用适配基于 hubo1989 的 [PR #89](https://github.com/Lakr233/AssppWeb/pull/89)。StoreAgent 调用和下载请求以 [majd/ipatool 3411d57](https://github.com/majd/ipatool/commit/3411d57f451f5111ae115641c22f7ed17bbd5fbe) 为协议参考。

保留来源代码注释及作者归属；这些上游提交未改名或重写。AssppWeb 来源代码遵循仓库根目录的 MIT 许可。`vendor/` 内 Unicorn 2.1.4 使用它自身的许可证，原文、作者与致谢文件一并保留。引擎修改源码和构建脚本位于 `frontend/scripts/unicorn-wasm-patch/`，可通过 Docker/Emscripten 重建 vendored WASM。

本分支适配：

- 复用既有 `/api/sap/assets` 服务和原始 Apple 文件哈希；不替换登录 SAP 引擎。
- 增加 `storeagent` 资源，原四项缓存可以继续使用；每次装载到生成器前校验 SHA-256。
- 按需生成，序列化不同账号任务、共享同账号正在进行的任务。
- `localStorage` 不可用时仍有内存缓存；拒绝过的旧 blob 即使删除失败，也不会立即重新使用。
- 账号 Token、密码、Cookie 不进入生成器；Worker 仅接收公共资源、GUID、DSID。生成结果只经浏览器端加密连接发送到 Apple。
- 仅对已缓存 blob 的空 403 拒绝重新生成一次，其他认证/许可证/限流错误不循环重试。

用虚构标识运行真实资源测试：

```bash
cd frontend
KBSYNC_ASSET_DIR=/absolute/path/to/sap \
  ../backend/node_modules/.bin/tsx tests/kbsync/kbsync-live.mjs
```

该测试读取五项本地公共文件，执行真实 WASM，仅输出数据长度和耗时，不请求登录、不验证账号下载许可。真实账号是否恢复必须另行验收。
