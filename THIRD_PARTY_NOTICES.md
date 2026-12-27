# Vellum 第三方组件与许可

Windows 便携包中的 THIRD_PARTY_LICENSES.txt 列出锁定版本、组件来源、版权声明和许可原文。范围包括 npm 非开发依赖和 Cargo 在当前 Windows 构建目标解析的外部依赖，可能包含构建期间使用的组件。相同文本按编号合并。

构建时运行 node scripts/collect-licenses.cjs。脚本读取锁文件、已安装的包和离线 Cargo 元数据。缺少许可文本或 npm 安装版本不一致时停止打包。

## 来源

- [KaTeX](https://github.com/KaTeX/KaTeX) 的代码许可取自 npm 包内的 LICENSE。字体声明来自随包 TTF 的名称表，另附 [SIL OFL 1.1](https://github.com/spdx/license-list-data/blob/main/text/OFL-1.1.txt)。
- Tiptap 的 npm 包未附独立许可文件，采用其 README 指向的[上游 MIT 许可](https://github.com/ueberdosis/tiptap/blob/main/LICENSE.md)。fastdom 与 strictdom 采用各自 README 的许可段落。
- [WebView2 Rust 绑定](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE)与 [Microsoft WebView2Loader.dll](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47/License) 分别附上游许可。系统 WebView2 Runtime 不随包提供。
- alloc-stdlib 使用同仓库 alloc-no-stdlib 的 BSD 原文。selectors 使用与 cssparser 相同的 MPL 2.0 原文。MPL 组件未作本地修改，可从清单内的 crates.io 链接获取相应版本源码。
- SQLite 由 libsqlite3-sys 静态编译，参见 [SQLite 版权说明](https://www.sqlite.org/copyright.html)。
- Python 侧车使用标准库。Python 解释器、生成测试样本的第三方 pip 包均不随包分发。
