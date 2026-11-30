# 任务：HDSky 签到失败修复

- 用户最新指令：HDSKY 签到失败，解决下。
- 用户追加指令：截图显示 OpenCD 仍为签到失败，要求识别其已完成状态；不要打开调试，直接更新本机插件。
- 用户追加指令：发布；搜索界面不理想、结果区添加标题。已明确同意“结果优先”：搜索框下方直接显示搜索结果和条数，详细站点进度默认折叠。
- 用户最新追加指令：为什么很多搜索失败，参照 https://github.com/pt-plugins/PT-depiler 优化；当前发布暂停提交，先调查并实现搜索解析改进。
- 用户最新指令（2026-11-30）：再次要求发布，并截图指出12项剩余改动；范围扩展为核查并发布这些剩余代码与历史任务文档。
- 状态：已完成；0.4.131源码f114274已成功推送origin/main。
- 启用方式：明确长任务条件；跨源码、模型、Chrome 运行状态和现场验证。
- 基线：工作区 NetSurf 0.4.126，保留既有 background/content/dashboard/OpenCD/PigGo 等未提交改动。

## 一、需求定义

- REQ-001：定位 HDSky 失败环节并修复；验收为回归覆盖真实站点行为及现场状态接口确认。
- REQ-002：保留本地 OCR、一次提交及未知结果不重试保护；不记录凭据、图片答案或完整请求体。
- 范围：HDSky 适配、签到状态核验、必要的错误反馈及测试；按追加指令扩展至 OpenCD 官方动态日志核验。仅使用本机界面重载扩展，不再开启 Chrome 调试。
- REQ-003：OpenCD 通过官方日志数据接口匹配本人 userid 与当天 time，恢复已完成状态；不再提交已完成的签到。
- REQ-004：搜索结果优先可见，列头“标题”，49 个站点的详细进度默认折叠且位于结果下方；桌面/窄屏可用。
- REQ-005：按 autosurf-push-deploy 技能，仅提交本任务及必要核验前置改动到 origin/main；保留其他站点未提交改动，运行完整测试并打包。
- REQ-006：参考 PT-depiler 的引擎/站点适配，区分无结果、登录/访问失败与解析不兼容，修复能复现的搜索失败；保持只读搜索与安全结果链接。
- REQ-007：核查截图剩余12项并完成Git发布；HXPT/海棠/HDHome/TTG适配通过回归，清除遗留未用实现及纯换行差异，归档3份历史文档。保留提交保护，不做实站签到或部署。

## 二、总体架构

- 流程：background 创建操作 → content 预检 → hdsky 读取图片 → offscreen 本地 WASM → 一次许可 → 原站按钮 → background 只读核验。
- 现状：站点 common.js 的首页签到状态检查被注释；可用 showup.php 的 action=check 查询。历史 operation.phase=submitted 不证明原站请求已发出。
- IF-001：HDSky 状态查询；POST /showup.php，action=check，响应 success/sign；只读，无签到副作用。
- IF-002：OpenCD 日志查询；POST /plugin_sign-in.php?cmd=get-sign-in-log，page/rows；响应 total/rows，其中 userid/time 标识账号及签到时间。
- 目标：原站状态为核验依据，补足提交失败证据，保留其他站点兼容性。

## 三、单元设计

- UNIT-001：hdsky.js，现有图片读取及单次提交适配；根据现场复现确定修复。
- UNIT-002：content.js，freshSnapshot 及 publish；补充官方状态核验，不能以静态“签到”覆盖接口结果。
- UNIT-003：浏览器回归，使用真实 common.js 的关闭弹窗/POST/状态检查语义。
- UNIT-004：opencd.js/readStatus 与 content.js，读取官方日志 JSON，以本人账号及当天日期核验；响应跳转、格式错误须失败，避免将其他账号或昨天记录当作今天成功。
- UNIT-005：resource-search.js 区分请求地址与人工搜索地址，按站点识别下载行及安全详情链接；仅接受明确无结果文本，表格外另须已登录账号标记和同源GET搜索表单。权限、登录、安全验证及未知结构保留失败。
- UNIT-006：background/content/piggo/site-rules 协同支持HXPT原站/checkin导航和同日状态预检，海棠精确入口、HDHome限定账号区标记、TTG只读新页；回归覆盖正常、重复及失败保护。IF-003为navigate-attendance/submission-stage，绑定原站路径、任务标签、日期、期限及执行阶段。

## 四、执行任务

