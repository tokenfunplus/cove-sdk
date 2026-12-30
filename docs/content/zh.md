# index 概览

用 Cove SDK 开发在 Cove 中运行的小应用。你可以调用设备上的模型，用 SQLite 保存数据，还可以把用户确认过的内容添加到聊天草稿。

{{diagram}}

## create 创建小应用

准备好 Node.js 22 或更高版本和 npm，运行以下命令，在浏览器中试用 Translator 翻译示例。

{{create}}

点击 **Try a sample**，选择语言，再点击 **Translate**。演示使用内置短语表。要用模型翻译自己的文本，请参阅[快速开始](quickstart.html)。

## capabilities 可以开发哪些应用

- 用本地模型[总结笔记](generation.html)，让用户编辑后再添加到聊天草稿。
- 在每个安装副本独有的 SQLite 数据库中[保存阅读清单](storage.html)。
- 经用户同意后[导入文本文件](files.html)、[拍照](camera.html)或[转录音频](speech.html)。

## compatibility 检查兼容性

本参考涵盖 SDK `{{version}}` 的 **{{groups}} 组、{{count}} 个方法**。已安装的 Cove 可能只支持其中一部分。等待 `cove.ready` 完成，再用 `cove.supports` 逐项检查。

# quickstart 快速开始

运行 Translator，修改翻译逻辑，然后在 Cove 沙盒中预览。

## setup 创建项目

安装 Node.js 22 或更高版本和 npm。使用一个尚不存在、以小写字母开头的目录名。脚手架自带 SDK，会安装 TypeScript 和 esbuild。

{{create}}

打开终端输出的本地地址，点击 **Try a sample**，选择语言，再点 **Translate**。浏览器演示无需安装 Cove。按 Ctrl+C 可停止服务。

## edit 修改应用

编辑 `src/app.ts` 后刷新页面。演示版和安装版共用这个文件。把模拟响应放在 `src/demo.ts` 中。安装包以 `src/host.ts` 为入口。

## sandbox 在 Cove 中预览

安装 Cove CLI 后，运行 `npm run preview` 查看模拟结果。要进行真实推理，请先启动兼容 OpenAI 接口的本地服务，再替换下面的端口和模型 ID。

{{preview}}

找不到 CLI 时请参阅[测试指南](testing.html)。预览正常后就可以[打包应用](packaging.html)。

## template 使用 Brief 模板

要生成可编辑的摘要，请在父目录运行以下命令。Brief 还会申请 `chat.attach` 权限，以便将用户确认的内容添加到草稿。

{{brief}}

# architecture 工作原理

Cove 在浏览器沙盒中运行应用的 HTML、样式和打包后的代码。宿主负责权限管理、模型选择和数据存储。

{{diagram}}

## startup 连接宿主

Cove 在运行时提供 `/cove-sdk.js`。npm 包使用该脚本建立的连接。等待 `cove.ready` 获取初始视图信息，再执行数据库迁移等初始化操作。

## permissions 声明所需权限

