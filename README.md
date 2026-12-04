
# 站点温度插值与冷空气过程复核台

根据稀疏的离线温度采集生成带估计标准差的格网，并保留操作员可复查的站点证据。坐标使用同一投影平面及公里单位。海拔以米记录，温度使用摄氏度。合成验收只演示计算流程。

## 启动

使用 Node.js 22 或更新版本，按锁文件安装编译依赖。

    npm ci
    npm run build
    npm start

测试使用 npm test，端到端验收使用 npm run acceptance。编译后用 node dist/src/cli.js 调用各命令。

输入 JSON 有 id、stations、observations 和 grid。站点包含 id、x、y、elevation、zone 及代表观测方差的 noise。读数包含 station、time、temperature 以及可选 quality。quality 可为 normal、estimated、missing。无读数填 null，估测读数保留但使用较大观测方差。时间是精确到秒的 UTC 字符串。grid 包含 x、y、rows、columns、dx、dy，terrain 按行填写格点海拔，null 代表地形外。每个格点是从左下坐标和给定间距展开的采样位置。

模型 JSON 有 id、rangeKm、crossRangeKm、azimuthDegrees、sill、nugget、lapsePerKm、horizonKm、neighbors、minNeighbors 和 maxStdDev。方位角从 x 轴转向 y 轴。选择邻站按平面距离，使用方向相关的局部 Matérn 核。标准差表示对潜在温度的估计，留出核查另计测量方差。变化区间保守地相加两个时刻的边际标准差，不能当成已估计跨时刻协方差。色标由使用者根据实际业务选择。

## 操作

- surface 生成某时刻的格网，支持设置分块、因子缓存和文件输出。explain 显示单点的贡献、海拔校正和不确定性。
- coverage 检查邻站的角度覆盖，sensitivity 检查逐站移除后的变化，altitude 扫描海拔和给定校正范围。
- validate 可以留站或留整个站区，估测行不会用作核查真值。compare 以共同可比站点比较模型。calibrate 分离拟合与核查时刻，报告覆盖及区间尺度；不会改写模型。
- changes 和 timeline 对照同一配置下连续时刻，区分确认变化、可能变化、平静和无支持格。transect 读取路线拐点数组并显示连续有证据的温度梯度。surveillance 观察单站反复偏离，保留缺测和断点。
- variogram 给出方向距离箱中的原始半方差、噪声修正值及理论值。inventory 和 subset 可调查或另存所选采集。compare-surfaces 比较相同时刻不同配置和参与站点。
- save、list、show、crop、stats、contributors、audit 按编号管理报告。归档以内容地址保存经校验的格网，同一语义结果可重用。recover 仅在确认原写进程退出且全部报告可读后清理遗留写锁。

直接运行帮助可以查看命令选项。运行不读取网络数据。