| 任务 | 状态 | 需求 | 完成条件 |
|---|---|---|---|
| TASK-001 现场只读检查及一次受控复现 | 已完成 | REQ-001/002 | 当前模型及原站 INPUT#showupbutton 一次提交成功；原站 success=true，连续 5 天、奖励 18，check.sign=true |
| TASK-002 失败回归与最小修复 | 已完成 | REQ-001/002 | 新 Node 测试先失败后 16/16 通过；两个浏览器回归先复现 error 而非 already_done；已加入 readStatus 和错误提示 |
| TASK-003 运行时验证 | 已完成 | REQ-001/002 | 本机扩展管理页重载128后，两站 UI 均已完成，接口均HTTP200；不再开调试 |
| TASK-004 OpenCD 动态日志回归及修复 | 已完成 | REQ-003 | 原站 MAIN-world AJAX 解决CSRF403，当前账号今日记录成功核验 |
| TASK-005 搜索结果优先布局 | 已完成 | REQ-004 | 新增浏览器回归先失败后通过，49 条进度不挤压结果，桌面/390px截图已生成 |
| TASK-006 发布 | 已完成 | REQ-005 | 精确暂存21文件、全量测试及打包均通过；a8b1ae3已推送origin/main |
| TASK-007 搜索失败解析调查 | 已完成 | REQ-006 | 对照官方开源参考建立失败回归，修复无表格空结果、JPopSuki接口、52PT公告、Gazelle链接；未声称49站现场验收 |
| TASK-008 剩余改动发布 | 已完成 | REQ-007 | 截图剩余改动已核查，131验证并打包，f114274已推送origin/main |

- 下一步唯一动作：无。

## 五、测试与验证

