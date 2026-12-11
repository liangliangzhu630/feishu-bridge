# 飞书任务到本机 Agent 执行流程

「个人任务」在飞书个人账号授权后开启。群成员可以在同一条消息里 **@ 你的个人账号** 并发送任务单。Bridge 自动覆盖飞书允许你的账号读取的群，格式匹配后由已授权机器人的默认 Agent 以完全访问权限执行。机器人通过与你的单聊汇报进度和结果。

## 执行流程图

```mermaid
flowchart TB
    config["授权你的飞书账号"]
    subgraph source["你在飞书中有权读取的群"]
        message["任意群成员在同一条消息里<br/>真实 @ 你并填写任务"]
    end

    subgraph intake["Bridge 读取与校验"]
        direction TB
        search["用你的用户凭证每 15 秒跨群查询<br/>自动查找 @ 你的候选消息"]
        push["机器人已收到群消息推送<br/>发现用户 @ 你"]
        read{"按消息 ID 读取原文<br/>能否核验来源和提交人？"}
        diag["在管理端记录授权或读取异常<br/>保留未处理区间供后续重试"]
        mention{"原消息的 mentions<br/>明确指向你的账号？"}
        format{"有效任务单或认可的任务卡？<br/>项目号、平台、更新点、验收标准均已填写"}
        ignore["结束"]
        skipped["仅在本机记录来源、发送人和时间"]
        claim{"按授权账号和消息 ID<br/>原子登记任务"}
        duplicate["沿用已有任务记录"]

        search --> read
        push --> read
        read -->|"否"| diag
        read -->|"是"| mention
        mention -->|"否"| ignore
        mention -->|"是"| format
        format -->|"否"| skipped
        format -->|"是"| claim
        claim -->|"已登记"| duplicate
    end

    subgraph dispatch["Bridge 自动转发"]
        direction TB
        queue["进入任务队列并等待执行名额"]
        recheck{"个人授权和原任务有效？"}
        select{"机器人默认 Agent 可用？<br/>未指定时依次探测 Codex、Claude、Harness"}
        blocked["记录异常并重试<br/>原任务修改或撤回时取消"]

        queue --> recheck
        recheck -->|"否"| blocked
        recheck -->|"是"| select
        select -->|"否"| blocked
    end

    agent["用默认工作目录和完全访问权限执行<br/>传入项目号、平台、更新点和验收标准"]
    result["记录终态<br/>完成、失败、中止或取消"]
    private["机器人私聊所有者<br/>发送进度和结果"]

    config --> search
    message -->|"跨群查询"| search
    message -->|"飞书向机器人推送时"| push
    claim -->|"新任务"| queue
    select -->|"是"| agent
    agent -->|"运行进度"| private
    agent -->|"执行结束"| result
    result --> private
```

## 一条任务如何进入本机

任何人在你授权可读的群里，都可以用飞书的 @ 选择器点选你的个人账号，把 @ 和任务单发在同一条消息里。字段名称固定，更新点可以自由填写。

```text
@你的飞书账号
【任务单】
项目号：25467-1
平台：QC8950
更新点：
1.测试飞书消息过滤
验收标准：以该种卡片的消息@我，会触发本地agent回复
```

Bridge 核对四个字段后，会把整份任务单交给当前机器人的默认 Agent。更换 `25467-1`、`QC8950`、更新点或验收标准，处理规则相同。项目号和平台只作为任务内容。你可以在「个人任务」查看任务状态，也可以在机器人单聊里收到进度和结果。

## 群范围与查询速度

个人账号只需授权一次。Bridge 的跨群查询不传群 ID，也没有手动配置来源群的步骤。覆盖范围取决于飞书搜索接口、账号可见性和租户策略，机器人不在群里时仍可通过个人授权查询。 [飞书消息搜索说明](https://open.feishu.cn/document/server-docs/search-v2/suite-search/create)

飞书向机器人推送的群消息可以立即按消息 ID 读取和筛选。其他群由 Bridge 每 15 秒查询一次，实际延迟还取决于飞书搜索索引和网络。 [飞书消息事件范围](https://aily.feishu.cn/hc/1u7kleqg_c2rqo9sj) · [飞书 CLI 跨群查询与批量读取](https://github.com/larksuite/cli/blob/main/skills/lark-im/references/lark-im-messages-search.md)

## 如何启用和试用

1. 启动 Bridge，在网页「机器人管理」选择正在运行的机器人，打开「个人任务」。内置控制台的机器人详情页也有同名按钮。
2. 点击「授权我的账号」，用**机器人的所有者账号**完成飞书授权。如果提示缺少应用的用户身份权限，打开「需要哪些用户身份权限」，为这个飞书应用开通 `search:message`、`im:message:readonly`、`im:message.group_msg:get_as_user`、`offline_access`，并按租户要求发布或审批。用户凭证仅在本机加密保存。
3. 在机器人未加入的群里，用 @ 选择器点选你的个人账号，并在同一条消息粘贴任务单。可以换一个项目号和平台，合格任务会自动排队。筛选记录从授权完成后开始。
4. 发一条删掉验收标准的消息。它只出现在「未转发的 @ 记录」里，不触发 Agent 或私聊回执。手打的 @ 文本和仅 @所有人的消息不计入个人 @。
5. 「断开本机授权」停止接收，删除本机用户凭证并取消未执行任务。需要撤销飞书侧同意时，在飞书的应用授权管理中操作。

## 规则如何落实

- **四个字段都必填。** 文本和富文本带 `【任务单】` 标记，项目号、平台、更新点、验收标准各出现一次且不能为空。支持中英文冒号。更新点和验收标准支持多行。交互卡片须有可核验的人类发送人、真实个人 @、已认可的模板 ID 和四个文本变量。变量支持中文字段名，或 `project`、`platform`、`updates`、`acceptance`。只返回渲染卡面且无法核验模板时，样例可以用普通文本或富文本发送。
- **来源只作记录。** Bridge 以飞书返回的 `mentions` 核对真实 @，登记合格任务的来源群和发送人。最近 200 条格式不符的个人 @ 只保存来源、发送人和时间。群里不会因此收到自动回复。
- **任务自动执行。** 排队后重新核对授权、原消息的字段和发送人，再使用接到任务的机器人的默认 Agent。该 Agent 不可用时任务继续排队。未配置默认 Agent 的机器人按 Codex、Claude、Harness 的顺序探测。执行从 `FEISHU_CODEX_CWD` 指定的目录开始，未设置时使用 Bridge 的启动目录。「完全访问」允许 Agent 使用当前系统用户的文件和网络权限。 [任务入口](../../src/personal-tasks/service.ts) · [Agent 执行](../../src/personal-tasks/runner.ts)
- **查询可重试，任务只登记一次。** 每轮按时间范围分页并保存已完整处理的位置，重叠的时间窗口补查较晚进入搜索索引的消息。实时推送和跨群查询共用按授权账号、消息 ID 的持久化去重记录。
- **重启后排队任务会继续。** 已开始的任务标为中止，已产生的文件修改会保留。机器人私聊发送失败时，可以在「任务记录」查看结果，Bridge 会重试投递。

[查看现有系统架构](feishu-bridge-system-overview.md)