在 `manifest.json` 中只声明应用需要的能力。以下是 [Translator 的清单](https://github.com/tokenfunplus/cove-sdk/blob/main/examples/js/translator/manifest.json)。

{{manifest}}

即使方法可用，也可能尚未授权。让用户主动触发生成或文件选择，处理请求被拒绝的情况，并允许用户取消。

## versions 适配当前视图

`cove.version` 表示 Cove 版本，`cove.sdkVersion` 表示宿主 API 版本，npm 版本对应开发者使用的绑定。同一 SDK 在面板、内嵌视图和已配对手机上支持的方法可能不同。可[订阅上下文变化](javascript.html#context)来更新控件。

{{connection}}

# javascript JavaScript 与 TypeScript

使用 ESM 包和随附的 TypeScript 类型声明，将已有项目接入 Cove。

## install 安装 SDK

```sh
npm install @tokenfunplus/cove-sdk
```

脚手架生成的项目已在 `vendor/` 中包含 SDK。将应用代码打包为 `app.js`，在 `index.html` 中先加载宿主脚本。

{{connect}}

## context 跟踪方法的可用性

在 Cove 中使用 `cove` 或 `getCove()`。在独立浏览器中注入[模拟对象](testing.html)。监听器会收到初始上下文和后续更新。组件卸载时调用返回的函数取消订阅。

{{context}}

## errors 处理失败

即使 `supports` 返回 true，也要捕获 Promise 拒绝。用户关闭选择器时可能返回 `null`。失败时保留尚未保存的输入，写入超时后先检查存储状态再重试。

# bindings 其他语言绑定

可以用 Java、Kotlin、Python、Dart、Go、Swift 或 Rust 开发桌面小应用。点击语言名称查看可运行的示例。

## tools 选择编译工具

{{tools}}

JavaScript 和 WebAssembly 使用相同的宿主权限。运行 WebAssembly 需要支持打包模块的桌面宿主和预览 CLI。请在应用目录外编译，只复制运行时需要的文件。

## archive 解压绑定包

在 SDK 仓库中使用 Node.js 24.22.1、pnpm 10.11.0 和 Make。以下以 Go 为例。各工具链的完整命令见[编译测试](https://github.com/tokenfunplus/cove-sdk/blob/main/bindings/test/compile.mjs)。

{{bindings}}

## bridge 接入桥接脚本

把 Go 的 `app.wasm` 放在入口页面旁，从对应版本的 Go 工具链复制 `wasm_exec.js`。按以下顺序加载脚本。

{{go}}

每个页面注册一个运行处理函数。在 `page.js` 中等待初始化完成后调用示例，返回一行数据，其中 `message` 的值为 `Hello`。

{{run}}

等待上一次调用结束后再发起下一次调用。并发调用会收到 `busy` 错误。

# generation 本地 AI 与聊天

用 Brief 将笔记整理为摘要，让用户检查后再添加到聊天草稿。

## setup 配置应用

在[清单](architecture.html#permissions)中声明 `ai.generate` 和 `chat.attach`。在 Cove 中授予这两项权限并选择由 Cove 管理的本机模型。按 UTF-8 计算，提示词上限为 32 KiB，每次添加到草稿的文本上限为 16 KiB。

## review 分开生成和分享

点击按钮时调用 `summarize`，把结果放到编辑框中。用户确认后才调用 `addReviewedText`。最终消息由用户发送。

{{summarize}}

## cancel 处理取消

`generateLocal` 需要本地模型。`generate` 使用当前选定的目标，可能需要用户确认。生成期间提供 [ai.cancel](ai.html#cancel) 操作。保留笔记，由用户决定是否重试。

# storage SQLite 存储

每个安装副本都有独立的 SQLite 数据库。以下代码可在新应用中依次执行。

## migrate 创建表

宿主就绪后执行[数据库迁移](sql.html#migrate)。每个内层数组代表一步。修改表结构时追加新步骤，保留已有步骤。

{{sql}}

## query 写入和读取笔记

使用 `?` 占位符绑定值。查询返回包含 `id` 和 `body` 字段的行数组。

{{query}}

## consistency 保持写入一致

使用 `sql.transaction` 完成关联写入。请求超时后，先查询数据库再决定是否重试。`dataVersion()` 返回的标记只能在同一会话内比较是否相等。

# testing 测试与模拟

在浏览器中测试界面交互，在 Cove 沙盒中验证宿主行为。

## mock 注入模拟对象

将模拟对象作为 `CoveSDK` 传给应用。示例会输出 `Summary of sample notes`，然后切换为窄屏内嵌视图。

{{mock}}

模拟对象提供内置方法和你传入的处理函数，不检查授权、不持久化数据，也不运行模型。省略处理函数可以测试操作不可用的情况。

## preview 测试沙盒

在生成的项目中运行 `npm run preview`。如果找不到命令，请将 `COVEAPP_BIN` 设为 `coveapp` 的绝对路径。安装后还要测试取消操作、权限不足和模型选择。

# packaging 打包与安装

验证小应用，并将生成的归档包安装到 Cove。

## identity 设置稳定的标识符

分发前在 `manifest.json` 中设置 `publisher` 和 `app`。两者均以小写字母开头，最多 64 个字符，只允许小写字母、数字和连字符。发布更新时保持不变。

## build 构建安装包

在生成的项目中运行以下命令。打包脚本会先验证归档包，再替换 `<app-id>.coveapp`。

{{pack}}

如果已构建到 `dist/`，可以直接使用 CLI。

{{cli}}

## install 安装并验证

在 Cove 中打开归档包，授予所需权限并选择托管的本机模型。输入自己的文本，验证安装版确实调用了宿主。

# types 数据类型

使用 `import type` 从 `@tokenfunplus/cove-sdk` 导入这些类型。读取可选字段前请检查字段是否存在。