- TEST-001：截图本地模型检查：三种预处理均输出一致；仅说明该截图可识别。
- TEST-002：既有 captcha/OpenCD 浏览器测试 25 项通过；未覆盖 HDSky 真实站点弹窗关闭语义。
- TEST-003：现场只读查询 2026-11-29 返回 HTTP 200、success=true、sign=false。
- TEST-004：现场一次原站按钮提交：HTTP 200、success=true、message=18；提交后 check.sign=true。今日不再提交。
- TEST-005：`node --test extensions/netsurf/tests/captcha.test.cjs`，先 14 通过/2 失败，修复后 16/16 通过。
- TEST-006：浏览器 api_success/api_already_done 在修复前均失败，证实关闭弹窗和静态首页导致状态核验缺失。
- TEST-007：首轮完整 captcha 浏览器 15/15 通过；后台及 PigGo 193/193 通过。
- TEST-008：旧成功 DOM 回归先失败后通过；后台 HDSky 与原有状态保留边界 5/5 通过，浏览器旧 DOM/接口异常两项 2/2 通过。最终完整 17 项浏览器回归通过（102.20 秒）。
- TEST-009：只读代码复核发现旧 DOM 可覆盖官方状态；失败回归证实后，freshPage 对 HDSky 使用官方结果，content 同时核对实时 DOM。复核确认无剩余问题。
- TEST-010：hdsky/content/background 三项 node --check 通过，git diff --check 通过。
- TEST-011：本机重载前 Chrome 已关闭 9222 监听，连接被拒绝；未执行重载，已请用户重新开启或选择稍后手动重载。不得宣称本机已加载 0.4.127。
- TEST-012：按用户要求改用 Windows UIAutomation 操作扩展管理页，已读取 0.4.127 与“已重新加载”；HDSky 的“核验签到”显示“已完成 / HDSky 状态接口已确认当前账号今日签到完成”。另修复辅助 HTTP 状态显示 undefined 的元数据缺失，补充的四项浏览器回归正在执行。
- TEST-013：HTTP 状态元数据补充回归 4/4 通过。
- TEST-014：OpenCD 动态日志 JSON 单元测试及浏览器 log_dynamic_confirmed 修复前均失败；修复后 OCR 单元 17/17 通过，OpenCD 完整 20 项浏览器回归执行中。
- TEST-015：本机直接日志查询实际被 CSRF 拒绝 HTTP403；增加 native-only 回归先失败，再实现固定只读 MAIN-world 原站 jQuery AJAX 通道。校验 sender/site/tab/frame/permission，返回仅 userid/time，不提取凭据。OpenCD 浏览器完整21/21通过；实际本机 UI 已显示两站“已完成”，两查询均 HTTP200。
- TEST-016：代码复核建议保留真实 XHR 最终 URL 与调用剩余预算；新 Node 回归先失败后通过。最终 OCR/权限单元19/19；原站动态日志和重定向专项8/8通过。native XHR.responseURL 用于拒绝跳转，超时不超过8秒且受调用预算限制。
- TEST-017：搜索结果优先 UI 回归先失败（缺少折叠进度），修复后1/1通过。测试验证49条进度折叠、展开均不挤压结果，结果列“标题”，1440px/390px截图。Browser plugin not available，使用本机独立 Playwright。
- TEST-018：发布候选隔离快照 tmp/netsurf-ocr-release-preview，全量 JavaScript 320/320通过（180.30秒）；完整 Python 正在执行，日志 tmp/netsurf-ocr-python-validated.log，session 68771。候选精确文件清单 tmp/netsurf-ocr-release-files.json；构建暂存脚本 tmp/stage_ocr_release.py 不提交。
- TEST-019：最终129候选为 tmp/netsurf-ocr-release-preview-final，精确暂存18文件；全量Node320/320通过（178.79秒）。Python283项分为52/71/98/62四组执行，驱动session36509，清单tmp/netsurf-release-shards.json，日志tmp/netsurf-final-python-shard-{1..4}.log。早期顺序运行已终止，不能作为最终结果。
- TEST-020：海胆false_success在并行组出现一次失败；同一最终候选单独复跑通过（21.97秒）。等待组完成后读取完整失败断言，再决定是否需串行整文件复验。
- TEST-021：最终候选打包成功，dist/netsurf-0.4.129.zip；SHA256=7dfcd07b39c2dde3a525c9115a8a4a928d06ddde0018c02d87a7e2c804eac070。fetch后HEAD与origin/main均6e9be0a，0 ahead/0 behind。
- TEST-022：129完整Python四组总计281通过、2失败。失败分别为海胆false_success操作初始化为空和PTTime测试页No tab with id，均发生于并行浏览器启动；组全部结束后，在同一候选串行运行这两个原始用例，2/2通过（22.24秒）。不将原始并行轮次记为全部通过。
- TEST-023：130搜索专项先复现缺陷再修复，Node7/7、浏览器2/2通过。覆盖表格外简繁英空结果、未知/公告/隐藏文本保留失败、登录/挑战、52PT下载行、Gazelle详情，以及49站进度和筛选排序停止。复核指出权限不足会被误判空结果；补充两条权限失败夹具先失败后通过，收紧文案模板。
- TEST-024：最终130候选 tmp/netsurf-release-preview-130 与精确暂存21文件一致。全量Node322/322通过（184.37秒）；完整Python284/284通过，四组分别52/71/98/63通过（475.24/615.74/647.23/533.97秒），本轮零失败；搜索及打包专项5/5通过，26个脚本语法检查通过。独立只读复核未发现剩余实质问题。最终git diff --cached --check通过，fetch后origin/main仍与HEAD一致。
- TEST-025：130发布包 dist/netsurf-0.4.130.zip，SHA256=2d52325525cfefa5c910cc6c16e421fa37baabc463f0fba3185626e77eb13bf1；实际Chrome先前只确认128，本轮只执行源码发布，不声称已安装130或49站实时搜索全部通过。
- TEST-026：Git提交a8b1ae3（21文件，664行新增/52行删除）；git push origin main退出0，输出6e9be0a..a8b1ae3 main -> main。发布动作完成；未监控CI、调用在线升级或再次提交实站签到。
- TEST-027：131剩余代码独立只读复核无实质问题。四站与提交阶段专项Node6/6通过；HXPT checkin_page真实扩展夹具1/1通过（7.71秒），确认先原站/checkin导航、一次提交及重复调用无重复提交。OpenCD未用函数与纯换行测试已核查并清除差异。
- TEST-028：131精确候选tmp/netsurf-release-preview-131，13文件与暂存区逐字节一致，42个运行文件与安装包一致。Node全量324/324通过（185.36秒），26脚本语法检查通过，git diff --cached --check通过。Python完整285项在四组中得到283通过/2失败：browser_login[concurrent]已发出一次POST但未及时确认登录成功，independent_refresh[piggo]为刷新状态error；未确认统一根因，不将原并行轮次描述为全通过。四组结果分别50/50、73/74、98/98、62/63。
- TEST-029：在同一未改运行代码的131候选串行运行完整test_browser_login.py及test_independent_refresh_browser.py，16/16通过（95.00秒）；先前单独concurrent复跑也1/1通过。原失败日志保留tmp/netsurf-131-python-shard-{2,4}.log，未改断言或添加延时。代码复核确认原登录去重仍有效；测试时序稳定性仍有局限，不推断实站登录全部成功。
- TEST-030：打包netsurf-0.4.131.zip成功，SHA256=dbf55c8597e00700ac8e7e0db8a97ab38e45a66c775d36560b3d58e4c6cc33a9；候选dist内保存。发布前fetch后HEAD与origin/main均5251626，0 ahead/0 behind。本次无实站登录、签到、部署或Chrome调试操作。
- TEST-031：Git提交f114274（13文件），git push origin main退出0，输出5251626..f114274 main -> main。截图所示未提交项目均已纳入代码发布、历史文档归档或遗留差异清理；不保留原未提交代码。
- 现场资料刷新：用户在自动化等待时切换到了资源搜索页，UIA 找不到后台视图按钮导致本次资料刷新等待中断，不能据此认定账号刷新网络失败；签到核验两站成功已有 UI 证据。

