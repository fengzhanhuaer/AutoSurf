# 任务：插件首页与资源搜索

- 用户原始需求：参照 PT-depiler，在 PT 概览后添加资源搜索。
- 用户最新指令：PT站点上方添加 Dashboard，作为插件整体首页。
- 启用方式：明确长任务条件；涉及导航、存储汇总、搜索解析和浏览器验证。
- 基线：D:\Code\AutoSurf，main；保留未提交的 0.4.112 导航改动。旧工作树不覆盖安装目录。
- 状态：历史实施记录（原版本0.4.113）；相关功能已随56292a6及a8b1ae3发布。本文件在0.4.131收尾归档，下文测试与Chrome验收均为当时记录。

## 一、需求定义

| 编号 | 需求与验收 | 状态 |
|---|---|---|
| REQ-001 | 一级导航 Dashboard 位于 PT站点上方；无 hash 默认进入整体首页，原有深链接可用 | 已完成 |
| REQ-002 | 首页汇总 PT 启用、今日签到、今日刷新及普通定时任务；统计与原页面一致，随存储更新 | 已完成 |
| REQ-003 | PT 标签为概览、资源搜索、站点维护、站点设置；用户可选择站点搜索并合并、排序结果 | 已完成 |
| REQ-004 | 搜索只读，使用已有浏览器登录；独立显示站点失败，支持取消，不触发签到，不把未识别页当零结果 | 已完成 |

范围为插件；不添加服务器、下载器控制、自动搜索或自动签到。仅适配已识别的 NexusPHP 和 Gazelle HTML 搜索，其他站点明确说明。首屏结果标注，详情跳转原站。

## 二、总体架构

现有入口为 dashboard.html，实际 Chrome 加载 D 盘扩展目录。sidebar + hash 路由共享维护表格、独立签到/刷新统计。目标增加 dashboard 默认路由和 resources 路由；复用现有统计函数，不更改任务调度/保护记录。

- IF-001：首页读取现有 local storage 的 sites、lastResult、schedule、refreshSchedule、periodicTasks、periodicState；无写入。
- IF-002：资源搜索模块输入站点和关键词，输出安全详情链接及标准结果；GET + credentials include，单站超时、权限及解析错误独立返回。
- DEC-001：搜索直接在扩展页执行限流请求和惰性 DOMParser 解析，避免创建可能触发自动签到的站点任务标签页。
- DEC-002：独立实现搜索，参考上游 NexusPHP 字段与多站合并思路，不引入其整个应用及依赖。

## 三、单元设计

| 单元 | 文件 | 职责及异常处理 |
|---|---|---|
| UNIT-001 | dashboard.html/js/css | 默认首页、导航与复用统计；无结果显示未读取，保留原页面 |
| UNIT-002 | resource-search.js | URL、HTML解析、数量归一化；拒绝登录/WAF/未知结构、不安全详情URL |
| UNIT-003 | resource-search-dashboard.js | 站点选择、并发3、取消、权限检查、独立进度和结果；仅主动提交发请求 |
| UNIT-004 | scripts/package-netsurf.py | 增补新运行文件白名单，排除文档/测试/本地数据 |

## 四、执行任务

| 任务 | 内容 | 需求 | 状态 |
|---|---|---|---|
| TASK-001 | 实现首页与资源搜索 | REQ-001～004 | 已完成 |
| TASK-002 | 回归、浏览器交互和打包验证 | REQ-001～004 | 已完成 |
| TASK-003 | 安装浏览器只读验收及更新说明 | REQ-001～004 | 已完成 |

当前阶段：已完成。准备门禁：通过；需求/单元/测试已有对应。完成门禁：通过。下一步唯一动作：向用户报告交付结果；没有剩余实施步骤。

## 五、测试与验证

| 测试 | 对应单元与需求 | 验证方法 | 结果 |
|---|---|---|---|
| TEST-001 | UNIT-001 / REQ-001～002 | node --test extensions/netsurf/tests/dashboard.test.cjs extensions/netsurf/tests/resource-search.test.cjs；pytest test_dashboard_browser.py | 47 个 Node 测试通过；2 个首页浏览器流程通过，存储变更与跨页独立统计一致 |
| TEST-002 | UNIT-002～003 / REQ-003～004 | pytest test_resource_search_browser.py；真实扩展 Chromium，多站 GET 网络夹具与真实 DOMParser | 通过；合并、缺失值排序、筛选、安全详情URL、HTML文本注入、401部分失败、取消、无自动请求、空列表/WAF/登录/未知页、Gazelle、390px/1440px均覆盖 |
| TEST-003 | UNIT-004 / REQ-001～004 | pytest test_package.py；python scripts/package-netsurf.py --output %TEMP%/netsurf-dashboard-search-113-package --tag netsurf-v0.4.113 | 3 个打包测试通过；解包后首页及搜索模块正常加载。37 个白名单运行文件，文档和测试不进入包 |
| TEST-004 | UNIT-001～003 / REQ-001～004 | 已安装 Chrome UIAutomation，核实 D 盘目录，重载 0.4.113，逐个点击导航；HDArea 单站只读搜索 1080p | 通过；PT概览、资源搜索、站点维护、站点设置、Dashboard 路由均正确。真实 HDArea 返回第一页100条，成功1失败0；未触发签到。最终停留 Dashboard |
| TEST-005 | UNIT-001 / REQ-001～002 | pytest extensions/netsurf/tests/test_periodic_browser.py | 21 个定时任务浏览器回归通过 |

追踪：REQ-001/002 → UNIT-001 → TASK-001/002/003 → TEST-001/004；REQ-003/004 → UNIT-002/003/004 → TASK-001/002/003 → TEST-002/003/004。

冲突：用户只保留插件代码，账本位于插件 docs，打包白名单排除。回滚：撤销本任务新增运行模块/路由，保留此前 112 导航修改；未修改存储结构或提交保护记录。完成门禁：通过，全部需求有实现和通过证据。

验证范围：Browser plugin not available，使用仓库已有 Playwright/Chromium。浏览器及打包去重共27个测试通过；最终修改后重跑首页/搜索3个流程通过，无 pageerror。未对其余所有真实站点逐一搜索，不能将通用 HTML 解析等同于所有站点实测。截图在 %TEMP%/netsurf-dashboard-search-113-final 下，包在 %TEMP%/netsurf-dashboard-search-113-package。没有新依赖或后台服务器。

缺陷与关闭：搜索结果筛选时链接应保持提交时关键词，已固定 lastKeyword；无效搜索不覆盖上次逐站状态；取消场景测试的悬挂路由已在清理中等待结束。Chrome 原生自动化首次因路径 Hyperlink 类型及加载延迟未核验来源，已在外部工具中精确限定路径并限时等待；没有在来源未核验时重载其他扩展。最终 native 结果 SourceVerified/Version113 和五个 CorrectRoute 全为 true。
