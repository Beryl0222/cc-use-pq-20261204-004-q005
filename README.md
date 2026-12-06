
# 站点温度插值与冷空气过程复核台

根据稀疏的离线温度采集生成带估计标准差的格网，并保留操作员可复查的站点证据。坐标使用同一投影平面及公里单位。海拔以米记录，温度使用摄氏度。合成验收只演示计算流程。

## 启动

使用 Node.js 22 或更新版本，按锁文件安装编译依赖。

    npm ci
    npm run build
    npm start

测试使用 npm test，端到端验收使用 npm run acceptance。编译后用 node dist/src/cli.js 调用各命令。

夜间逆温多海拔层复核有独立的一键演示（生成“谷底冷、山腰暖、山顶无观测、半山跨分区”资料，跑分析、路线复核与断言）：

    npm run demo:inversion        # 等价于 bash examples/inversion/run.sh
    npm run acceptance:layers     # 只跑多海拔层端到端验收

示例输入在 examples/inversion/（dataset.json 为 5 站基线，dataset-added.json 补入可靠暖层站 W02，layers.json 为层标记，route.json 为含三次分区跨越的路线，profile.json 为默认单口径模型）；运行产物写入 examples/inversion/out/（该目录已 gitignore）。

输入 JSON 有 id、stations、observations 和 grid。站点包含 id、x、y、elevation、zone 及代表观测方差的 noise。读数包含 station、time、temperature 以及可选 quality。quality 可为 normal、estimated、missing。无读数填 null，估测读数保留但使用较大观测方差。时间是精确到秒的 UTC 字符串。grid 包含 x、y、rows、columns、dx、dy，terrain 按行填写格点海拔，null 代表地形外。每个格点是从左下坐标和给定间距展开的采样位置。

模型 JSON 有 id、rangeKm、crossRangeKm、azimuthDegrees、sill、nugget、lapsePerKm、horizonKm、neighbors、minNeighbors 和 maxStdDev。方位角从 x 轴转向 y 轴。选择邻站按平面距离，使用方向相关的局部 Matérn 核。标准差表示对潜在温度的估计，留出核查另计测量方差。变化区间保守地相加两个时刻的边际标准差，不能当成已估计跨时刻协方差。色标由使用者根据实际业务选择。

## 操作

- surface 生成某时刻的格网，支持设置分块、因子缓存和文件输出。explain 显示单点的贡献、海拔校正和不确定性。
- coverage 检查邻站的角度覆盖，sensitivity 检查逐站移除后的变化，altitude 扫描海拔和给定校正范围。
- validate 可以留站或留整个站区，估测行不会用作核查真值。compare 以共同可比站点比较模型。calibrate 分离拟合与核查时刻，报告覆盖及区间尺度；不会改写模型。
- changes 和 timeline 对照同一配置下连续时刻，区分确认变化、可能变化、平静和无支持格。transect 读取路线拐点数组并显示连续有证据的温度梯度。
- layers（别名 layer、inversion）读取观测员的县域多海拔层标记 JSON，按指定时刻同时可用的站点判定每个高度段的证据等级（reliable/limited/absent）、加权垂直梯度与置信区间、跨高度配对是否同层、各分区站点密度，并给出整体口径模式（default/single-default/layered）。transect 增加 --layers PLAN 后走层位路线复核；layer-route 是只做层位路线复核的独立入口（--profile 可省略，省略时用内置默认参数）；validate 增加 --layers PLAN 后做带层口径的留站/留区核查。surveillance 观察单站反复偏离，保留缺测和断点。
- variogram 给出方向距离箱中的原始半方差、噪声修正值及理论值。inventory 和 subset 可调查或另存所选采集。compare-surfaces 比较相同时刻不同配置和参与站点。
- save、list、show、crop、stats、contributors、audit 按编号管理报告。归档以内容地址保存经校验的格网，同一语义结果可重用。recover 仅在确认原写进程退出且全部报告可读后清理遗留写锁。

直接运行帮助可以查看命令选项。运行不读取网络数据。

## 多海拔温度层（夜间逆温）

只有一个固定 lapsePerKm 时，对高处的校正永远沿同一方向。观测员可以用一份层标记（`--layers PLAN`）为县域登记“可能存在多个海拔温度层”的假设；系统不直接采信标记里的梯度，而是用分析时刻**同时可用**的站点逐段核查证据。

层标记 JSON 结构：

- `id`、`name`：标记编号与县域/过程名称；`blendKm`（默认 1.5）：分区边界两侧的水平软过渡宽度（公里）。
- `evidence`：`minStations`（默认 2）、`minSpreadM`（默认 150）、`z`（默认 1.96）、`maxResidualC`（默认 2.5）、`pairSpreadM`（默认 200）。
- `regions`：空间分区，`id` 与站点 `zone` 标签对应；`geometry` 支持 `polygon`（`[[x,y],...]`，至少 3 点）、`circle`（`{x,y,radiusKm}`）、`box`（`{x,y,width,height}`），坐标为与资料一致的投影公里。
- `layers`：候选高度段，`id` 唯一，`regions` 限定该层只在允许的分区生效，`lowerM/upperM` 为米（`null` 取合同边界 -500/9000，要求下界<上界），`lapsePerKm` 是观测员先验梯度（dT/dz，°C/km，逆温为正，允许 -30..30）。