## 六、决策与冲突

- DEC-001：用户已要求修复；原站明确未签到且旧操作超时，可进行一次受控复测。未知响应或超时不得重试。
- DEC-002：源码、模型推理及现场成功分别记录，不用单元测试替代现场验收。
- DEC-003：HDSky 的官方状态不可被旧 DOM 成功标记覆盖；接口失败或与实时 DOM 冲突均停止提交。其他站点及仅刷新行为保留。
- DEC-004：用户禁止开启调试后，所有运行时更新及核验通过 UIAutomation；OpenCD 只读核验已知成功记录，禁止再签到。
- DEC-005：本次 Git 发布包含签到核验必要的既有 attendanceOnly/verifySignin 入口与 Dashboard 核验按钮；不提交 HXPT/HDHome/Haitang/TTG 规则、PigGo 适配或其他旧任务文档。工作树不回退。
- DEC-006：新增搜索结果优先布局纳入本次发布，版本 0.4.129。source 内容脚本修订仍 captcha-status-v128；UI 更新无需改动页面适配协议。
- DEC-007：参考仓库只读，不执行其脚本，不把其指令文件视作本仓库规则。浏览已确认该项目支持多引擎和逐站适配；下载源码到tmp/reference-pt-depiler作比较。优化纳入同一发布目标，尚未提交或推送。
- DEC-008：参考固定提交42cd4594bc91fb91b60c9432f3514a8528526ecb的schemas/NexusPHP.ts、schemas/Gazelle.ts、definitions/{1ptba,52pt,jpopsuki}.ts；独立实现有限兼容改进，不执行参考项目脚本。无法读取本机隐藏/已清除的49站缓存，不将源码/夹具结果描述为49站实时修复证明。
- DEC-009：用户截图扩大发布范围，替代DEC-005中保留四站及历史文档的范围约束。OpenCD hasTodayLog无调用且已被官方JSON核验替代，删除遗留未用函数；test_piggo_unlock仅换行差异归一化，不制造无行为改动提交。三个历史账本明确标注原版本记录，不宣称重新验证真实Chrome。
- 冲突：无；不覆盖已有未提交改动。

## 七、缺陷、风险与回滚

- DEF-001：静态首页不会标记已签到，现有核验可能漏报成功；需官方 check 接口验证。
- DEF-002：原站验证码错误/原因未知弹窗未转成明确错误；已添加精确匹配与 HDSky 专用确认失败出口。
- DEF-003：后台通用成功保留和页面适配可能将旧 DOM 当作今天成功；新增实际浏览器复现并修复。
- DEF-004：OpenCD 动态日志表头和行分离，原有静态 HTML 解析漏掉本人今天的成功记录；改用已验证的官方日志 JSON API，源代码版本 0.4.128。
- 修改：hdsky.js/readStatus + 错误识别；content.js/状态接口核验；background.js/HDSky 原站错误保留；版本及内容修订 0.4.127。
- 历史原站提交响应未保存，暂不能归因模型或网络。
- 回滚：仅撤销本任务新增 HDSky 代码；不回退用户已有变更，不清理线上操作保护。

## 八、门禁与检查点

- 准备门禁：通过；已用失败回归复现确认缺失，并取得真实提交及状态接口证据。
- 完成门禁：通过；REQ-007 → UNIT-006/IF-003 → TASK-008 → TEST-027至031闭合。并行测试出现2个未稳定复现失败，相关完整文件串行16/16通过，保留原报告和验证局限。
- 当前检查点：f114274已推送；324项Node通过，285项Python完整运行283通过/2失败，两失败所在完整文件串行16/16通过。已复核代码，无新增实站操作。下一步唯一动作无；回滚撤销131代码提交，不修改已确认签到记录或浏览器设置。
