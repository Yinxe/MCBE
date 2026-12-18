# docs

本目录按用途分为三类内容。

## research/ — 研究结论（进版本库）

已查证的技术结论、实测数据与可复用的经验。下次遇到同类问题先查这里，不要重复研究。

见 [research/README.md](./research/README.md) 的文档索引。

## pitfalls/ — 踩坑记录（进版本库）

实际踩过并花时间定位的问题：症状、真因、修复方式与可迁移的教训。

见 [pitfalls/README.md](./pitfalls/README.md) 的索引。

## 根目录的 llms*.txt — 原始资料缓存（不进版本库）

`sapi.dogelake.cn` 的 Script API 文档快照，属于可重新获取的缓存。首次 clone 或需要更新时执行：

```bash
mkdir -p docs
curl -o docs/llms.txt      https://sapi.dogelake.cn/llms.txt
curl -o docs/llms-full.txt https://sapi.dogelake.cn/llms-full.txt
```

- `llms.txt`：全站索引（300 KB / 1416 行），用来定位页面路径
- `llms-full.txt`：全量正文（4.1 MB / 199469 行），用 grep 检索，不要整份读入

查询方式见 [../AGENTS.md](../AGENTS.md)。
