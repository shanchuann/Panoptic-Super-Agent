# DeepSeek Harness 与 Panoptic Super

[English](README.md) | 中文

Panoptic Super 基于 DeepSeek AI 的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 和 [Cordis](https://github.com/cordiverse/cordis) 插件架构开发。[上游文档](https://deepseek-harness.github.io/deepseek-harness/)描述原发行版。PCS 保留上游 npm 包名和插件清单字段。

## 从本仓库启动 PCS

阅读[安全说明](../../SAFETY.zh.md)后，在仓库根目录执行以下命令。

```sh
pnpm install
pnpm run build
pnpm pcs web
```

运行 `pnpm pcs web --no-open` 可只打印本机地址，保留浏览器当前状态。运行 `pnpm pcs acp --help` 查看自动化接口帮助。[命令行参考](../../apps/cli/README.zh.md)介绍如何选择启动配置。[开发指南](../development.zh.md)介绍如何构建 Web 和桌面端。

## 上游项目引用

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## 许可

参见 [MIT 许可证](../../LICENSE)和[第三方声明](../../THIRD_PARTY_NOTICES.md)。
