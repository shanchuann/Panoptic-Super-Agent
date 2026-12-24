# DeepSeek Harness and Panoptic Super

English | [中文](README.zh.md)

Panoptic Super builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) by DeepSeek AI and its [Cordis](https://github.com/cordiverse/cordis) plugin architecture. The [upstream documentation](https://deepseek-harness.github.io/deepseek-harness/) describes the original distribution. PCS retains the upstream npm package names and plugin manifest keys.

## Run PCS from this checkout

Read the [safety notice](../../SAFETY.md), then run these commands at the repository root.

```sh
pnpm install
pnpm run build
pnpm pcs web
```

Use `pnpm pcs web --no-open` to print the local address without opening a browser. For automation profiles, run `pnpm pcs acp --help`. The [CLI reference](../../apps/cli/README.md) explains profile selection. The [development guide](../development.md) covers Web and Desktop builds.

## Upstream citation

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## License

See the [MIT license](../../LICENSE) and [third-party notices](../../THIRD_PARTY_NOTICES.md).
