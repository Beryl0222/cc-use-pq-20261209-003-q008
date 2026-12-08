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

`preview`、`blackout` 和 `density` 用于班前检查；`show-diff` 比较同一影片在两个场地的实际变化，`variants` 对比同一语种的两个独立字幕版本。通过 `evidence --cue` 可核对完整原件和原字节，`locate` 可以根据字节范围找到字幕条。 `library` 扫描同目录素材并给出逐场反馈。 `circuit` 和 `agenda` 分别核对现场岗位排期及复查标记。

`release` 按指定场次列表逐场查资格，支持全部一起交付或独立可交付方式，由 `release-check` 对账。报告和放映包只写新路径。回执摘要用来复算内容一致性，不能用作身份认证。
