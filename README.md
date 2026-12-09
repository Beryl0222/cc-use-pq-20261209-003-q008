# 巡映字幕交班台

离线核对合成的字幕与巡映场次，生成可复算的放映包。项目不含真实影片或其字幕。需要 Node.js 22 和锁定的 TypeScript 构建工具。

```sh
npm ci
npm run build
npm test
npm run acceptance
```

## 制作与检查材料

```sh
npm start -- author --script samples/script.json --output /tmp/our-show.vtt
```

把上一步结果里的 `asset` 对象保存为字幕身份证明文件（例如 `/tmp/track.json`）。后续命令用它核对原件大小、摘要、影片、语种和版本。可以用 `script` 把完整字幕导回可编辑的 JSON。

```sh
npm start -- compare --file /tmp/our-show.vtt --track /tmp/track.json --widths 1,127,4096
npm start -- quality --file /tmp/our-show.vtt --track /tmp/track.json --registry samples/registry.json --show First
npm start -- deliver --file /tmp/our-show.vtt --track /tmp/track.json --registry samples/registry.json --show First --output /tmp/delivery.json
npm start -- verify --file /tmp/our-show.vtt --track /tmp/track.json --registry samples/registry.json --show First --delivery /tmp/delivery.json
```

## 输入格式

每个原件是一个 UTF-8 WebVTT 子集。开头签名之后需要一行空白，句首字幕编号可以省略。时标用毫秒，可使用 `line` 和 `align`，行内显示支持 b、i 和 u。允许 LF 和 CRLF，每条字幕的时间范围采用半开边界。NOTE 可阅读但不进入放映内容。项目保留原始字节区间，播放展示的文字已经解开实体并按 NFC 规范化。

访问时标有影片相对值和由场次登记推算的绝对值。分配的静默范围切掉相交部分，剩余的片段仍按场地规则复核。影片长度、最大行数、字符宽度、最短间隔与阅读速度均从现场登记读取。宽度按用户可见文字单元计算。坏文件可在 `inspect --partial yes` 下看已闭合的前缀，用于排查。材料整体未通过时不能生成放映包。

## 远郊设备换页分包

设备缓存每次只接一页，页字节上限由站点给出并按页面实际 UTF-8 编码计算（多字节字符、LF/CRLF 都按真实字节，绝不切开字符或行结束符）。`pages` 把已确认记录打成一串各自完整可读的 WebVTT 页：每页带 `WEBVTT` 签名和完整字幕块，`bytes` 为实际字节数且恒不超过 `--limit`。

```sh
npm start -- pages --file /tmp/our-show.vtt --track /tmp/track.json --limit 512 \
  --output /tmp/pages.json --dir /tmp/page-files
npm start -- page-replay --package /tmp/pages.json
```

把 `--limit` 压到每条记录的实际编码之下时，超长条目会按下面的规则进入 `rejected`，其余页仍正常产出。

- 跨换页时刻仍在显示的同一条台词会在相邻续页中完整再出现一次（原编号、原毫秒时标、确认正文不变），包内 `links` 是逐页哈希链上的页间凭据，`continuity` 用「轨道摘要 + 编号 + 原件字节区间」把所有出现归到同一原记录；`page-replay` 按实际换页顺序回放，跨页出现只记 `continue`，不产生重复播放，并复算每页字节、摘要、独立可解析性、凭据令牌与回执封印。
- 同一时刻重叠的两条固定范围会一起参与页容量装箱：放得下就同页，放不下就按字节拆成连续页并继续挂凭据。
- 单条记录自身（含签名头）超过一页时，不截断、不改写文本：该记录进入 `rejected`，带 `code:"cue_exceeds_page"`、编号和 `original`/`timing` 原件字节区间；其余页照常生成。加 `--strict yes` 时存在拒绝则进程以状态码 2 退出，报告仍写到 stdout。
- `--ranges 0-4000,6000-12000` 可一次给两条固定时间范围，各自独立成包、互不阻断；也可用 `--from/--to` 选单段。不给 `--limit` 时可用 `--registry samples/registry.json --show First` 读取场地登记的可选 `pageBytes`。
- `--dir` 把每页落为 `pages/page-0001.vtt` 等设备缓存文件并写 `package.json`；`--output` 用只写新路径的原子保存。读取原件所用的 `--chunk` 宽度（含 `--chunk 1`）不改变分包顺序与归属。
- 端到端演练：`npm run accept:paging`；单元覆盖见 `tests/paging.test.ts`。命令别名 `page`、`paging`、`paginate`、`packet`、`bundle`，回放别名 `page-verify`、`replay-pages`、`replay`；库入口为 `src/paging.ts`（兼容 `src/pages.ts`、`src/pager.ts`）。

`preview`、`blackout` 和 `density` 用于班前检查；`show-diff` 比较同一影片在两个场地的实际变化，`variants` 对比同一语种的两个独立字幕版本。通过 `evidence --cue` 可核对完整原件和原字节，`locate` 可以根据字节范围找到字幕条。 `library` 扫描同目录素材并给出逐场反馈。 `circuit` 和 `agenda` 分别核对现场岗位排期及复查标记。`pages` 与 `page-replay` 生成、回放远郊设备的字节换页包和页间凭据。

`release` 按指定场次列表逐场查资格，支持全部一起交付或独立可交付方式，由 `release-check` 对账。报告和放映包只写新路径。回执摘要用来复算内容一致性，不能用作身份认证。