分析命令（一次分析入口）：

    node dist/src/cli.js layers --data data.json --layers layers.json \
      --time 2026-12-04T02:00:00Z --profile profile.json [--z 1.96] [--out analysis.json]

输出要点：每个层的 `status`（`reliable` 需站点数、高度跨度、加权斜率置信区间不跨零、层内残差同时达标；`limited` 列出具体原因；`absent` 表示该高度段在允许地点没有同期站点）、拟合 `slopePerKm` 与 `slopeInterval`、站点清单与分区计数；`crossBandPairs` 审计上下高度读数——跨越标记层边界的配对标为 `cross-band`，其隐含梯度不能当作同一层的证据；`spans` 给出把相邻段合并为单层的替代拟合；`zones`/`unmarkedZones` 报告相邻分区的站点密度差异。口径模式 `mode`：没有可靠层为 `default`，恰有一个可靠层为 `single-default`（路线复核继续使用模型 `lapsePerKm` 原默认参数，与旧 transect 数值一致），两个及以上可靠层为 `layered`（启用证据梯度的分段垂直校正）。

路线复核（路线复核入口）：

    node dist/src/cli.js transect --data data.json --profile profile.json \
      --time 2026-12-04T02:00:00Z --route route.json \
      --spacing 2 --gradient 0.1 --z 1 --layers layers.json [--out route-review.json]
    # 或独立入口（--profile 可省略）：
    node dist/src/cli.js layer-route --data data.json --layers layers.json \
      --time ... --route route.json [--basis auto|default|layered] [--out ...]

它在原有方向相关 Matérn 普通克里金（水平局部估计、权重与方差不变）之上，把每个贡献站到目标点的高度差按“目标位置的分区软权重 × 证据可靠层拟合梯度”做分段积分校正；分区边界用 smoothstep 连续混合，相邻区密度不同也不会产生 0/1 硬切跳变。每个路线采样点给出所属分区与软权重、相对贡献站海拔包络的 `heightCovered`（高于所有贡献站为 `above-stations`，低于为 `below-stations`）和点上的层依据；**未覆盖高度的点不产生参与梯度的温度**（`temperature=null`，原始外推值保留在 `estimateTemperature`），相邻链接记 `unavailable` 并说明“缺少高度覆盖，不能外推为降温”，因此山顶无观测不会被冒充成降温。报告还给出 `boundaryCrossings`（含 `valley->slope` 等往返事件与里程位置）、`crossingCounts`、`regionCoverage`（各分区采样/覆盖/可比点数与里程范围）；来回经过同一快照边界时估计是无状态按点计算、因子按邻站集合缓存，已覆盖路段在两次通过时都能继续估计且结果确定。

每个链接同时列出 `default`、`layered`、每个可靠 `layer:<id>` 单一层解释和可靠 `span:*` 合并解释各自的方向与斜率区间。若两个**有站点证据的层解释**给出方向确定且相反的变化，链接判为 `pending`（待核），`conflict=true` 并在 `reason` 中列出冲突解释；默认单递减率口径与分层口径的分歧只保留在 `interpretations` 中，不覆盖按 `--basis`/自动策略选定的运行口径。

分区留出：`validate ... --mode zone --layers layers.json` 会在排除整个分区后重新评估当时可用站点的层证据，再用对应口径的 LayerPredictor 核查留出站；估测质量读数仍不作为真值。

### 验收资料与结论（examples/inversion）

资料为单时刻 `2026-12-04T02:00:00Z`：valley 分区 4 站（110–320 m，-4.0..-2.5°C，谷底冷且层内约 +7.2°C/km），slope 分区仅 W01（560 m，+1.8°C，山腰暖），900 m 以上的山顶（路线终点 1360 m）没有任何站点；路线从谷底到半山，在 x+y=12 的分区边界上及两侧三次跨越（含一次跨回），再登山顶。

- 原有支撑仍能用：`npm test` 原有 28 项全部保留通过（新增 layers 套件后共 36 项）；旧 `transect`/`surface`/`validate` 入口行为不变；base 资料在 `single-default` 模式下的层路线复核与旧 transect 在已覆盖点上数值一致（容差 1e-8）。
- 未知高度不冒充降温：补站前后山顶三个采样点（1020/1190/1360 m）均 `heightCovered=false`，最后四个链接全部 `unavailable`，最后一条原因为“目标高度高于所有参与站点，缺少高度覆盖，不能外推为降温”；对照旧 transect 仍会给出外推数值（-1.35°C 量级），新入口明确拒绝把它写成梯度结论。
- 补一个可靠站 W02（11.5,6.5，700 m，+3.0°C，normal，noise 0.04）后：`warm-inversion` 由 `limited`（仅 W01 一站）变为 `reliable`（W01+W02 拟合 +8.57°C/km，置信区间为正），整体模式 `single-default -> layered`，可靠层由 `cold-pool` 变为 `cold-pool+warm-inversion`；路线第一段爬升出现连续 5 段确认 `warming`（约 8.4 km，最陡 +1.07°C/水平 km），跨回谷侧的下降段保留真实 `cooling`，山顶段仍为未知。`tests/layers.test.ts` 另用专门小资料验证两个证据解释相反时链接输出 `pending`。
