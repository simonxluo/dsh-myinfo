<div align="center">

<img src="../icon.svg" width="108" alt="dsh-myinfo"/>

# dsh-myinfo

**[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 本机个人信息档案插件——我是谁、我做过什么、我身边有谁、我想通了什么、我有多少资产。**

[![version](https://img.shields.io/badge/version-0.16.0-0071e3)](https://github.com/simonxluo/dsh-myinfo/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-34c759)](https://github.com/simonxluo/dsh-myinfo/blob/main/LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek_Harness-%E2%89%A5_0.2.1--rc.1-8957e5)](https://github.com/deepseek-ai/deepseek-harness)
[![platform](https://img.shields.io/badge/platform-Web_%7C_Desktop-8E8E93)](https://github.com/simonxluo/dsh-myinfo)

🇬🇧 [English](../README.md) · 🇨🇳 **简体中文** · 🇯🇵 [日本語](README.ja.md) · 🇪🇸 [Español](README.es.md)

</div>

---

## 目录

- [功能](#功能)
- [一份数据、五个入口](#一份数据五个入口)
- [安装](#安装)
- [隐私](#隐私)
- [文档](#文档)
- [本地开发](#本地开发)
- [许可](#许可)

---

## 功能

- **基本信息**：姓名 / 性别 / 出生日期（自动算年龄）/ 出生地 / 归属地 / 现居地
- **工作经历**：公司、职位、时间、内容、薪资（当前在职自动标记）
- **人际关系**：周围的人与和我的关系，分组 / 标签
- **人生感悟**：按日期归档的时间线
- **资产台账**：银行卡、支付宝、微信余额；股票账户余额与持仓（如同花顺 A 股持仓），按币种自动汇总；`refresh-prices` 一键拉取腾讯免费行情（A股/港股/美股）批量刷新全部持仓现价与市值——只发送证券代码，绝不发送账户信息。v0.10.0 起资产面板、仪表盘卡片与右下角浮窗还支持**实时行情**：交易时段内每 3 秒轮询免费快照源，实时重估持仓与总资产（休市不出网；价格只进内存，涨红跌绿）

## 一份数据、五个入口

**升级至 0.16.0** 前请备份档案和附件。仅读取包含画像、附件和编号计数器的完整版本 1 档案。结构不全、条目异常或版本不符时会报错，原文件保持不变。修改 `dataFile` 只切换位置，如需迁移请同时移动档案和附件。

所有入口读写同一份 JSON 档案（默认 `$DSH_HOME/integrations/dsh-myinfo/data.json`，权限 0600；可通过插件配置 `dataFile` 改存别处——例如 JuiceFS 挂载目录，原始数据随之云同步）：

- **agent 工具**：`personal_identity` / `personal_career` / `personal_relations` / `personal_reflections` / `personal_assets`，聊天里直接记录与查询
- **`personal_context`**：一次调用拿到完整个人上下文摘要（身份、当前在职、身边的人、最新感悟、资产合计与主要持仓），对话中实时获取用户背景
- **`personal_search`**：跨六域模糊搜索（基本信息/工作经历/周围的人/人生感悟/资产账户/持仓）；大小写不敏感包含匹配，多关键词空格分隔取交集，命中返回 id、命中字段与摘要——一个关键词找回任何朋友、公司、股票代码或标签
- **主面板**（Apple 风卡片仪表盘）：侧栏「个人档案」图标 → 域卡片网格（卡片外层是摘要），点卡片进完整详情页，返回胶囊回到网格。v0.13.1 起列数只在能整除卡片数的宽度档位切换（1 / 2 / 4 / 8 列，按面板自身宽度而非视口计算），每行都是满的，末行不再空出一块
- **资产速览浮窗**：右下角毛玻璃胶囊显示总资产，点开速览卡、一键跳主面板，每分钟自动刷新
- **右侧停靠面板**：会话右栏的档案摘要卡（主面板点「在右侧停靠」或从右栏引导页打开）
- **设置面板**：DSH 设置 → 「个人信息」，与主面板共用的五域表单
- **外观三态开关**：各表面的 🌗 → ☀️ → 🌙（跟随应用 → 浅色 → 深色）；手动档用字面量真实覆盖宿主主题，再点一下回到跟随应用

## 阅读和查找

主面板、右侧栏和设置页都支持展开长文。新保存的备注保留换行，旧数据原样保留。人生事项卡显示进行中的数量和下一阶段。

让助手先用 `personal_search` 限定类别。生活计划查 `matters`，工作经历查 `career`，写作素材查 `reflections`，画像偏好需明确指定 `profile`。再用对应工具的 `get` 和命中的 `id` 读取单条原文。原有宽范围查询保留，不自动将个人档案交给 Room。

## 安装

在 DSH 插件发现页添加[项目索引](https://raw.githubusercontent.com/simonxluo/dsh-myinfo/main/market/index.json)，选择「个人信息」，核对来源与固定提交后安装。[社区市场](https://dshopen.org/zh/plugins/dsh-myinfo/)可能还在展示上次审核的版本。

## 隐私

仓库本身**不含任何个人数据**；运行期数据默认只写入 `$DSH_HOME`（配置 `dataFile` 指向同步目录是你自己的显式选择），已被 `.gitignore` 排除的本地文件也不会进入版本库。

## 文档

- [需求与数据建模](requirements.md)
- [控制流 / 数据流设计](design.md)
- [多模型 workflow 评审报告](workflow-report.md)

## 本地开发

```sh
npm test   # Host 端单元测试，使用临时目录，不触碰真实档案
```

## 许可

[MIT](../LICENSE)
